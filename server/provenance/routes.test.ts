import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { ProductionRun } from '../../src/types/pipeline';
import type { TopicProvenance } from '../../src/types/provenance';
import { stripView } from '../../src/utils/workspaceDiff';
import { principalFor, createTestUser, withPrincipal } from '../testSupport/authHarness';
import { setSqlForTests } from '../db/pool';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { readItem } from '../db/workspaceRepository';
import { createTestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { correlationMiddleware } from '../requestContext';
import { createSeedWorkspace } from '../storage';
import { activateVersion, completeVersion, reserveVersion } from './artifacts';
import { sceneNarrationHashes, voiceoverFingerprint } from './revisions';
import { registerProvenanceRoutes } from './routes';

async function withApp(run: (base: string, db: Awaited<ReturnType<typeof createTestDatabase>>, auth: boolean) => Promise<void>, signedIn = true): Promise<void> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  (ws.runs[13] as ProductionRun).stage3!.verificationStatus = 'draft';
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const { user } = await createTestUser(db.sql, { role: 'editor' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-routes-'));
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(withPrincipal(signedIn ? principalFor(user) : null));
  registerProvenanceRoutes(app, { sql: db.sql, dataDir });
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, db, signedIn);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    setSqlForTests(null);
    await db.drop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/topics/13/approvals`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('GET provenance: 200, 404 for unknown topic, 400 for a bad id', async () => {
  await withApp(async (base) => {
    const ok = await fetch(`${base}/api/topics/13/provenance`);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as TopicProvenance;
    assert.equal(body.topicCode, '013');
    assert.equal(body.chain.length, 3);
    const missing = await fetch(`${base}/api/topics/99999/provenance`);
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: string }).error, 'No production run found for this topic.');
    const bad = await fetch(`${base}/api/topics/abc/provenance`);
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: string }).error, 'Choose a valid topic.');
  });
});

test('POST approvals: storyboard approval, stale revision, blocked master, bad body, idempotent replay', async () => {
  await withApp(async (base, db) => {
    const before = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    const rev = before.chain[0].currentRevision!;

    const stale = await post(base, { stage: 'storyboard', revision: 'c'.repeat(64) });
    assert.equal(stale.status, 409);
    const staleBody = (await stale.json()) as { code: string; error: string };
    assert.equal(staleBody.code, 'APPROVAL_STALE');
    assert.equal(staleBody.error, 'This changed since you looked at it. Review the latest version, then approve again.');

    const blocked = await post(base, { stage: 'master', revision: rev });
    assert.equal(blocked.status, 409);
    const blockedBody = (await blocked.json()) as { code: string; error: string };
    assert.equal(blockedBody.code, 'APPROVAL_BLOCKED');
    assert.equal(blockedBody.error, 'Approve the voiceover first.');

    const invalid = await post(base, { stage: 'editorial', revision: 'xyz' });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { error: string }).error, 'Choose a stage and revision to approve.');
    const [{ n0 }] = await db.sql<{ n0: number }[]>`select count(*)::int as n0 from studio.approvals`;
    assert.equal(n0, 0);

    const headers = { 'Idempotency-Key': 'approve-key-0001' };
    const ok = await post(base, { stage: 'storyboard', revision: rev }, headers);
    assert.equal(ok.status, 201);
    const okBody = (await ok.json()) as { provenance: TopicProvenance };
    assert.equal(okBody.provenance.chain[0].state, 'approved');
    const replay = await post(base, { stage: 'storyboard', revision: rev }, headers);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');

    const [{ n, e, u }] = await db.sql<{ n: number; e: number; u: number }[]>`select
      (select count(*)::int from studio.approvals where source = 'user' and approved_by is not null) as n,
      (select count(*)::int from studio.audit_events where action = 'approval.granted') as e,
      (select count(*)::int from studio.approvals) as u`;
    assert.deepEqual([n, e, u], [1, 1, 1]);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.stage3!.verificationStatus, 'approved');
  });
});

test('POST approvals on a run already marked "approved" writes exactly one attributed row and resolves the flags (P2/P3 CR-01)', async () => {
  await withApp(async (base, db) => {
    // The old client wrote "approved" before calling the server; the server must not turn that into a migrated row.
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage3,verificationStatus}', '"approved"') where topic_id = 13`;
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage3,criticFlags}',
      '[{"id":"f1","category":"Safe Zone","sceneNumber":1,"issue":"Text too low","refinement":"Move it up","resolved":false}]'::jsonb) where topic_id = 13`;
    const before = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    assert.equal(before.chain[0].state, 'not_approved');
    assert.equal(before.chain[0].legacy, false);
    const ok = await post(base, { stage: 'storyboard', revision: before.chain[0].currentRevision! });
    assert.equal(ok.status, 201);
    const rows = await db.sql<{ source: string; approved_by: string | null }[]>`select source, approved_by from studio.approvals`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'user');
    assert.ok(rows[0].approved_by);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.stage3!.verificationStatus, 'approved');
    assert.ok(run.stage3!.criticFlags.every((f) => f.resolved));
  });
});

test('a storyboard approval whose ledger row cannot be written leaves the run unapproved (P2 WR-03)', async () => {
  await withApp(async (base, db) => {
    const before = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    // The audit event commits with the approval row; make it fail so the row cannot be written.
    await db.sql`alter table studio.audit_events add constraint boom check (action <> 'approval.granted') not valid`;
    const res = await post(base, { stage: 'storyboard', revision: before.chain[0].currentRevision! });
    assert.ok(res.status >= 500, `expected a server error, got ${res.status}`);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.stage3!.verificationStatus, 'draft', 'the status write rolled back with the approval');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 0);
  });
});

async function addVoiceover(db: Awaited<ReturnType<typeof createTestDatabase>>): Promise<number> {
  const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
  const scenes = run.stage3!.scenes;
  const rec = await reserveVersion(db.sql, {
    topicCode: '013', kind: 'voiceover', sceneNumber: null,
    fingerprint: voiceoverFingerprint(scenes, { provider: 'studio', voice: 'Kore', style: '', model: null, elevenLabsVoiceId: null }),
    revisions: {}, jobId: null, provider: 'studio', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, rec.id, { details: { sceneNarration: sceneNarrationHashes(scenes) } });
  await activateVersion(db.sql, rec.id);
  return rec.id;
}

test('a voiceover approval names the version the editor saw, or is refused with 409 (P2/P3 WR-02)', async () => {
  await withApp(async (base, db) => {
    const p0 = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    assert.equal((await post(base, { stage: 'storyboard', revision: p0.chain[0].currentRevision! })).status, 201);
    const first = await addVoiceover(db);
    const seen = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    const seenRevision = seen.chain[1].currentRevision!;
    assert.equal(seen.narration.activeVoiceoverVersionId, first);

    // Right revision, but a version id the server is not approving: refused.
    const wrongId = await post(base, { stage: 'voiceover', revision: seenRevision, versionId: first + 1000 });
    assert.equal(wrongId.status, 409);
    assert.equal(((await wrongId.json()) as { code: string }).code, 'APPROVAL_STALE');

    // A new take became current after the editor looked: what they saw can no longer be approved.
    const second = await addVoiceover(db);
    const stale = await post(base, { stage: 'voiceover', revision: seenRevision, versionId: first });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { code: string }).code, 'APPROVAL_STALE');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals where stage = 'voiceover'`;
    assert.equal(n, 0);

    const fresh = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    const ok = await post(base, { stage: 'voiceover', revision: fresh.chain[1].currentRevision!, versionId: second });
    assert.equal(ok.status, 201);
    const [row] = await db.sql<{ artifact_version_id: string; details: { versionId: number } }[]>`
      select artifact_version_id, details from studio.approvals where stage = 'voiceover'`;
    assert.equal(Number(row.artifact_version_id), second);
    assert.equal(row.details.versionId, second);
  });
});
