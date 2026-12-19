import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MediaProbeReport } from '../../src/types/media';
import type { ProductionRun, PublishingPackage } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { workspaceId } from '../db/workspaceScope';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { readItem } from '../db/workspaceRepository';
import { createSeedWorkspace, getTopicRenderDir } from '../storage';
import { activateVersion, completeVersion, recordImportedMasterVersion, reserveVersion } from './artifacts';
import { currentMasterInputs } from './chain';
import { claimFlagKey } from '../../src/utils/claimLint';
import { claimsRevision } from './claims';
import { assertMasterPublishable } from './publishGate';
import { masterInputRevision, runRevisions } from './revisions';

interface F { db: TestDatabase; dataDir: string; title: string }

async function fixture(mutate?: (run: ProductionRun) => void): Promise<F> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  // The seed's send trigger carries a lint flag ("always"); clear it so a sign-off here has no open flags (WR-03).
  const seeded = ws.runs[13] as ProductionRun;
  seeded.stage2!.sendTriggerLine = seeded.stage2!.sendTriggerLine.replace(/always/gi, 'often');
  mutate?.(seeded);
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-gate-'));
  return { db, dataDir, title: ws.topics.find((t) => t.id === 13)!.title };
}

async function cleanup(f: F): Promise<void> {
  fs.rmSync(f.dataDir, { recursive: true, force: true });
  await f.db.drop();
}

async function addCurrentMaster(f: F): Promise<string> {
  const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
  const revs = runRevisions(run, f.title)!;
  const input = masterInputRevision(currentMasterInputs(run, f.title, null, 'studio'));
  const rec = await reserveVersion(f.db.sql, {
    topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null,
    revisions: { storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, voiceover: revs.narration, input },
    jobId: null, provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(f.db.sql, rec.id, { details: { passedAllHardChecks: true, qaSchema: 'measured-1' } });
  await activateVersion(f.db.sql, rec.id);
  return rec.filename;
}

async function signClaims(f: F, postedPackage?: PublishingPackage): Promise<void> {
  const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
  await f.db.sql`insert into studio.approvals (workspace_id, topic_id, stage, revision, approved_by, approved_by_label, source, details)
    values (${workspaceId()}, 13, 'claims', ${claimsRevision(run, { postedPackage })}, null, 'Test editor', 'user', '{}'::jsonb)`;
}

const isCode = (code: string) => (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === code;
const isNotCurrent = (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'MASTER_NOT_CURRENT';

test('the current active master is publishable; a stale or replaced one is refused (P3 CR-02)', async () => {
  const f = await fixture();
  try {
    const gate = (filename: string, topicId?: number) =>
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId, dataDir: f.dataDir });
    await assert.rejects(gate('VID_013_1080x1920_30fps_master.mp4', 13), isNotCurrent, 'no master version yet');
    const first = await addCurrentMaster(f);
    await signClaims(f);
    await gate(first, 13);
    await gate(first);
    await assert.rejects(gate(first, 1), isNotCurrent, 'another topic id cannot vouch for this file');

    const second = await addCurrentMaster(f);
    await assert.rejects(gate(first, 13), isNotCurrent, 'a superseded master is not publishable');
    await gate(second, 13);

    // A caption edit after the render makes the master stale.
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{stage3,scenes,0,kineticText}', '"CHANGED CAPTION"') where topic_id = 13`;
    await assert.rejects(gate(second, 13), isNotCurrent);
  } finally { await cleanup(f); }
});

test('an uploaded master is publishable while it is the active one (external runs have no input provenance)', async () => {
  const f = await fixture((run) => { run.origin = 'external'; });
  try {
    const gate = (filename: string) => assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId: 13, dataDir: f.dataDir });
    const opts = { source: 'external-upload' as const, passed: true, createdBy: null, createdByLabel: 'Test', details: { qaSchema: 'measured-1' } };
    await signClaims(f);
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_a.mp4', opts);
    await gate('VID_013_upload_a.mp4');
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_b.mp4', opts);
    await assert.rejects(gate('VID_013_upload_a.mp4'), isNotCurrent);
    await gate('VID_013_upload_b.mp4');
  } finally { await cleanup(f); }
});

test('claims must be signed off, and current over the posted copy, before publishing (D-06, D-07, D-16)', async () => {
  const f = await fixture();
  try {
    const name = await addCurrentMaster(f);
    const gate = (postedPackage?: PublishingPackage) =>
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir, postedPackage });
    await assert.rejects(gate(), isCode('CLAIMS_NOT_APPROVED'));
    await signClaims(f);
    await gate();
    const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
    const posted = structuredClone(run.stage5?.package ?? {}) as PublishingPackage;
    posted.youtubeShorts = { ...(posted.youtubeShorts ?? { title: '', description: '' }), description: 'Swapped after sign-off' } as PublishingPackage['youtubeShorts'];
    await assert.rejects(gate(posted), isCode('CLAIMS_NOT_CURRENT'));
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{stage2,payoffStatement}', '"A different payoff"') where topic_id = 13`;
    await assert.rejects(gate(), isCode('CLAIMS_NOT_CURRENT'));
  } finally { await cleanup(f); }
});

test('a master without a measured QA report is refused (D-18); master checks precede claims checks', async () => {
  const f = await fixture();
  try {
    const name = await addCurrentMaster(f);
    await f.db.sql`update studio.artifact_versions set details = details - 'qaSchema' where filename = ${name}`;
    const gate = () => assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir });
    await assert.rejects(gate(), isCode('MASTER_QA_NOT_MEASURED'));
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{stage3,scenes,0,kineticText}', '"X"') where topic_id = 13`;
    await assert.rejects(gate(), isNotCurrent);
  } finally { await cleanup(f); }
});

test('uploaded masters are held to measured QA, passing checks and claims sign-off (D-13, D-18)', async () => {
  const f = await fixture((run) => { run.origin = 'external'; });
  try {
    const gate = (filename: string) => assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId: 13, dataDir: f.dataDir });
    const base = { source: 'external-upload' as const, createdBy: null, createdByLabel: 'Test' };
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_legacy.mp4', { ...base, passed: true });
    await assert.rejects(gate('VID_013_upload_legacy.mp4'), isCode('MASTER_QA_NOT_MEASURED'));
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_m.mp4', { ...base, passed: true, details: { qaSchema: 'measured-1' } });
    await assert.rejects(gate('VID_013_upload_m.mp4'), isCode('CLAIMS_NOT_APPROVED'));
    await signClaims(f);
    await gate('VID_013_upload_m.mp4');
  } finally { await cleanup(f); }
});

// WR-01: run.stage4.masterRender and run.origin are workspace fields any editor can write through sync, so the gate
// must take QA and "uploaded" only from the server-written version row.
const forgedMeasuredReport = (run: ProductionRun, filename: string): void => {
  run.origin = 'external';
  run.stage4 = {
    ...(run.stage4 ?? {}),
    masterRender: {
      filename, downloadUrl: '', narration: 'external-upload', source: 'external-upload',
      report: { passedAllHardChecks: true, qaSchema: 'measured-1' } as unknown as MediaProbeReport,
    },
  } as ProductionRun['stage4'];
};

test('an upload with no version row is refused even when the run claims a measured, passing report (WR-01)', async () => {
  const name = 'VID_013_upload_unrecorded.mp4';
  const f = await fixture((run) => forgedMeasuredReport(run, name));
  try {
    await addCurrentMaster(f);
    await f.db.sql`update studio.artifact_versions set status = 'superseded' where topic_code = '013' and kind = 'master'`;
    await signClaims(f);
    await assert.rejects(
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir }),
      (err: Error & { statusCode?: number; code?: string }) =>
        err.statusCode === 409 && err.code === 'MASTER_NOT_RECORDED' && /upload/i.test(err.message),
    );
  } finally { await cleanup(f); }
});

test('flipping run.origin to external does not skip the studio staleness check (WR-01)', async () => {
  const f = await fixture();
  try {
    const name = await addCurrentMaster(f);
    await signClaims(f);
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{stage3,scenes,0,kineticText}', '"CHANGED CAPTION"') where topic_id = 13`;
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{origin}', '"external"') where topic_id = 13`;
    await assert.rejects(
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir }),
      isNotCurrent,
    );
  } finally { await cleanup(f); }
});

test('a pre-Phase-4 upload on disk is adopted as a version and then fails closed on measured QA, so Re-run QA can reach it (WR-01, D-18)', async () => {
  const name = 'VID_013_upload_prephase4.mp4';
  const f = await fixture((run) => forgedMeasuredReport(run, name));
  try {
    fs.writeFileSync(path.join(getTopicRenderDir('013', f.dataDir), name), Buffer.from('not really an mp4'));
    await signClaims(f);
    await assert.rejects(
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir }),
      isCode('MASTER_QA_NOT_MEASURED'),
    );
    const rows = await f.db.sql<{ status: string }[]>`select status from studio.artifact_versions where topic_code = '013' and kind = 'master' and filename = ${name}`;
    assert.deepEqual(rows.map((r) => r.status), ['active']);
  } finally { await cleanup(f); }
});

test('a claim flag that opens after sign-off blocks publishing even though the revision still matches (WR-03, D-08)', async () => {
  const f = await fixture();
  try {
    const name = await addCurrentMaster(f);
    await signClaims(f);
    const gate = () => assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir });
    await gate();
    const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
    const scene = [...run.stage3!.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber)[0];
    const quote = scene.voiceover.trim().split(/\s+/).slice(0, 3).join(' ');
    const location = { kind: 'scene' as const, ref: `scene:${scene.sceneNumber}:voiceover` };
    const flags = [{ key: claimFlagKey('critic', location, quote), source: 'critic', location, quote, issue: 'Over-precise.' }];
    await f.db.sql`update studio.runs set value = jsonb_set(value, '{stage3,claimFlags}', ${f.db.sql.json(flags)}) where topic_id = 13`;
    await assert.rejects(gate(), (err: Error & { statusCode?: number; code?: string }) =>
      err.statusCode === 409 && err.code === 'CLAIMS_NOT_CURRENT' && /flag/i.test(err.message));
  } finally { await cleanup(f); }
});
