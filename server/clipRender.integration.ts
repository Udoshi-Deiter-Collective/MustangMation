/**
 * Scene clips bought by an earlier version, with real FFmpeg: they stay listed and downloadable, and so does a master
 * made from them, but a new master is never joined from them (D-03, D-04).
 */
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
import { placeClipNarration } from './clipMedia';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { applyWriteBatch, readItem } from './db/workspaceRepository';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createJobRuntime, setCurrentJobRuntime, type JobRuntime } from './jobs/runtime';
import { createJobService, type JobService } from './jobs/service';
import { registerMediaQaRoutes } from './mediaQaRoutes';
import { registerPipelineRoutes } from './pipelineRoutes';
import { adoptLegacyArtifacts } from './provenance/adoption';
import { activateVersion, completeVersion, listVersions, reserveVersion, type ArtifactVersionRecord } from './provenance/artifacts';
import { computeProvenance } from './provenance/chain';
import { clipContentRevision, videoStylePrompt } from './provenance/clips';
import { resolveArtifactFilePath } from './storage';
import { withPrincipal } from './testSupport/authHarness';

const TOPIC = 13;
const CODE = '013';
const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;
/** The flat blue of every fake clip: a master that shows it was joined from them. */
const CLIP_BLUE = [0x20, 0x40, 0xc0];

let dataDir: string;
let prevDataDir: string | undefined;
let db: TestDatabase;
let runtime: JobRuntime;
let service: JobService;
let server: ReturnType<express.Express['listen']>;
let base: string;
const clipVersions: ArtifactVersionRecord[] = [];
let clipMaster: ArtifactVersionRecord;

/** A flat blue 720p clip whose narrator starts 0.4 s in, over quiet background noise, as generated clips do. */
async function fakeClip(file: string, seconds: number, noise = 'color=pink:amplitude=0.02', delayMs = 400): Promise<string> {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x2040C0:s=720x1280:r=24:d=${seconds}`,
    '-f', 'lavfi', '-i', `anoisesrc=${noise}:d=${seconds}:seed=1`,
    '-f', 'lavfi', '-i', "flite=text='This is the narrator speaking now':voice=slt",
    '-filter_complex', `[2:a]aresample=48000,adelay=${delayMs}:all=1[v];[1:a]aresample=48000[n];[n][v]amix=inputs=2:duration=first:normalize=0[a]`,
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(seconds), file]);
  return file;
}

async function currentRun(): Promise<{ run: ProductionRun; version: number }> {
  const item = await readItem(db.sql, 'run', TOPIC);
  return { run: item!.value as ProductionRun, version: item!.version };
}

async function edit(change: (run: ProductionRun) => ProductionRun): Promise<void> {
  const { run, version } = await currentRun();
  const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: TOPIC, baseVersion: version, changes: diffItem('run', TOPIC, run, change(run)) }], { atomic: true });
  assert.equal(result.results[0].status, 'applied');
}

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

const provenance = async () => (await computeProvenance(db.sql, TOPIC, { dataDir }))!;

/** A version and its file, stored as the studio stored them when it still bought clips. */
async function seedVersion(
  kind: 'clip' | 'master', sceneNumber: number | null, inputRevision: string | undefined, seconds: number, details: Record<string, unknown> = {},
): Promise<ArtifactVersionRecord> {
  const version = await reserveVersion(db.sql, {
    topicCode: CODE, kind, sceneNumber, fingerprint: null, revisions: { input: inputRevision }, jobId: null, provider: kind === 'clip' ? 'omni' : null,
    model: null, createdBy: null, createdByLabel: 'Test', ...(kind === 'clip' ? { taskId: `t${sceneNumber}` } : {}),
  });
  await fakeClip(resolveArtifactFilePath(CODE, version.filename, dataDir), seconds);
  await completeVersion(db.sql, version.id, { details });
  await activateVersion(db.sql, version.id);
  return version;
}

async function downloads(url: string, filename: string): Promise<void> {
  const res = await fetch(`${base}${url}`);
  assert.equal(res.status, 200, url);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), await readFile(resolveArtifactFilePath(CODE, filename, dataDir)));
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-clips-'));
  // The download route resolves files from DATA_DIR.
  prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapFixture(db.sql, { dataDir });
  await adoptLegacyArtifacts(db.sql, { dataDir });
  const config = { ...jobConfig({RENDER_ENGINE:'canvas'}), pollIntervalMs: 50, retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 } };
  const handlers = createJobHandlers({ sql: db.sql, dataDir, config });
  runtime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  service = createJobService({ sql: db.sql, handlers, config });
  setCurrentJobRuntime(runtime);
  runtime.start();

  const app = express();
  app.use(express.json());
  app.use(withPrincipal(SERVICE_PRINCIPAL));
  registerMediaQaRoutes(app, { sql: db.sql, dataDir });
  registerPipelineRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const { run } = await currentRun();
  const style = await videoStylePrompt(db.sql, run);
  for (const scene of run.stage3!.scenes) {
    const seconds = Math.max(3, Math.ceil(scene.endSec - scene.startSec));
    clipVersions.push(await seedVersion('clip', scene.sceneNumber, clipContentRevision(run, scene, style), seconds));
  }
  clipMaster = await seedVersion('master', null, undefined, 3, { narration: 'generated-clips' });
});

after(async () => {
  await runtime?.stop(2000);
  setCurrentJobRuntime(null);
  setSqlForTests(null);
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  await db.drop();
  if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
  await rm(dataDir, { force: true, recursive: true });
});

test('clips bought earlier are still listed and every file still downloads', async () => {
  const { visuals } = await provenance();
  assert.deepEqual(visuals!.clips.map((c) => [c.versionId, c.state]), clipVersions.map((v) => [v.id, 'current']));
  for (const [i, clip] of visuals!.clips.entries()) {
    assert.ok(clip.downloadUrl);
    await downloads(clip.downloadUrl, clipVersions[i].filename);
    const status = await (await fetch(`${base}/api/media/scene-clips/${CODE}/${clip.sceneNumber}`)).json() as { status: string; downloadUrl: string };
    assert.equal(status.status, 'ready');
    assert.equal(status.downloadUrl, clip.downloadUrl);
  }
});

test('a new master for a run with a full set of clips uses the drawn graphics, never the joined clips', async () => {
  // Both fields an earlier version could have saved to ask for joined clips.
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, useSceneClips: true, visualSource: 'clips' } }));
  const ready = await provenance();
  assert.equal(ready.visuals!.mode, 'studio');
  assert.equal(ready.visuals!.blockedReason, null);

  const job = await settle((await service.submit({ kind: 'render', topicId: TOPIC }, principal)).job);
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
  const master = (job.result as { kind: 'render'; master: MasterRenderResult }).master;
  assert.deepEqual(master.report.qaChecks.filter((c) => !c.passed), []);
  assert.equal(master.report.passedAllHardChecks, true);
  assert.equal(master.report.durationSec, 30);
  assert.notEqual(master.narration, 'generated-clips');
  assert.equal((await provenance()).masterCurrent, true);

  const file = resolveArtifactFilePath(CODE, master.filename, dataDir);
  if (process.env.KEEP_CLIP_RENDER) await writeFile(process.env.KEEP_CLIP_RENDER, await readFile(file));
  const frame = execFileSync('ffmpeg', ['-v', 'error', '-ss', '2', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024 });
  const at = (x: number, y: number) => [...frame.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
  const clipPixels = [[20, 20], [540, 600], [1060, 1900]].filter(([x, y]) => at(x, y).every((v, i) => Math.abs(v - CLIP_BLUE[i]) < 14));
  assert.ok(clipPixels.length < 3, 'the picture is not a clip');

  const earlier = (await listVersions(db.sql, CODE, { kind: 'master' })).find((v) => v.id === clipMaster.id)!;
  assert.equal(earlier.status, 'superseded');
  await downloads(`/api/media/download/${CODE}/${clipMaster.filename}`, clipMaster.filename);
});

test('Re-run QA judges the new master the same way, and caption timings are available', async () => {
  const url = `${base}/api/topics/${TOPIC}`;
  const res = await fetch(`${url}/master/requalify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const body = await res.json() as { report: MasterRenderResult['report'] };
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.deepEqual(body.report.qaChecks.filter((c) => !c.passed), []);
  const timings = await (await fetch(`${url}/caption-timings`)).json() as { available: boolean };
  assert.equal(timings.available, true);
});

test('an opening line that starts late under loud wind is still moved to the start, with the wind carried to the end', async () => {
  const file = await fakeClip(path.join(dataDir, 'windy.mp4'), 3, 'color=brown:amplitude=0.2', 600);
  const scene = { sceneNumber: 1, startSec: 0, endSec: 3, voiceover: 'This is the narrator speaking now' } as StoryboardScene;
  const { voice, voiced, placed } = await placeClipNarration({ scenes: [scene], clips: [{ sceneNumber: 1, path: file }], frameCount: 90 });
  assert.ok(placed[0].fit.startSec > 0.4 && placed[0].fit.startSec <= 0.8, String(placed[0].fit.startSec));
  assert.ok(voiced[0].startSec <= 0.33, String(voiced[0].startSec));
  const tail = voice.slice(-24_000);
  assert.ok(Math.sqrt(tail.reduce((sum, v) => sum + v * v, 0) / tail.length) > 0.005, 'the held frame is not silent');
});
