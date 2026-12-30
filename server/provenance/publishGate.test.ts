import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MediaProbeReport } from '../../src/types/media';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { readItem } from '../db/workspaceRepository';
import { createSeedWorkspace, getTopicRenderDir } from '../storage';
import { activateVersion, completeVersion, recordImportedMasterVersion, reserveVersion } from './artifacts';
import { currentMasterInputs } from './chain';
import { assertMasterPublishable } from './publishGate';
import { masterInputRevision, runRevisions } from './revisions';

interface F { db: TestDatabase; dataDir: string; title: string }

async function fixture(mutate?: (run: ProductionRun) => void): Promise<F> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  mutate?.(ws.runs[13] as ProductionRun);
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

const isCode = (code: string) => (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === code;
const isNotCurrent = (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'MASTER_NOT_CURRENT';

test('the current active master is publishable; a stale or replaced one is refused (P3 CR-02)', async () => {
  const f = await fixture();
  try {
    const gate = (filename: string, topicId?: number) =>
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId, dataDir: f.dataDir });
    await assert.rejects(gate('VID_013_1080x1920_30fps_master.mp4', 13), isNotCurrent, 'no master version yet');
    const first = await addCurrentMaster(f);
    // No approval row of any kind exists here: publishing needs a current, measured, passing master and nothing else.
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 0);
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
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_a.mp4', opts);
    await gate('VID_013_upload_a.mp4');
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_b.mp4', opts);
    await assert.rejects(gate('VID_013_upload_a.mp4'), isNotCurrent);
    await gate('VID_013_upload_b.mp4');
  } finally { await cleanup(f); }
});

test('a master without a measured QA report is refused (D-18), after the staleness check', async () => {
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

test('uploaded masters are held to measured, passing file checks (D-13, D-18)', async () => {
  const f = await fixture((run) => { run.origin = 'external'; });
  try {
    const gate = (filename: string) => assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId: 13, dataDir: f.dataDir });
    const base = { source: 'external-upload' as const, createdBy: null, createdByLabel: 'Test' };
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_legacy.mp4', { ...base, passed: true });
    await assert.rejects(gate('VID_013_upload_legacy.mp4'), isCode('MASTER_QA_NOT_MEASURED'));
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_m.mp4', { ...base, passed: true, details: { qaSchema: 'measured-1' } });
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
    await assert.rejects(
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename: name, topicId: 13, dataDir: f.dataDir }),
      isCode('MASTER_QA_NOT_MEASURED'),
    );
    const rows = await f.db.sql<{ status: string }[]>`select status from studio.artifact_versions where topic_code = '013' and kind = 'master' and filename = ${name}`;
    assert.deepEqual(rows.map((r) => r.status), ['active']);
  } finally { await cleanup(f); }
});


test('a prepared campaign can publish only while the owner still approves that version and selected copy fits',async()=>{
  const f=await fixture(run=>{run.origin='external';});
  try{
    const {createTestUser}=await import('../testSupport/authHarness');
    const {workspaceId}=await import('../db/workspaceScope');
    const {draftPosts,setCaption}=await import('../../src/utils/platformCopy');
    const {sql}=f.db;
    const {user}=await createTestUser(sql,{password:null});
    const [row]=await sql`insert into studio.creative_documents (owner_id,id,kind,content,approved_at,master_digest)
      values (${user.id},gen_random_uuid(),'campaign','{"brand":{"disclosure":"Available in July."}}',now(),'bound') returning id`;
    const filename='VID_013_campaign.mp4';
    await recordImportedMasterVersion(sql,'013',filename,{
      source:'external-upload',passed:true,createdBy:null,createdByLabel:'Customer',
      details:{qaSchema:'measured-1',campaign:{id:row.id,revision:1,duration:6}},
    });
    const pkg=draftPosts('Summer','Available in July.').package;
    const gate=(copy=pkg,platforms: ('youtube'|'instagram')[]=['youtube','instagram'])=>
      assertMasterPublishable(sql,{topicCode:'013',filename,topicId:13,dataDir:f.dataDir,pkg:copy,platforms});
    await assert.rejects(gate(),isNotCurrent,'the file alone cannot identify a different account');
    await sql`insert into studio.account_workspaces (user_id,workspace_id,initialized) values (${user.id},${workspaceId()},true)`;
    await gate();
    const missing=setCaption(pkg,'instagram','Required line removed');
    await gate(missing,['youtube']);
    await assert.rejects(gate(missing),/Restore the required wording/);
    await assert.rejects(gate(setCaption(pkg,'instagram','x'.repeat(2201))),/Shorten/);
    await sql`update studio.creative_documents set approved_at=null where owner_id=${user.id}`;
    await assert.rejects(gate(),isNotCurrent);
    await sql`update studio.creative_documents set approved_at=now(), revision=2 where owner_id=${user.id}`;
    await assert.rejects(gate(),isNotCurrent);
  }finally{await cleanup(f);}
});
