/** The whole-video path with real FFmpeg and a faked Runway: one film becomes the picture of a checked, tracked master. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { JobView } from '../src/types/jobs';
import { NO_VIDEO_PROVIDERS } from '../src/utils/wholeVideo';
import type { MasterRenderResult } from '../src/types/media';
import type { ProductionRun } from '../src/types/pipeline';
import { diffItem } from '../src/utils/itemFields';
import { SERVICE_PRINCIPAL } from './auth/context';
import { filmPictureTrack, fitFilm } from './clipMedia';
import { synthesizeLocalSpeech } from './headlessAudio';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { applyWriteBatch, readItem } from './db/workspaceRepository';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createVideoHandler } from './jobs/handlers/video';
import { createJobRuntime, setCurrentJobRuntime, type JobRuntime } from './jobs/runtime';
import { createJobService, type JobService } from './jobs/service';
import { registerMediaQaRoutes } from './mediaQaRoutes';
import { adoptLegacyArtifacts } from './provenance/adoption';
import { computeProvenance } from './provenance/chain';
import { activeVersion } from './provenance/artifacts';
import { assertMasterPublishable } from './provenance/publishGate';
import { selectVideoTake } from './provenance/wholeVideo';
import { resolveArtifactFilePath } from './storage';
import { withPrincipal } from './testSupport/authHarness';
import { saveVoiceoverTake } from './testSupport/voiceoverTake';

const TOPIC = 13;
const CODE = '013';
const FILM_SEC = 29;
const BLUE = [0x20, 0x40, 0xc0];
const GREEN = [0x20, 0xa0, 0x40];
const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;

let dataDir: string;
let db: TestDatabase;
let runtime: JobRuntime;
let service: JobService;
let submits = 0;

/** Blue for the first half and green for the second, with a loud tone the master must not contain. */
async function film(seconds: number, name = 'film'): Promise<string> {
  const file = path.join(dataDir, `${name}-${seconds}.mp4`);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x2040C0:s=720x1280:r=24:d=${seconds / 2}`, '-f', 'lavfi', '-i', `color=c=0x20A040:s=720x1280:r=24:d=${seconds / 2}`,
    '-f', 'lavfi', '-i', `sine=frequency=3000:duration=${seconds}`, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  return file;
}

const provenance = async () => (await computeProvenance(db.sql, TOPIC, { dataDir }))!;

async function edit(change: (run: ProductionRun) => ProductionRun): Promise<void> {
  const item = (await readItem(db.sql, 'run', TOPIC))!;
  const run = item.value as ProductionRun;
  const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: TOPIC, baseVersion: item.version, changes: diffItem('run', TOPIC, run, change(run)) }], { atomic: true });
  assert.equal(result.results[0].status, 'applied');
}

async function job(input: Parameters<JobService['submit']>[0]): Promise<JobView> {
  const { job: view } = await service.submit(input, principal);
  const deadline = Date.now() + 120_000;
  for (;;) {
    const now = await service.get(view.id, principal);
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(now.state)) return now;
    assert.ok(Date.now() < deadline, `job stuck in ${now.state}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function pixels(file: string, sec: number): (x: number, y: number) => number[] {
  const frame = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(sec), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024 });
  return (x, y) => [...frame.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
}
const near = (actual: number[], expected: number[], label: string) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 16, `${label}: ${actual}`));

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-whole-'));
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapFixture(db.sql, { dataDir });
  await adoptLegacyArtifacts(db.sql, { dataDir });
  const bytes = await readFile(await film(FILM_SEC));
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/text_to_video')) { submits += 1; return Response.json({ id: `00000000-0000-4000-8000-${String(submits).padStart(12, '0')}` }); }
    if (url.includes('/tasks/')) return Response.json({ status: 'SUCCEEDED', output: ['https://cdn.cloudfront.net/film.mp4'] });
    return new Response(new Uint8Array(bytes));
  }) as typeof fetch;
  const config = { ...jobConfig({RENDER_ENGINE:'canvas'}), pollIntervalMs: 50, clipPollIntervalMs: 1 };
  const common = { sql: db.sql, dataDir, config };
  const handlers = { ...createJobHandlers(common), video: createVideoHandler({ ...common, fetchImpl, routing: () => 'one-pass', ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }), headers: () => ({}) }) };
  runtime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  service = createJobService({ sql: db.sql, handlers, config });
  setCurrentJobRuntime(runtime);
  runtime.start();
});

after(async () => {
  await runtime?.stop(2000);
  setCurrentJobRuntime(null);
  setSqlForTests(null);
  await db?.drop();
  await rm(dataDir, { force: true, recursive: true });
});

test('one generated film becomes the finished video, with the normal voiceover and captions', async () => {
  const made = await job({ kind: 'video', topicId: TOPIC });
  assert.equal(made.state, 'succeeded', JSON.stringify(made.error));
  assert.equal(submits, 1);
  const visuals = (await provenance()).visuals!;
  assert.equal(visuals.mode, 'video');

  const rendered = await job({ kind: 'render', topicId: TOPIC });
  assert.equal(rendered.state, 'succeeded', JSON.stringify(rendered.error));
  const { master } = rendered.result as { kind: 'render'; master: MasterRenderResult };
  assert.deepEqual(master.report.qaChecks.filter((c) => !c.passed), []);
  assert.equal(master.report.passedAllHardChecks, true);
  assert.equal(master.report.durationSec, 30);
  assert.equal(master.report.qaChecks.find((c) => c.id === 'bin-proof')!.status, 'not_assessed');
  assert.equal(master.clipNotes, undefined);
  assert.equal((await provenance()).masterCurrent, true);

  const file = resolveArtifactFilePath(CODE, master.filename, dataDir);
  if (process.env.KEEP_WHOLE_RENDER) await writeFile(process.env.KEEP_WHOLE_RENDER, await readFile(file));
  // The 29 s film is slowed to fill 30 s, so its halfway cut lands at 15 s.
  const early = pixels(file, 2);
  for (const [x, y] of [[20, 20], [540, 600], [1060, 1900]]) near(early(x, y), BLUE, `2 s ${x},${y}`);
  near(pixels(file, 14.8)(540, 600), BLUE, '14.8 s');
  near(pixels(file, 15.3)(540, 600), GREEN, '15.3 s');
  near(pixels(file, 29.8)(20, 20), GREEN, '29.8 s');
  let bright = 0;
  for (let y = 960; y < 1250; y += 2) for (let x = 90; x < 990; x += 2) if (Math.min(...early(x, y)) > 200) bright += 1;
  assert.ok(bright > 200, `captions drawn (${bright} bright pixels)`);

  // The film's own 3 kHz tone is gone: that narrow band is far below the narration.
  const level = (filter: string): number => {
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-af', filter, '-ac', '1', '-f', 'f32le', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 });
    const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
  };
  const band = level('bandpass=f=3000:width_type=h:w=20');
  assert.ok(band < level('anull') / 20, `3 kHz level ${band}`);
});

test('Re-run QA treats the master as footage', async () => {
  const app = express();
  app.use(express.json());
  app.use(withPrincipal(SERVICE_PRINCIPAL));
  registerMediaQaRoutes(app, { sql: db.sql, dataDir });
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/topics/${TOPIC}/master/requalify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const body = await res.json() as { report: MasterRenderResult['report'] };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.report.qaChecks.filter((c) => !c.passed), []);
    assert.equal(body.report.qaChecks.find((c) => c.id === 'bin-proof')!.status, 'not_assessed');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('another take, an edited scene and drawn graphics each put the master out of date', async () => {
  const first = (await provenance()).visuals!.videoTakes[0].versionId;
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, voiceoverSkipped: true } }));
  assert.equal((await job({ kind: 'video', topicId: TOPIC, force: true })).state, 'succeeded');
  const replaced = await provenance();
  assert.equal(replaced.masterCurrent, false);
  await selectVideoTake(db.sql, TOPIC, first, dataDir);
  assert.equal((await provenance()).masterCurrent, true, 'the take it was made from is selected again');

  const original = ((await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun).stage3!.scenes[0].visualAction;
  const action = (visualAction: string) => edit((r) => ({ ...r, stage3: { ...r.stage3!, scenes: r.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, visualAction } : s)) } }));
  await action('Something else happens.');
  await assert.rejects(service.submit({ kind: 'render', topicId: TOPIC }, principal), /changed after the video was made/);
  await action(original);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'studio' } }));
  assert.equal((await provenance()).masterCurrent, false);
});

test('a film that is far off the storyboard length is held or cut, and says so', async () => {
  assert.deepEqual(fitFilm(30, 30), { stretch: 1, note: null });
  assert.equal(fitFilm(60, 65).note, null);
  assert.match(fitFilm(20, 30).note!, /7\.0 s too short.*last frame is held/);
  assert.match(fitFilm(40, 30).note!, /4\.8 s too long.*ending was cut/);
  const track = await filmPictureTrack(await film(2, 'short'), 90, dataDir);
  const frames = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', track.path]).toString().trim();
  assert.equal(frames, '1080,1920,90');
  assert.match(track.note!, /too short/);
});

test('a film timed to the voiceover stays usable for a close take, and a distant one must be accepted', async () => {
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'clips', voiceoverSkipped: false } }));
  const { scenes } = ((await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun).stage3!;
  const starts = [0, 4, 12, 21, 26.5];
  const take = await saveVoiceoverTake(db.sql, CODE, scenes, { starts, totalSec: 29 });
  const before = submits;
  const made = await job({ kind: 'video', topicId: TOPIC });
  assert.equal(made.state, 'succeeded', JSON.stringify(made.error));
  assert.equal(submits, before + 1);
  const film = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.equal(film.details.voiceoverVersionId, take);
  assert.ok(Math.abs((film.details.filmSec as number) - FILM_SEC) < 0.2, 'the measured length, not the requested one');
  const blocked = async () => (await provenance()).visuals!.blockedReason;
  assert.equal(await blocked(), null);

  await saveVoiceoverTake(db.sql, CODE, scenes, { starts: [0, 4.8, 12, 21, 26.5], totalSec: 29 });
  assert.equal(await blocked(), null);
  const distant = await saveVoiceoverTake(db.sql, CODE, scenes, { starts: [0, 6.5, 12, 21, 26.5], totalSec: 29 });
  assert.notEqual(await blocked(), null);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, videoSyncAccepted: { videoVersionId: film.id, voiceoverVersionId: distant } } }));
  assert.equal(await blocked(), null);
  assert.equal(submits, before + 1, 'nothing more was bought');
});

test('the default renderer puts captions over a generated film, timed to the voiceover, and the master is publishable', { timeout: 300_000 }, async () => {
  await runtime.stop(2000);
  const config = { ...jobConfig({}), pollIntervalMs: 50 };
  assert.equal(config.renderEngine, 'compositor');
  const mainRuntime = runtime;
  const mainService = service;
  const handlers = createJobHandlers({ sql: db.sql, dataDir, config });
  runtime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  service = createJobService({ sql: db.sql, handlers, config });
  setCurrentJobRuntime(runtime);
  try {
    const { scenes } = ((await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun).stage3!;
    const film = (await activeVersion(db.sql, CODE, 'video'))!.id;
    const take = await saveVoiceoverTake(db.sql, CODE, scenes, { starts: scenes.map((s) => s.startSec), totalSec: 30 });
    const voice = (await activeVersion(db.sql, CODE, 'voiceover'))!;
    await writeFile(resolveArtifactFilePath(CODE, voice.filename, dataDir), await synthesizeLocalSpeech(scenes.map((s) => s.voiceover).join(' ')));
    await edit((r) => ({ ...r, stage4: { ...r.stage4!, videoSyncAccepted: { videoVersionId: film, voiceoverVersionId: take } } }));
    runtime.start();

    const rendered = await job({ kind: 'render', topicId: TOPIC, force: true });
    assert.equal(rendered.state, 'succeeded', JSON.stringify(rendered.error));
    const { master } = rendered.result as { kind: 'render'; master: MasterRenderResult };
    assert.equal(master.report.qaChecks.length, 11);
    assert.deepEqual(master.report.qaChecks.filter((c) => !c.passed), []);
    const { details } = (await activeVersion(db.sql, CODE, 'master'))!;
    assert.deepEqual([details.engine, details.clock], ['compositor', 'narration-1']);
    assert.equal((await provenance()).masterCurrent, true);
    await assertMasterPublishable(db.sql, { topicCode: CODE, topicId: TOPIC, filename: master.filename, dataDir });
    const file = resolveArtifactFilePath(CODE, master.filename, dataDir);
    near(pixels(file, 2)(540, 1700), BLUE, '2 s');
    near(pixels(file, 28)(540, 1700), GREEN, '28 s');
  } finally {
    await runtime.stop(2000);
    runtime = mainRuntime;
    service = mainService;
    setCurrentJobRuntime(runtime);
  }
});
