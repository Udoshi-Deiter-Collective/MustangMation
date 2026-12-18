import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { readItem } from '../db/workspaceRepository';
import { createSeedWorkspace } from '../storage';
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
  await completeVersion(f.db.sql, rec.id, { details: { passedAllHardChecks: true } });
  await activateVersion(f.db.sql, rec.id);
  return rec.filename;
}

const isNotCurrent = (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'MASTER_NOT_CURRENT';

test('the current active master is publishable; a stale or replaced one is refused (P3 CR-02)', async () => {
  const f = await fixture();
  try {
    const gate = (filename: string, topicId?: number) =>
      assertMasterPublishable(f.db.sql, { topicCode: '013', filename, topicId, dataDir: f.dataDir });
    await assert.rejects(gate('VID_013_1080x1920_30fps_master.mp4', 13), isNotCurrent, 'no master version yet');
    const first = await addCurrentMaster(f);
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
    const opts = { source: 'external-upload' as const, passed: true, createdBy: null, createdByLabel: 'Test' };
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_a.mp4', opts);
    await gate('VID_013_upload_a.mp4');
    await recordImportedMasterVersion(f.db.sql, '013', 'VID_013_upload_b.mp4', opts);
    await assert.rejects(gate('VID_013_upload_a.mp4'), isNotCurrent);
    await gate('VID_013_upload_b.mp4');
  } finally { await cleanup(f); }
});
