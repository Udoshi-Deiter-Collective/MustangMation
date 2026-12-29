import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import type { TopicProvenance } from '../../src/types/provenance';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import type { Principal } from '../auth/context';
import { createTestUser, principalFor } from '../testSupport/authHarness';
import { adoptLegacyArtifacts } from './adoption';
import { grantApproval } from './approvals';
import { activateVersion, completeVersion, recordImportedMasterVersion, reserveVersion } from './artifacts';
import {
  computeProvenance, currentMasterInputs, isStoryboardApproved, narrationCheck, usableVoiceover,
} from './chain';
import { jobFingerprint, masterInputRevision, runRevisions, sceneNarrationHashes, voiceoverFingerprint } from './revisions';
import { activeVersion, type ArtifactVersionRecord } from './artifacts';
import { assertMasterPublishable } from './publishGate';
import { scriptTokens } from '../../src/utils/narrationTimeline';
import { readItem } from '../db/workspaceRepository';
import { initAdminSettings, resetAdminSettingsCacheForTests } from '../adminSettingsStore';
import { jobConfig } from '../jobs/config';
import { createRenderHandler } from '../jobs/handlers/render';
import { createJobRuntime } from '../jobs/runtime';
import { createJobService } from '../jobs/service';
import type { JobPrincipal } from '../jobs/types';
import { canvasEncoder, setRemotionEncoderLoader } from '../masterEncoder';
import { pcmToWav } from '../providerClient';
import { resolveArtifactFilePath } from '../storage';
import { saveVoiceoverTake } from '../testSupport/voiceoverTake';
import { videoContent, videoContentRevision } from './wholeVideo';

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

/** `inputRevision` defaults to the current inputs, as recorded by a canvas render. */
async function addMaster(f: F, inputRevision?: string): Promise<number> {
  const run = await getRun(f);
  const vo = await activeVersion(f.db.sql, '013', 'voiceover');
  const revs = runRevisions(run, f.title)!;
  const input = inputRevision ?? masterInputRevision(currentMasterInputs(run, f.title, vo, 'studio'));
  const rec = await reserveVersion(f.db.sql, {
    topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null,
    revisions: { storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, voiceover: revs.narration, input },
    jobId: null, provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(f.db.sql, rec.id, { details: { passedAllHardChecks: true } });
  await activateVersion(f.db.sql, rec.id);
  return rec.id;
}

async function approveStoryboard(f: F): Promise<void> {
  const node = storyboardOf(await prov(f));
  assert.ok(node.currentRevision);
  await grantApproval(f.db.sql, {
    topicId: 13, topicCode: '013', stage: 'storyboard', revision: node.currentRevision, artifactVersionId: null, details: {},
    principal: f.principal, source: 'user', correlationId: null,
  });
}

async function prov(f: F): Promise<TopicProvenance> {
  return (await computeProvenance(f.db.sql, 13, { dataDir: f.dataDir }))!;
}

const storyboardOf = (p: TopicProvenance) => p.chain.find((n) => n.stage === 'storyboard')!;

test('grantApproval writes one approval and one audit row; failure rolls both back', async () => {
  const f = await fixture();
  try {
    await grantApproval(f.db.sql, { topicId: 13, topicCode: '013', stage: 'storyboard', revision: 'a'.repeat(64), artifactVersionId: null, details: {}, principal: f.principal, source: 'user', correlationId: null });
    const [{ a, e }] = await f.db.sql<{ a: number; e: number }[]>`select
      (select count(*)::int from studio.approvals where topic_id = 13 and source = 'user') as a,
      (select count(*)::int from studio.audit_events where action = 'approval.granted') as e`;
    assert.deepEqual([a, e], [1, 1]);
    await f.db.sql`alter table studio.audit_events add constraint boom check (action <> 'approval.granted') not valid`;
    await assert.rejects(() => grantApproval(f.db.sql, { topicId: 13, topicCode: '013', stage: 'storyboard', revision: 'b'.repeat(64), artifactVersionId: null, details: {}, principal: f.principal, source: 'user', correlationId: null }));
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 1);
  } finally { await cleanup(f); }
});

test('the storyboard is the only approval; older ledger rows for other stages are ignored', async () => {
  const f = await fixture();
  try {
    for (const stage of ['voiceover', 'master', 'claims']) {
      await f.db.sql`insert into studio.approvals (topic_id, stage, revision, approved_by_label, source)
        values (13, ${stage}, ${'d'.repeat(64)}, 'Earlier', 'user')`;
    }
    await approveStoryboard(f);
    const p = await prov(f);
    assert.deepEqual(p.chain.map((n) => [n.stage, n.state]), [['storyboard', 'approved']]);
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 4, 'history is kept');
  } finally { await cleanup(f); }
});

test('edits put the voiceover or the master out of date without any approval', async () => {
  const f = await fixture();
  try {
    await addVoiceover(f);
    await addMaster(f);
    await approveStoryboard(f);
    let p = await prov(f);
    assert.deepEqual([p.narration.current, p.masterCurrent], [true, true]);

    await editRun(f, (r) => { r.stage3!.scenes[1].kineticText += ' NEW'; });
    p = await prov(f);
    assert.deepEqual([storyboardOf(p).state, p.narration.current, p.masterCurrent], ['approved', true, false], 'a caption edit');

    await editRun(f, (r) => { r.stage3!.scenes[1].voiceover += ' extra words'; });
    p = await prov(f);
    assert.deepEqual([storyboardOf(p).state, p.narration.current, p.masterCurrent], ['approved', false, false], 'a narration edit');
    assert.deepEqual(p.narration.changedScenes, [2]);

    await editRun(f, (r) => { r.stage3!.scenes[0].endSec += 1; });
    assert.equal(storyboardOf(await prov(f)).state, 'needs_reapproval', 'a timing edit');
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
    assert.equal(storyboardOf(p).state, 'approved');
    assert.equal(storyboardOf(p).legacy, true);
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), true);
    await editRun(f, (r) => { r.stage3!.verificationStatus = 'revision_requested'; });
    p = await prov(f);
    assert.equal(storyboardOf(p).state, 'needs_reapproval');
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
    assert.equal(storyboardOf(p).state, 'not_approved');
    assert.equal(storyboardOf(p).legacy, false);
    assert.equal(storyboardOf(p).canApprove, true);
    await prov(f);
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals where topic_id = 13`;
    assert.equal(n, 0, 'a provenance read must never fabricate an approval');
  } finally { await cleanup(f); }
});

test('a storyboard row that names no approver does not open the gate (P2 CR-01)', async () => {
  const f = await fixture();
  try {
    const p0 = await prov(f);
    const revision = storyboardOf(p0).currentRevision!;
    // A pre-fix service-token row: source mcp, no approved_by.
    await f.db.sql`insert into studio.approvals (topic_id, stage, revision, approved_by, approved_by_label, source)
      values (13, 'storyboard', ${revision}, null, 'Service', 'mcp')`;
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), false);
    assert.notEqual(storyboardOf(await prov(f)).state, 'approved');
    await approveStoryboard(f);
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), true);
  } finally { await cleanup(f); }
});

test('draft with no rows is not approved', async () => {
  const f = await fixture({ status: 'draft' });
  try {
    const p = await prov(f);
    assert.equal(storyboardOf(p).state, 'not_approved');
    assert.equal(await isStoryboardApproved(f.db.sql, 13, await getRun(f)), false);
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

const uploadMaster = (f: F, passed = true) => recordImportedMasterVersion(f.db.sql, '013', 'VID_013_external_abcd1234.mp4', {
  source: 'external-upload', passed, createdBy: null, createdByLabel: 'Test', details: { qaSchema: 'measured-1' },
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
    await approveStoryboard(f);
    const p = await prov(f);
    assert.equal(p.narration.current, true);
    assert.equal(usableVoiceover({ ...run, stage4: { ...run.stage4!, voiceoverSkipped: false } }, take)?.id, take!.id);
  } finally { await cleanup(f); }
});

test('an uploaded master needs no voiceover and counts as current', async () => {
  const f = await fixture();
  try {
    await uploadMaster(f);
    await approveStoryboard(f);
    const p = await prov(f);
    assert.equal(p.masterCurrent, true);
  } finally { await cleanup(f); }
});

test('inputs of a master without stored take words keep the hashes they had before the narration clock', () => {
  const scene = (n: number) => ({
    sceneNumber: n, startSec: (n - 1) * 5, endSec: n * 5, voiceover: `Narration ${n}`, visualAction: `Action ${n}`, kineticText: `Text ${n}`,
    audioSfx: 'whoosh', visualTemplate: 'metric-callout', hasFace: false, highlightWords: ['save'], assetPrompt: `Prompt ${n}`,
  });
  const run = {
    topicId: 13, format: 'rapid-30s', updatedAt: 'x',
    stage3: { generatedAt: 'x', verificationStatus: 'approved', scenes: [scene(1), scene(2), scene(3)], criticFlags: [] },
  } as unknown as ProductionRun;
  const take = { id: 7, fingerprint: 'f'.repeat(64), provider: 'gemini', details: { durationSec: 29 } } as unknown as ArtifactVersionRecord;
  // Captured from the code as it was before this change.
  const saved = masterInputRevision(currentMasterInputs(run, 'T', take, 'studio', 'studio'));
  assert.equal(saved, '864e12c12ac1424fa58c380627ae7e628bdbec14ec445b6f11637d11d5c43c2b');
  assert.equal(
    masterInputRevision(currentMasterInputs(run, 'T', null, 'deepgram', 'gemini')),
    '13daaf504e1ca23f707fc527868ed28422d15870b013e1ba382fee7b6a88cf01',
  );
  assert.equal(
    jobFingerprint('render', '013', {
      inputRevision: saved, voiceover: { versionId: 7, fingerprint: 'f'.repeat(64) }, format: 'rapid-30s', includeBrandMark: true,
    }),
    '8fdebb06cd4191b7feb15f17e99a87239ac7be3a7669ca9494b29acb34ef2aa9',
  );
  // A master from before the clock is judged the same way even if its take gains words later.
  const timed = { ...take, details: { ...take.details, words: [{ text: 'Narration', start: 0, end: 1 }], timingSource: 'flite', leadTrimSec: 0 } };
  assert.equal(masterInputRevision(currentMasterInputs(run, 'T', timed, 'studio', 'studio', null, { passedAllHardChecks: true })), saved);
  assert.notEqual(masterInputRevision(currentMasterInputs(run, 'T', timed, 'studio', 'studio')), saved);
});

/** Gives a take the word timings a voiceover job stores. */
async function timeTake(f: F, id: number): Promise<void> {
  const tokens = (await getRun(f)).stage3!.scenes.flatMap((s) => scriptTokens(s.voiceover));
  const words = tokens.map((text, i) => ({ text, start: i * 0.37, end: (i + 1) * 0.37 }));
  await completeVersion(f.db.sql, id, { details: { words, timingSource: 'flite', leadTrimSec: 0 } });
}

const publishable = async (f: F): Promise<void> => {
  const master = (await activeVersion(f.db.sql, '013', 'master'))!;
  await assertMasterPublishable(f.db.sql, { topicCode: '013', filename: master.filename, topicId: 13, dataDir: f.dataDir });
};
const notCurrent = (err: Error & { code?: string }) => err.code === 'MASTER_NOT_CURRENT';

test('a master made on the narration clock is current and publishable until the take changes', async () => {
  const f = await fixture();
  try {
    await timeTake(f, await addVoiceover(f));
    const take = await activeVersion(f.db.sql, '013', 'voiceover');
    const run = await getRun(f);
    const inputs = currentMasterInputs(run, f.title, take, 'studio');
    assert.equal(inputs.clock, 'narration-1');
    const master = await addMaster(f);
    // The input revision was computed with the clock; without the clock on record the master would read out of date.
    assert.equal((await prov(f)).masterCurrent, false);
    await completeVersion(f.db.sql, master, { details: { clock: 'narration-1', qaSchema: 'measured-1' } });
    assert.equal((await prov(f)).masterCurrent, true);
    await publishable(f);

    await timeTake(f, await addVoiceover(f));
    assert.equal((await prov(f)).masterCurrent, false);
    await assert.rejects(publishable(f), notCurrent);
  } finally { await cleanup(f); }
});

test('a master and take from before the narration clock keep their status', async () => {
  const f = await fixture();
  try {
    const take = await addVoiceover(f);
    const master = await addMaster(f);
    await completeVersion(f.db.sql, master, { details: { qaSchema: 'measured-1' } });
    assert.equal((await prov(f)).masterCurrent, true);
    await publishable(f);
    await timeTake(f, take);
    assert.equal((await prov(f)).masterCurrent, true, 'words on the take do not change what the master was made from');

    await addVoiceover(f);
    assert.equal((await prov(f)).masterCurrent, false);
    await assert.rejects(publishable(f), notCurrent);
  } finally { await cleanup(f); }
});

async function withRenderEngine(value: string | undefined, run: () => Promise<void>): Promise<void> {
  const previous = process.env.RENDER_ENGINE;
  const set = (v: string | undefined) => { if (v === undefined) delete process.env.RENDER_ENGINE; else process.env.RENDER_ENGINE = v; };
  set(value);
  try { await run(); } finally { set(previous); }
}
const ENGINE_SETTINGS = [undefined, 'canvas', 'remotion', 'compositor'];

test('a master of any engine is current and publishable whatever RENDER_ENGINE is now, until the take changes', async () => {
  for (const engine of ['canvas', 'remotion', 'compositor'] as const) {
    const f = await fixture();
    try {
      await timeTake(f, await addVoiceover(f));
      const take = await activeVersion(f.db.sql, '013', 'voiceover');
      const inputs = currentMasterInputs(await getRun(f), f.title, take, 'studio', undefined, null, null, engine);
      assert.equal(inputs.engine, engine === 'canvas' ? undefined : engine);
      const master = await addMaster(f, masterInputRevision(inputs));
      await completeVersion(f.db.sql, master, {
        details: { clock: 'narration-1', qaSchema: 'measured-1', ...(engine === 'canvas' ? {} : { engine }) },
      });
      for (const setting of ENGINE_SETTINGS) {
        await withRenderEngine(setting, async () => {
          assert.equal((await prov(f)).masterCurrent, true, `${engine} master with RENDER_ENGINE=${setting}`);
          await publishable(f);
        });
      }
      // The other engine's record on the same revision is not believed.
      await completeVersion(f.db.sql, master, { details: { engine: engine === 'remotion' ? 'canvas' : 'remotion' } });
      assert.equal((await prov(f)).masterCurrent, false);
      await completeVersion(f.db.sql, master, { details: { engine } });
      assert.equal((await prov(f)).masterCurrent, true);

      await timeTake(f, await addVoiceover(f));
      for (const setting of ENGINE_SETTINGS) {
        await withRenderEngine(setting, async () => {
          assert.equal((await prov(f)).masterCurrent, false);
          await assert.rejects(publishable(f), notCurrent);
        });
      }
    } finally { await cleanup(f); }
  }
});

test('the render job records its engine, and neither engine reuses the other\'s master', async () => {
  const f = await fixture();
  const principal: JobPrincipal = { userId: null, label: 'Test', role: 'editor', via: 'api' };
  const serviceFor = (renderEngine: 'canvas' | 'remotion') => {
    const config = { ...jobConfig({}), pollIntervalMs: 50, renderEngine };
    const handlers = { render: createRenderHandler({ sql: f.db.sql, dataDir: f.dataDir, config }) };
    return { service: createJobService({ sql: f.db.sql, handlers, config }), runtime: createJobRuntime({ sql: f.db.sql, handlers, config, dataDir: f.dataDir }) };
  };
  const remotion = serviceFor('remotion');
  const canvas = serviceFor('canvas');
  const request = { kind: 'render', topicId: 13 } as const;
  try {
    await initAdminSettings(f.db.sql, { refreshMs: 0 });
    await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    setRemotionEncoderLoader(null);
    await assert.rejects(remotion.service.submit(request, principal), { statusCode: 503, message: /not available in this build/ });

    // The canvas encoder stands in for the Remotion one: this is about what the job records, not about the picture.
    let layout: unknown = { captions: [{ startSec: 0, endSec: 1 }] };
    setRemotionEncoderLoader(async () => async (input) => ({ ...await canvasEncoder(input), captionLayout: layout }));
    await assert.rejects(remotion.service.submit(request, principal), { statusCode: 400, message: /needs a voiceover take with word timings/ });

    const scenes = (await getRun(f)).stage3!.scenes;
    const takeId = await saveVoiceoverTake(f.db.sql, '013', scenes, { starts: scenes.map((s) => s.startSec), totalSec: 30 });
    const take = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
    assert.equal(take.id, takeId);
    const tone = Buffer.alloc(48000 * 2 * 29.7);
    for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / 48000)), i * 2);
    const takePath = resolveArtifactFilePath('013', take.filename, f.dataDir);
    fs.mkdirSync(path.dirname(takePath), { recursive: true });
    fs.writeFileSync(takePath, pcmToWav(tone, 48000));

    const render = async (): Promise<ArtifactVersionRecord> => {
      const { job } = await remotion.service.submit({ ...request, force: true }, principal);
      const done = await remotion.service.wait(job.id, 110_000, principal);
      assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
      assert.equal('captionLayout' in (done.result as { master: object }).master, false);
      return (await activeVersion(f.db.sql, '013', 'master'))!;
    };
    remotion.runtime.start();
    const first = await render();
    assert.deepEqual([first.details.engine, first.details.clock, first.details.captionLayout], ['remotion', 'narration-1', layout]);
    assert.equal((await prov(f)).masterCurrent, true);
    await publishable(f);
    assert.equal((await remotion.service.submit(request, principal)).deduplicated, 'succeeded');

    layout = { captions: 'x'.repeat(200 * 1024) };
    const second = await render();
    assert.deepEqual([second.details.captionLayout, second.details.captionLayoutOmitted], [undefined, true]);
    await remotion.runtime.stop(500);
    assert.equal((await canvas.service.submit(request, principal)).deduplicated, null);
  } finally {
    setRemotionEncoderLoader(null);
    await remotion.runtime.stop(500);
    resetAdminSettingsCacheForTests();
    await cleanup(f);
  }
});

test('a render queued behind a voiceover job is refused before that voiceover is bought when its engine cannot run', async () => {
  const f = await fixture();
  try {
    await initAdminSettings(f.db.sql, { refreshMs: 0 });
    await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    const prepare = (renderEngine: 'canvas' | 'remotion') => createRenderHandler({ sql: f.db.sql, dataDir: f.dataDir, config: { ...jobConfig({}), renderEngine } })
      .prepare({ kind: 'render', topicId: 13 }, { userId: null, label: 'Test', role: 'editor', via: 'api' }, { afterVoiceover: { fingerprint: 'e'.repeat(64) } });
    setRemotionEncoderLoader(null);
    await assert.rejects(prepare('remotion'), { statusCode: 503, message: /not available in this build/ });
    setRemotionEncoderLoader(async () => canvasEncoder);
    const [remotion, canvas] = [await prepare('remotion'), await prepare('canvas')];
    assert.notEqual(jobFingerprint('render', '013', remotion.fingerprintInputs), jobFingerprint('render', '013', canvas.fingerprintInputs));
  } finally {
    setRemotionEncoderLoader(null);
    resetAdminSettingsCacheForTests();
    await cleanup(f);
  }
});

test('a render refused for a film out of step with the voiceover says so, not that the scenes changed', async () => {
  const f = await fixture();
  try {
    await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    const run = await getRun(f);
    const content = await videoContent(f.db.sql, run);
    const film = await reserveVersion(f.db.sql, {
      topicCode: '013', kind: 'video', sceneNumber: null, fingerprint: null, revisions: { input: videoContentRevision(content) }, jobId: null,
      provider: 'runway', model: null, createdBy: null, createdByLabel: 'Test',
    });
    await completeVersion(f.db.sql, film.id, { details: { shots: content.shots, totalSec: content.totalSec, filmSec: 30 } });
    await activateVersion(f.db.sql, film.id);
    const starts = run.stage3!.scenes.map((s, i) => s.startSec + (i === 2 ? 2.5 : 0));
    await saveVoiceoverTake(f.db.sql, '013', run.stage3!.scenes, { starts, totalSec: 30 });
    const handler = createRenderHandler({ sql: f.db.sql, dataDir: f.dataDir, config: jobConfig({}) });
    await assert.rejects(handler.prepare({ kind: 'render', topicId: 13 }, { userId: null, label: 'Test', role: 'editor', via: 'api' }),
      { statusCode: 409, message: /current timing\. Generate the video again/ });
  } finally { await cleanup(f); }
});
