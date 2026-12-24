/** The whole generated-video path with real FFmpeg and a faked Google call: clips are bought once, joined, checked and tracked. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { JobView } from '../src/types/jobs';
import type { MasterRenderResult } from '../src/types/media';
import type { ProductionRun, StoryboardScene } from '../src/types/pipeline';
import { diffItem } from '../src/utils/itemFields';
import { SERVICE_PRINCIPAL } from './auth/context';
import { bootstrapStorage } from './db/firstStart';
import { setSqlForTests } from './db/pool';
import { LEGACY_WORKSPACE_ID } from './db/workspaceScope';
import { placeClipNarration } from './clipMedia';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { applyWriteBatch, readItem } from './db/workspaceRepository';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createSceneClipHandler } from './jobs/handlers/sceneClip';
import { getJobById } from './jobs/repository';
import { createJobRuntime, setCurrentJobRuntime, type JobRuntime } from './jobs/runtime';
import { createJobService, type JobService } from './jobs/service';
import { registerMediaQaRoutes } from './mediaQaRoutes';
import type { OmniCreate } from './omniVideo';
import { adoptLegacyArtifacts } from './provenance/adoption';
import { activateVersion, activeVersion, completeVersion, reserveVersion } from './provenance/artifacts';
import { computeProvenance } from './provenance/chain';
import { resolveArtifactFilePath } from './storage';
import { withPrincipal } from './testSupport/authHarness';

const TOPIC = 13;
const CODE = '013';
const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;

let dataDir: string;
let db: TestDatabase;
let runtime: JobRuntime;
let service: JobService;
const requests: { prompt: string; seconds: number }[] = [];
let respond: (seconds: number) => Promise<{ data?: string } | undefined>;

/** A flat blue 720p clip whose narrator starts 0.4 s in, over quiet background noise, as generated clips do. */
async function fakeClip(seconds: number, noise = 'color=pink:amplitude=0.02', delayMs = 400): Promise<{ data: string }> {
  const file = path.join(dataDir, `fake-${seconds}-${requests.length}.mp4`);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x2040C0:s=720x1280:r=24:d=${seconds}`,
    '-f', 'lavfi', '-i', `anoisesrc=${noise}:d=${seconds}:seed=1`,
    '-f', 'lavfi', '-i', "flite=text='This is the narrator speaking now':voice=slt",
    '-filter_complex', `[2:a]aresample=48000,adelay=${delayMs}:all=1[v];[1:a]aresample=48000[n];[n][v]amix=inputs=2:duration=first:normalize=0[a]`,
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(seconds), file]);
  return { data: (await readFile(file)).toString('base64') };
}

const create: OmniCreate = async ({ prompt, seconds }) => {
  requests.push({ prompt, seconds });
  return respond(seconds);
};

async function currentRun(): Promise<{ run: ProductionRun; version: number }> {
  const item = await readItem(db.sql, 'run', TOPIC);
  return { run: item!.value as ProductionRun, version: item!.version };
}

async function edit(change: (run: ProductionRun) => ProductionRun): Promise<void> {
  const { run, version } = await currentRun();
  const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: TOPIC, baseVersion: version, changes: diffItem('run', TOPIC, run, change(run)) }], { atomic: true });
  assert.equal(result.results[0].status, 'applied');
}

const editScene = (n: number, visualAction: string) => edit((run) => ({
  ...run, stage3: { ...run.stage3!, scenes: run.stage3!.scenes.map((s) => (s.sceneNumber === n ? { ...s, visualAction } : s)) },
}));

async function settle(view: JobView): Promise<JobView> {
  const deadline = Date.now() + 120_000;
  let job = view;
  while (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.state)) {
    assert.ok(Date.now() < deadline, `job stuck in ${job.state}`);
    await new Promise((r) => setTimeout(r, 100));
    job = await service.get(view.id, principal);
  }
  return job;
}

const clip = async (sceneNumber: number) => settle((await service.submit({ kind: 'scene_clip', topicId: TOPIC, sceneNumber }, principal)).job);
const provenance = async () => (await computeProvenance(db.sql, TOPIC, { dataDir }))!;

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-clips-'));
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapStorage(db.sql, { dataDir });
  await adoptLegacyArtifacts(db.sql, { dataDir });
  const config = { ...jobConfig({}), pollIntervalMs: 50, retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 } };
  const handlers = { ...createJobHandlers({ sql: db.sql, dataDir, config }), scene_clip: createSceneClipHandler({ sql: db.sql, dataDir, config, routing: () => 'omni', omniCreate: create }) };
  runtime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  service = createJobService({ sql: db.sql, handlers, config });
  setCurrentJobRuntime(runtime);
  runtime.start();
  respond = fakeClip;
  await edit((run) => ({
    ...run,
    stage3: { ...run.stage3!, characters: 'Mia, 24, short red hair, green coat.' },
  }));
});

after(async () => {
  await runtime?.stop(2000);
  setCurrentJobRuntime(null);
  setSqlForTests(null);
  await db.drop();
  await rm(dataDir, { force: true, recursive: true });
});

test('a storyboard becomes a finished video made of its clips', async () => {
  const { run } = await currentRun();
  const scenes = run.stage3!.scenes;
  assert.equal((await provenance()).visuals!.mode, 'studio');
  // No style chosen for this video: the account's default applies, not the storyboard's own 2.5D look.
  await db.sql`insert into studio.visual_style_settings (workspace_id, default_style_id) values (${LEGACY_WORKSPACE_ID}, 'anime-90s')`;

  await clip(scenes[0].sceneNumber);
  const partial = await provenance();
  assert.equal(partial.visuals!.mode, 'clips');
  assert.match(partial.visuals!.blockedReason!, /have no video clip/);
  await assert.rejects(service.submit({ kind: 'render', topicId: TOPIC }, principal), /no video clip/);

  for (const scene of scenes.slice(1)) assert.equal((await clip(scene.sceneNumber)).state, 'succeeded');
  assert.equal(requests.length, scenes.length);
  for (const [i, scene] of scenes.entries()) {
    assert.ok(requests[i].prompt.includes('1990s hand-painted cel anime'));
    assert.ok(!requests[i].prompt.includes('Kurzgesagt'));
    assert.ok(requests[i].prompt.includes('Mia, 24, short red hair'));
    assert.ok(requests[i].prompt.includes(scene.voiceover.replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim()));
    assert.equal(requests[i].seconds, Math.max(3, Math.ceil(scene.endSec - scene.startSec)));
  }
  const done = await provenance();
  assert.equal(done.visuals!.blockedReason, null);
  assert.ok(done.visuals!.clips.every((c) => c.state === 'current'));
  assert.equal(done.chain.find((n) => n.stage === 'voiceover')!.state, 'skipped');

  const job = await settle((await service.submit({ kind: 'render', topicId: TOPIC }, principal)).job);
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
  const master = (job.result as { kind: 'render'; master: MasterRenderResult }).master;
  assert.deepEqual(master.report.qaChecks.filter((c) => !c.passed), []);
  assert.equal(master.report.qaChecks.length, 11);
  assert.equal(master.report.passedAllHardChecks, true);
  assert.equal(master.report.durationSec, 30);
  assert.equal(master.narration, 'generated-clips');
  assert.equal(master.voiceoverProvider, undefined);
  assert.equal(master.report.qaChecks.find((c) => c.id === 'bin-proof')!.status, 'not_assessed');
  assert.equal((await provenance()).masterCurrent, true);

  // The video shows through untouched, and the caption band is drawn over it.
  const file = resolveArtifactFilePath(CODE, master.filename, dataDir);
  if (process.env.KEEP_CLIP_RENDER) await writeFile(process.env.KEEP_CLIP_RENDER, await readFile(file));
  const frame = execFileSync('ffmpeg', ['-v', 'error', '-ss', '2', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024 });
  const at = (x: number, y: number) => [...frame.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
  for (const [x, y] of [[20, 20], [540, 600], [1060, 1900]]) at(x, y).forEach((v, i) => assert.ok(Math.abs(v - [0x20, 0x40, 0xc0][i]) < 14, `${x},${y}: ${at(x, y)}`));
  let bright = 0;
  for (let y = 960; y < 1250; y += 2) for (let x = 90; x < 990; x += 2) if (Math.min(...at(x, y)) > 200) bright += 1;
  assert.ok(bright > 200, `captions drawn (${bright} bright pixels)`);
});

test('Re-run QA judges the same master the same way, and caption timings come from the clips', async () => {
  const app = express();
  app.use(express.json());
  app.use(withPrincipal(SERVICE_PRINCIPAL));
  registerMediaQaRoutes(app, { sql: db.sql, dataDir });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/topics/${TOPIC}`;
    const res = await fetch(`${base}/master/requalify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const body = await res.json() as { report: MasterRenderResult['report'] };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.report.qaChecks.filter((c) => !c.passed), []);
    const timings = await (await fetch(`${base}/caption-timings`)).json() as { available: boolean; words: { start: number }[] };
    assert.equal(timings.available, true);
    assert.ok(timings.words[0].start <= 0.33, String(timings.words[0].start));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('editing a scene puts only its clip out of date, and undoing the edit costs nothing', async () => {
  const { run } = await currentRun();
  const [, second] = run.stage3!.scenes;
  const bought = requests.length;
  await editScene(second.sceneNumber, 'Mia drops the phone.');
  const changed = await provenance();
  assert.deepEqual(changed.visuals!.clips.filter((c) => c.state === 'stale').map((c) => c.sceneNumber), [second.sceneNumber]);
  assert.equal(changed.masterCurrent, false);
  await assert.rejects(service.submit({ kind: 'render', topicId: TOPIC }, principal), /out of date because/);

  assert.equal((await clip(second.sceneNumber)).state, 'succeeded');
  assert.equal(requests.length, bought + 1);
  assert.equal((await provenance()).visuals!.blockedReason, null);

  await editScene(second.sceneNumber, second.visualAction);
  assert.equal((await clip(second.sceneNumber)).state, 'succeeded');
  assert.equal(requests.length, bought + 1, 'the earlier clip is used again instead of being bought again');
  const back = await provenance();
  assert.equal(back.visuals!.blockedReason, null);
  assert.equal(back.masterCurrent, true);

  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'studio' } }));
  const drawn = await provenance();
  assert.equal(drawn.visuals!.mode, 'studio');
  assert.equal(drawn.masterCurrent, false);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'clips' } }));
  assert.equal((await provenance()).masterCurrent, true);
});

test('choosing another video style leaves the storyboard approved and puts the clips out of date; going back is free', async () => {
  const bought = requests.length;
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, videoStyle: { id: 'x', name: 'Ink', prompt: 'ink wash' } } }));
  const inked = await provenance();
  assert.ok(inked.visuals!.clips.every((c) => c.state === 'stale'));
  assert.equal(inked.chain.find((n) => n.stage === 'storyboard')!.state, 'approved');
  await edit((r) => { const { videoStyle: _drop, ...stage4 } = r.stage4!; return { ...r, stage4 }; });
  assert.equal((await provenance()).visuals!.blockedReason, null);
  assert.equal(requests.length, bought);
});

test('a silent preview made later never replaces a paid clip', async () => {
  const { run } = await currentRun();
  const scene = run.stage3!.scenes[0].sceneNumber;
  const before = (await provenance()).visuals!;
  const preview = await reserveVersion(db.sql, { topicCode: CODE, kind: 'clip', sceneNumber: scene, fingerprint: 'f'.repeat(64), revisions: {}, jobId: null, provider: 'runway', model: null, createdBy: null, createdByLabel: 'Test' });
  await completeVersion(db.sql, preview.id, { details: {} });
  await activateVersion(db.sql, preview.id);
  assert.deepEqual((await provenance()).visuals, before);
});

test('a clip that may have been charged is never submitted twice on its own', async () => {
  const { run } = await currentRun();
  const scene = run.stage3!.scenes[2].sceneNumber;
  const outcomes: { reply: () => Promise<{ data?: string } | undefined>; calls: number; spent: boolean; message: RegExp }[] = [
    { reply: () => Promise.reject(new TypeError('fetch failed')), calls: 1, spent: true, message: /may have charged/ },
    { reply: () => Promise.reject(Object.assign(new Error('server error'), { status: 500 })), calls: 1, spent: true, message: /may have charged/ },
    { reply: async () => undefined, calls: 1, spent: true, message: /without returning a video/ },
    { reply: async () => ({ data: Buffer.from('not a video at all').toString('base64') }), calls: 1, spent: true, message: /did not return an MP4/ },
    { reply: () => Promise.reject(Object.assign(new Error('bad key'), { status: 403 })), calls: 1, spent: false, message: /Check the Google Gemini key/ },
    { reply: () => Promise.reject(Object.assign(new Error('bad request'), { status: 400 })), calls: 1, spent: true, message: /refused this request and may have charged/ },
    // Refused before any work: safe to try again automatically.
    { reply: () => Promise.reject(Object.assign(new Error('slow down'), { status: 429 })), calls: 3, spent: false, message: /Rate limited/ },
  ];
  try {
    for (const [i, outcome] of outcomes.entries()) {
      await editScene(scene, `Attempt ${i}`);
      respond = outcome.reply;
      const before = requests.length;
      const job = await clip(scene);
      assert.equal(job.state, 'failed');
      assert.match(job.error!.message, outcome.message);
      assert.equal(requests.length - before, outcome.calls, `outcome ${i}`);
      assert.equal((await getJobById(db.sql, job.id))!.spentAt !== null, outcome.spent, `outcome ${i} spent`);
    }
  } finally {
    respond = fakeClip;
  }
  // The scene keeps its last good clip; it is only marked out of date.
  assert.equal((await activeVersion(db.sql, CODE, 'clip', scene))!.status, 'active');
});

test('requests that should not be paid for are refused first', async () => {
  const { run } = await currentRun();
  const scene = run.stage3!.scenes[2].sceneNumber;
  const before = requests.length;
  await assert.rejects(service.submit({ kind: 'scene_clip', topicId: TOPIC, sceneNumber: scene, prompt: 'anything' }, principal), /Edit the scene instead/);
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, verificationStatus: 'draft' } }));
  await assert.rejects(service.submit({ kind: 'scene_clip', topicId: TOPIC, sceneNumber: scene }, principal), /Approve the storyboard before generating video/);
  assert.equal(requests.length, before);
});

test('an opening line that starts late under loud wind is still moved to the start, with the wind carried to the end', async () => {
  const file = path.join(dataDir, 'windy.mp4');
  await writeFile(file, Buffer.from((await fakeClip(3, 'color=brown:amplitude=0.2', 600)).data, 'base64'));
  const scene = { sceneNumber: 1, startSec: 0, endSec: 3, voiceover: 'This is the narrator speaking now' } as StoryboardScene;
  const { voice, voiced, placed } = await placeClipNarration({ scenes: [scene], clips: [{ sceneNumber: 1, path: file }], frameCount: 90 });
  assert.ok(placed[0].fit.startSec > 0.4 && placed[0].fit.startSec <= 0.8, String(placed[0].fit.startSec));
  assert.ok(voiced[0].startSec <= 0.33, String(voiced[0].startSec));
  const tail = voice.slice(-24_000);
  assert.ok(Math.sqrt(tail.reduce((sum, v) => sum + v * v, 0) / tail.length) > 0.005, 'the held frame is not silent');
});
