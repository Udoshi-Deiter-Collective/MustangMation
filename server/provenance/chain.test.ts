import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import type { ApprovalStage, TopicProvenance } from '../../src/types/provenance';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import type { Principal } from '../auth/context';
import { createTestUser, principalFor } from '../testSupport/authHarness';
import { adoptLegacyArtifacts } from './adoption';
import { claimFlagKey } from '../../src/utils/claimLint';
import { acknowledgementRecords, claimParts } from './claims';
import { grantApproval } from './approvals';
import { activateVersion, completeVersion, recordImportedMasterVersion, reserveVersion } from './artifacts';
import {
  computeProvenance, currentMasterInputs, isStoryboardApproved, masterApprovalRevision, narrationCheck, usableVoiceover, voiceoverApprovalRevision,
} from './chain';
import { masterInputRevision, runRevisions, sceneNarrationHashes, voiceoverFingerprint } from './revisions';
import { activeVersion } from './artifacts';
import { readItem } from '../db/workspaceRepository';

interface F { db: TestDatabase; dataDir: string; title: string; principal: Principal }

async function fixture(opts: { status?: 'approved' | 'draft'; media?: boolean } = {}): Promise<F> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const run = ws.runs[13] as ProductionRun;
  run.stage3!.verificationStatus = opts.status ?? 'approved';
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
  const { user } = await createTestUser(db.sql, { role: 'editor' });
  return { db, dataDir, title: ws.topics.find((t) => t.id === 13)!.title, principal: principalFor(user) };
}

async function cleanup(f: F): Promise<void> {
  fs.rmSync(f.dataDir, { recursive: true, force: true });
  await f.db.drop();
}

async function getRun(f: F): Promise<ProductionRun> {
  return (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
}

async function editRun(f: F, mutate: (run: ProductionRun) => void): Promise<void> {
  const [{ value }] = await f.db.sql<{ value: ProductionRun }[]>`select value from studio.runs where topic_id = 13`;
  const next = structuredClone(value);
  mutate(next);
  await f.db.sql`update studio.runs set value = ${f.db.sql.json(next as never)}, version = version + 1 where topic_id = 13`;
}

async function addVoiceover(f: F): Promise<number> {
  const run = await getRun(f);
  const scenes = run.stage3!.scenes;
  const rec = await reserveVersion(f.db.sql, {
    topicCode: '013', kind: 'voiceover', sceneNumber: null, fingerprint: voiceoverFingerprint(scenes, { provider: 'studio', voice: 'Kore', style: '', model: null, elevenLabsVoiceId: null }),
    revisions: { voiceover: runRevisions(run, f.title)!.narration }, jobId: null, provider: 'studio', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(f.db.sql, rec.id, { details: { sceneNarration: sceneNarrationHashes(scenes) } });
  await activateVersion(f.db.sql, rec.id);
  return rec.id;
}

async function addMaster(f: F): Promise<number> {
  const run = await getRun(f);
  const vo = await activeVersion(f.db.sql, '013', 'voiceover');
  const revs = runRevisions(run, f.title)!;
  const input = masterInputRevision(currentMasterInputs(run, f.title, vo, 'studio'));
  const rec = await reserveVersion(f.db.sql, {
    topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null,
    revisions: { storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, voiceover: revs.narration, input },
    jobId: null, provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(f.db.sql, rec.id, { details: { passedAllHardChecks: true } });
  await activateVersion(f.db.sql, rec.id);
  return rec.id;
}

async function approve(f: F, stage: ApprovalStage): Promise<void> {
  const prov = (await computeProvenance(f.db.sql, 13, { dataDir: f.dataDir }))!;
  const node = prov.chain.find((n) => n.stage === stage)!;
  assert.ok(node.currentRevision, `no revision for ${stage}`);
  const run = await getRun(f);
  const vo = await activeVersion(f.db.sql, '013', 'voiceover');
  const ma = await activeVersion(f.db.sql, '013', 'master');
  const details = stage === 'voiceover'
    ? { versionId: vo!.id, sceneNarration: sceneNarrationHashes(run.stage3!.scenes) }
    : stage === 'master' ? { versionId: ma!.id, inputRevision: ma!.inputRevision }
      : stage === 'claims' ? { parts: claimParts(run), acknowledgements: acknowledgementRecords(run) } : {};
  await grantApproval(f.db.sql, {
    topicId: 13, topicCode: '013', stage, revision: node.currentRevision!,
    artifactVersionId: stage === 'voiceover' ? vo!.id : stage === 'master' ? ma!.id : null, details, principal: f.principal, source: 'user', correlationId: null,
  });
}

async function prov(f: F): Promise<TopicProvenance> {
  return (await computeProvenance(f.db.sql, 13, { dataDir: f.dataDir }))!;
}

const node = (p: TopicProvenance, s: ApprovalStage) => p.chain.find((n) => n.stage === s)!;

async function fullyApproved(f: F): Promise<void> {
  await addVoiceover(f);
  await addMaster(f);
  await approve(f, 'storyboard');
  await approve(f, 'voiceover');
  await approve(f, 'master');
}

test('grantApproval writes one approval and one audit row; failure rolls both back', async () => {
  const f = await fixture();
  try {
    await grantApproval(f.db.sql, { topicId: 13, topicCode: '013', stage: 'storyboard', revision: 'a'.repeat(64), artifactVersionId: null, details: {}, principal: f.principal, source: 'user', correlationId: null });
    const [{ a, e }] = await f.db.sql<{ a: number; e: number }[]>`select
      (select count(*)::int from studio.approvals where topic_id = 13 and source = 'user') as a,
      (select count(*)::int from studio.audit_events where action = 'approval.granted') as e`;
    assert.deepEqual([a, e], [1, 1]);
    await f.db.sql`alter table studio.audit_events add constraint boom check (action <> 'approval.granted') not valid`;
    await assert.rejects(() => grantApproval(f.db.sql, { topicId: 13, topicCode: '013', stage: 'voiceover', revision: 'b'.repeat(64), artifactVersionId: null, details: {}, principal: f.principal, source: 'user', correlationId: null }));
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals where stage = 'voiceover'`;
    assert.equal(n, 0);
  } finally { await cleanup(f); }
});

test('all approved at current revisions', async () => {
  const f = await fixture();
  try {
    await fullyApproved(f);
    const p = await prov(f);
    assert.deepEqual(p.chain.map((n) => n.stage), ['storyboard', 'voiceover', 'claims', 'master']);
    assert.deepEqual(p.chain.map((n) => n.state), ['approved', 'approved', 'not_approved', 'approved']);
    assert.equal(p.narration.current, true);
    assert.equal(p.masterCurrent, true);
  } finally { await cleanup(f); }
});

test('narration edit resets voiceover and master, not storyboard', async () => {
  const f = await fixture();
  try {
    await fullyApproved(f);
    await editRun(f, (r) => { r.stage3!.scenes[1].voiceover += ' extra words'; });
    const p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'approved');
    assert.equal(node(p, 'voiceover').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'voiceover').reasons, [{ kind: 'narration_changed', scenes: [2] }]);
    assert.equal(node(p, 'master').state, 'waiting');
    assert.equal(node(p, 'master').waitingOn, 'voiceover');
    assert.equal(p.narration.current, false);
    assert.deepEqual(p.narration.changedScenes, [2]);
    assert.equal(p.masterCurrent, false);
  } finally { await cleanup(f); }
});

test('caption edit resets only the master', async () => {
  const f = await fixture();
  try {
    await fullyApproved(f);
    await editRun(f, (r) => { r.stage3!.scenes[1].kineticText += ' NEW'; });
    const p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'approved');
    assert.equal(node(p, 'voiceover').state, 'approved');
    assert.equal(node(p, 'master').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'master').reasons, [{ kind: 'captions_changed' }]);
    assert.equal(p.narration.current, true);
  } finally { await cleanup(f); }
});

test('timing change resets the storyboard and holds the rest', async () => {
  const f = await fixture();
  try {
    await fullyApproved(f);
    await editRun(f, (r) => { r.stage3!.scenes[0].endSec += 1; });
    const p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'storyboard').reasons, [{ kind: 'storyboard_changed' }]);
    for (const s of ['voiceover', 'master'] as const) {
      assert.equal(node(p, s).state, 'waiting');
      assert.equal(node(p, s).waitingOn, 'storyboard');
    }
  } finally { await cleanup(f); }
});

test('replaced voiceover and replaced master are reported', async () => {
  const f = await fixture();
  try {
    await fullyApproved(f);
    await addVoiceover(f);
    let p = await prov(f);
    assert.deepEqual(node(p, 'voiceover').reasons, [{ kind: 'voiceover_replaced' }]);
    await approve(f, 'voiceover');
    await addMaster(f);
    p = await prov(f);
    assert.equal(node(p, 'master').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'master').reasons, [{ kind: 'master_replaced' }]);
  } finally { await cleanup(f); }
});

test('legacy storyboard approval (boot adoption) and re-opened critic flag', async () => {
  const f = await fixture();
  try {
    // A run approved before approvals were tracked is honoured only through the one-time boot adoption's row.
    await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    const run = await getRun(f);
    assert.equal(await isStoryboardApproved(f.db.sql, 13, run), true);
    let p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'approved');
    assert.equal(node(p, 'storyboard').legacy, true);
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), true);
    await editRun(f, (r) => { r.stage3!.verificationStatus = 'revision_requested'; });
    p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'storyboard').reasons, [{ kind: 'storyboard_changed' }]);
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), false);
    // Adoption must not re-insert a migrated approval on every read.
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals where topic_id = 13`;
    assert.equal(n, 1);
  } finally { await cleanup(f); }
});

test('a workspace "approved" status with no approval row never approves, and reads mint no row (P2 CR-01)', async () => {
  const f = await fixture();
  try {
    // Boot adoption already ran on this database (before the topic was approved), as it has on every live studio.
    await f.db.sql`insert into studio.studio_meta (key, value) values ('provenance_adopted_at', ${f.db.sql.json({ at: 'earlier' })})`;
    const run = await getRun(f);
    assert.equal(run.stage3!.verificationStatus, 'approved');
    assert.equal(await isStoryboardApproved(f.db.sql, 13, run), false);
    const p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'not_approved');
    assert.equal(node(p, 'storyboard').legacy, false);
    assert.equal(node(p, 'storyboard').canApprove, true);
    await prov(f);
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals where topic_id = 13`;
    assert.equal(n, 0, 'a provenance read must never fabricate an approval');
  } finally { await cleanup(f); }
});

test('a storyboard row that names no approver does not open the gate (P2 CR-01)', async () => {
  const f = await fixture();
  try {
    const p0 = await prov(f);
    const revision = node(p0, 'storyboard').currentRevision!;
    // A pre-fix service-token row: source mcp, no approved_by.
    await f.db.sql`insert into studio.approvals (topic_id, stage, revision, approved_by, approved_by_label, source)
      values (13, 'storyboard', ${revision}, null, 'Service', 'mcp')`;
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), false);
    assert.notEqual(node(await prov(f), 'storyboard').state, 'approved');
    await approve(f, 'storyboard');
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), true);
  } finally { await cleanup(f); }
});

test('draft with no rows is not approved; missing artifacts block approval', async () => {
  const f = await fixture({ status: 'draft' });
  try {
    const p = await prov(f);
    assert.equal(node(p, 'storyboard').state, 'not_approved');
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), false);
    assert.equal(node(p, 'voiceover').canApprove, false);
    assert.equal(node(p, 'voiceover').blockedReason, 'Generate a voiceover first.');
    assert.equal(node(p, 'master').canApprove, false);
    assert.equal(node(p, 'master').blockedReason, 'Approve the voiceover first.');
    assert.deepEqual(p.narration, { activeVoiceoverVersionId: null, current: true, changedScenes: [], legacy: false });
  } finally { await cleanup(f); }
});

test('an adopted legacy voiceover is stale only because narration changed, not because of provider fields', async () => {
  const f = await fixture();
  try {
    const run = await getRun(f);
    const scenes = run.stage3!.scenes;
    // Legacy-style row: fingerprint from defaults that differ from today's admin routing, baseline from the run.
    const rec = await reserveVersion(f.db.sql, {
      topicCode: '013', kind: 'voiceover', sceneNumber: null, fingerprint: 'f'.repeat(64), revisions: {}, jobId: null,
      provider: 'studio', model: null, createdBy: null, createdByLabel: 'Studio upgrade', legacy: true,
    });
    await completeVersion(f.db.sql, rec.id, { details: { sceneNarration: sceneNarrationHashes(scenes) } });
    await activateVersion(f.db.sql, rec.id);
    const vo = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
    assert.equal(narrationCheck(run, vo).current, true);
    const edited = structuredClone(run);
    edited.stage3!.scenes[2].voiceover = 'something else entirely';
    assert.deepEqual(narrationCheck(edited, vo).changedScenes, [3]);
    assert.equal(voiceoverApprovalRevision(vo, run).length, 64);
    assert.equal(typeof masterApprovalRevision, 'function');
  } finally { await cleanup(f); }
});

test('without a voiceover version the master input uses the routed provider, not the previous master\'s (P2 WR-04)', () => {
  const run = structuredClone(stripView(createSeedWorkspace()).runs[13] as ProductionRun);
  run.stage3!.verificationStatus = 'approved';
  const routed = currentMasterInputs(run, 'T', null, 'studio');
  const withOldMaster: ProductionRun = {
    ...run,
    stage4: { ...(run.stage4 ?? {}), masterRender: { ...(run.stage4?.masterRender ?? {}), voiceoverProvider: 'elevenlabs' } } as ProductionRun['stage4'],
  };
  // The provider the last master happened to use must not leak into what "current" means for the next one.
  assert.deepEqual(currentMasterInputs(withOldMaster, 'T', null, 'studio').voiceover, routed.voiceover);
  assert.deepEqual(currentMasterInputs(run, 'T', null, 'studio', 'gemini').voiceover, { local: { provider: 'gemini' } });
});

async function clearLintFlag(f: F): Promise<void> {
  await editRun(f, (r) => { r.stage2!.sendTriggerLine = r.stage2!.sendTriggerLine.replace(/always/gi, 'often'); });
}

test('claims node sits between voiceover and master with no upstream dependency', async () => {
  const f = await fixture();
  try {
    const p = await prov(f);
    assert.deepEqual(p.chain.map((n) => n.stage), ['storyboard', 'voiceover', 'claims', 'master']);
    const c = node(p, 'claims');
    assert.equal(c.state, 'not_approved');
    assert.equal(c.waitingOn, null);
    assert.equal(c.canApprove, false);
    assert.equal(c.blockedReason, 'Resolve 1 claim flag(s) before signing off.');
  } finally { await cleanup(f); }
});

test('claims can be signed off once flags are resolved, independent of other stages', async () => {
  const f = await fixture({ status: 'draft' });
  try {
    await clearLintFlag(f);
    const before = await prov(f);
    assert.equal(node(before, 'claims').canApprove, true);
    assert.equal(node(before, 'claims').blockedReason, null);
    await approve(f, 'claims');
    const p = await prov(f);
    assert.equal(node(p, 'claims').state, 'approved');
    assert.equal(node(p, 'storyboard').state, 'not_approved');
    assert.equal(node(p, 'master').state, before.chain.find((n) => n.stage === 'master')!.state);
  } finally { await cleanup(f); }
});

test('claims go stale with the changed part named; visual edits do not stale them', async () => {
  const f = await fixture();
  try {
    await clearLintFlag(f);
    await approve(f, 'claims');
    await editRun(f, (r) => { r.stage3!.scenes[0].visualAction += ' x'; r.stage3!.scenes[0].endSec += 1; });
    assert.equal(node(await prov(f), 'claims').state, 'approved');
    await editRun(f, (r) => { r.stage3!.scenes[0].voiceover += ' more words'; });
    const p = await prov(f);
    assert.equal(node(p, 'claims').state, 'needs_reapproval');
    assert.deepEqual(node(p, 'claims').reasons, [{ kind: 'claims_changed', parts: ['script'] }]);
  } finally { await cleanup(f); }
});

test('a claims row without details.parts yields no named parts; publish copy never touches voiceover or master', async () => {
  const f = await fixture();
  try {
    await clearLintFlag(f);
    await fullyApproved(f);
    const cur = node(await prov(f), 'claims').currentRevision!;
    await grantApproval(f.db.sql, { topicId: 13, topicCode: '013', stage: 'claims', revision: cur, artifactVersionId: null, details: {}, principal: f.principal, source: 'user', correlationId: null });
    await editRun(f, (r) => { r.stage5!.package.tiktok.caption += ' extra'; });
    const p = await prov(f);
    assert.deepEqual(node(p, 'claims').reasons, [{ kind: 'claims_changed', parts: [] }]);
    assert.equal(node(p, 'voiceover').state, 'approved');
    assert.equal(node(p, 'master').state, 'approved');
  } finally { await cleanup(f); }
});

// WR-03: a critic re-run can report new claim flags with identical text, so the revision alone cannot keep the
// sign-off current: an open flag makes it not current until it is fixed or acknowledged (D-08).
function addCriticFlag(r: ProductionRun): void {
  const scene = [...r.stage3!.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber)[0];
  const quote = scene.voiceover.trim().split(/\s+/).slice(0, 3).join(' ');
  const location = { kind: 'scene' as const, ref: `scene:${scene.sceneNumber}:voiceover` };
  r.stage3!.claimFlags = [{ key: claimFlagKey('critic', location, quote), source: 'critic', location, quote, issue: 'Over-precise.' }];
}

test('a new open claim flag with unchanged text makes the claims sign-off not current (WR-03)', async () => {
  const f = await fixture();
  try {
    await clearLintFlag(f);
    await approve(f, 'claims');
    const signed = node(await prov(f), 'claims');
    assert.equal(signed.state, 'approved');
    await editRun(f, addCriticFlag);
    const c = node(await prov(f), 'claims');
    assert.equal(c.currentRevision, signed.currentRevision, 'flags alone do not move the revision');
    assert.notEqual(c.state, 'approved');
    assert.equal(c.canApprove, false);
    assert.equal(c.blockedReason, 'Resolve 1 claim flag(s) before signing off.');
  } finally { await cleanup(f); }
});

test('a flag acknowledged after sign-off needs a fresh sign-off so the record carries it (WR-03, D-08)', async () => {
  const f = await fixture();
  try {
    await clearLintFlag(f);
    await approve(f, 'claims');
    await editRun(f, addCriticFlag);
    await editRun(f, (r) => {
      const flag = r.stage3!.claimFlags![0];
      r.claimAcknowledgements = { [flag.key]: { reason: 'Rounded figure, stated as such.', quote: flag.quote, locationLabel: 'x', byUserId: 'u', byLabel: 'Ana', at: '2026-12-18T00:00:00Z' } };
    });
    const c = node(await prov(f), 'claims');
    assert.equal(c.state, 'needs_reapproval');
    assert.equal(c.canApprove, true);
    await approve(f, 'claims');
    assert.equal(node(await prov(f), 'claims').state, 'approved');
  } finally { await cleanup(f); }
});

test('claims cannot be signed off without claim content', async () => {
  const f = await fixture();
  try {
    await editRun(f, (r) => { delete r.stage2; delete r.stage5; });
    const c = node(await prov(f), 'claims');
    assert.equal(c.canApprove, false);
    assert.equal(c.blockedReason, 'Write the script and run research first.');
  } finally { await cleanup(f); }
});

const uploadMaster = (f: F, passed = true) => recordImportedMasterVersion(f.db.sql, '013', 'VID_013_external_abcd1234.mp4', {
  source: 'external-upload', passed, createdBy: null, createdByLabel: 'Test', details: { qaSchema: 'measured-1' },
});

test('skipping the voiceover lets the master be approved without a take', async () => {
  const f = await fixture();
  try {
    await addMaster(f);
    await approve(f, 'storyboard');
    assert.equal(node(await prov(f), 'master').state, 'waiting');
    await editRun(f, (run) => { run.stage4!.voiceoverSkipped = true; });
    const skipped = await prov(f);
    assert.equal(node(skipped, 'voiceover').state, 'skipped');
    assert.equal(node(skipped, 'master').state, 'not_approved');
    assert.equal(node(skipped, 'master').canApprove, true);
    await approve(f, 'master');
    assert.equal(node(await prov(f), 'master').state, 'approved');
  } finally { await cleanup(f); }
});

test('skipping the voiceover never skips the storyboard approval', async () => {
  const f = await fixture();
  try {
    await addMaster(f);
    await editRun(f, (run) => { run.stage4!.voiceoverSkipped = true; });
    const master = node(await prov(f), 'master');
    assert.deepEqual([master.state, master.waitingOn, master.canApprove, master.blockedReason],
      ['waiting', 'storyboard', false, 'Approve the storyboard first.']);
  } finally { await cleanup(f); }
});

test('a skipped, stale take no longer blocks the render; a current take is still used', async () => {
  const f = await fixture();
  try {
    await addVoiceover(f);
    await editRun(f, (run) => { run.stage4!.voiceoverSkipped = true; });
    const take = await activeVersion(f.db.sql, '013', 'voiceover');
    assert.equal(usableVoiceover(await getRun(f), take)?.id, take!.id);
    await editRun(f, (run) => { run.stage3!.scenes[0].voiceover += ' Edited.'; });
    const run = await getRun(f);
    assert.equal(usableVoiceover(run, take), null);
    await approve(f, 'storyboard');
    const p = await prov(f);
    assert.equal(p.narration.current, true);
    assert.deepEqual([node(p, 'voiceover').canApprove, node(p, 'voiceover').blockedReason], [false, 'Regenerate the voiceover first.']);
    assert.equal(usableVoiceover({ ...run, stage4: { ...run.stage4!, voiceoverSkipped: false } }, take)?.id, take!.id);
  } finally { await cleanup(f); }
});

test('an uploaded master needs no voiceover and counts as current', async () => {
  const f = await fixture();
  try {
    await uploadMaster(f);
    await approve(f, 'storyboard');
    const p = await prov(f);
    assert.equal(p.masterCurrent, true);
    assert.equal(node(p, 'voiceover').state, 'skipped');
    assert.equal(node(p, 'master').canApprove, true);
    await approve(f, 'master');
    assert.equal(node(await prov(f), 'master').state, 'approved');
  } finally { await cleanup(f); }
});
