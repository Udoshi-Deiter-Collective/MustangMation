/**
 * The paid side of "Generate video": real service, runtime and picture job against a fake Runway. The voiceover and the
 * master are stand-ins, so that what is checked is what gets bought, how often, and at what price.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { JOB_STEPS, type JobView } from '../../src/types/jobs';
import type { ProductionRun } from '../../src/types/pipeline';
import { diffItem } from '../../src/utils/itemFields';
import { NO_VIDEO_PROVIDERS } from '../../src/utils/wholeVideo';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { workspaceId } from '../db/workspaceScope';
import { adoptLegacyArtifacts } from '../provenance/adoption';
import { RUNWAY_API } from '../sceneClips';
import { createSeedWorkspace } from '../storage';
import { saveVoiceoverTake } from '../testSupport/voiceoverTake';
import { jobConfig, type JobConfig } from './config';
import { createTtsHandler } from './handlers/tts';
import { createVideoHandler } from './handlers/video';
import { enqueueJob, getJobById, listJobs } from './repository';
import { createJobRuntime, setCurrentJobRuntime, type JobRuntime } from './runtime';
import { createJobService, type JobService } from './service';
import type { JobHandler } from './types';

const TOPIC = 13;
const CODE = '013';
const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;
const TAKE = { starts: [0, 4, 12, 21, 26.5], totalSec: 29 };

let db: TestDatabase;
let dataDir: string;
let mp4: Buffer;
let runtime: JobRuntime;
let service: JobService;
const config: JobConfig = {
  ...jobConfig({}), pollIntervalMs: 50, clipPollIntervalMs: 1, videoPollTimeoutMs: 600_000,
  retry: { maxAttempts: 1, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 },
};

const runway = { bought: 0, renders: 0, task: 'SUCCEEDED', fileStatus: 200, failed: new Set<string>() };

const fetchImpl = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url === `${RUNWAY_API}/text_to_video`) {
    runway.bought += 1;
    return Response.json({ id: `00000000-0000-4000-8000-${String(runway.bought).padStart(12, '0')}` });
  }
  if (url.startsWith(`${RUNWAY_API}/tasks/`)) {
    // A task that failed stays failed, as at the real provider.
    const id = url.split('/').at(-1)!;
    if (runway.task === 'FAILED') runway.failed.add(id);
    const status = runway.failed.has(id) ? 'FAILED' : runway.task;
    return Response.json(status === 'SUCCEEDED' ? { status, output: ['https://cdn.cloudfront.net/film.mp4'] } : { status });
  }
  return runway.fileStatus === 200 ? new Response(new Uint8Array(mp4)) : new Response('x', { status: runway.fileStatus });
}) as typeof fetch;

/** Stands in for a free local step: the voiceover or the master. */
const standIn = (kind: 'tts' | 'render', work: () => Promise<void>): JobHandler => ({
  kind,
  prepare: async ({ topicId }) => ({
    topicId, topicCode: CODE, sceneNumber: null, fingerprintInputs: { kind, at: Math.random() }, serialKey: `${kind}:${CODE}`,
    paid: false, provider: 'studio', params: {}, steps: [...JOB_STEPS[kind]],
  }),
  reuseSucceeded: async () => false,
  run: async () => {
    await work();
    return { result: { kind: 'render' } as never, artifactVersionId: null };
  },
});

const storedRun = async () => (await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun;

async function edit(change: (run: ProductionRun) => ProductionRun): Promise<void> {
  const item = (await readItem(db.sql, 'run', TOPIC))!;
  const run = item.value as ProductionRun;
  const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: TOPIC, baseVersion: item.version, changes: diffItem('run', TOPIC, run, change(run)) }], { atomic: true });
  assert.equal(result.results[0].status, 'applied');
}
/** A storyboard no earlier test has bought a film for. */
const newStoryboard = (visualAction: string) => edit((run) => ({
  ...run, stage3: { ...run.stage3!, scenes: run.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, visualAction } : s)) },
}));

async function settle(view: JobView): Promise<JobView> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const job = await service.get(view.id, principal);
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.state)) return job;
    assert.ok(Date.now() < deadline, `job stuck in ${job.state} (${job.kind})`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const settleAll = async (jobs: JobView[]) => {
  const done: JobView[] = [];
  for (const job of jobs) done.push(await settle(job));
  return done;
};
const states = (jobs: JobView[]) => jobs.map((j) => `${j.kind}:${j.state}`);
const illustrated = { topicId: TOPIC, picture: 'illustrated', model: 'muse_video_2' } as const;
const generate = async (over: Record<string, unknown> = {}) => {
  const plan = await service.planVideo({ ...illustrated, ...over });
  const jobs = (await service.generateVideo({ ...illustrated, maxUsd: plan.maxUsd, ...over }, principal)).jobs;
  assert.ok(jobs[0]?.chainId);
  assert.ok(jobs.every(job => job.chainId === jobs[0]!.chainId));
  return jobs;
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generate-'));
  const file = path.join(dataDir, 'film.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=72x128:r=10:d=30', '-pix_fmt', 'yuv420p', file]);
  mp4 = fs.readFileSync(file);
  db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
  await adoptLegacyArtifacts(db.sql, { dataDir });
  await edit((run) => ({ ...run, stage4: { ...run.stage4!, pictureKind: 'illustrated', visualSource: 'clips' } }));
  const video = createVideoHandler({
    sql: db.sql, dataDir, config, fetchImpl, routing: () => 'one-pass', ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }),
    headers: () => ({}), sleep: () => new Promise((r) => setTimeout(r, 1)),
  });
  const handlers = {
    video,
    tts: standIn('tts', async () => { await saveVoiceoverTake(db.sql, CODE, (await storedRun()).stage3!.scenes, TAKE); }),
    render: standIn('render', async () => { runway.renders += 1; }),
  };
  runtime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  service = createJobService({
    sql: db.sql, handlers, config, dataDir,
    plan: { routing: () => ({ voiceover: 'studio', sceneClips: 'one-pass' }), ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }) },
  });
  setCurrentJobRuntime(runtime);
  runtime.start();
});

after(async () => {
  await runtime?.stop(500);
  setCurrentJobRuntime(null);
  await db?.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('a lower limit than the price buys and queues nothing', async () => {
  const plan = await service.planVideo(illustrated);
  assert.ok(plan.maxUsd! > 0);
  await assert.rejects(service.generateVideo({ ...illustrated, maxUsd: plan.maxUsd! - 0.5 }, principal), /price changed/);
  await assert.rejects(service.generateVideo({ ...illustrated, maxUsd: null }, principal), /price changed/);
  assert.equal(runway.bought, 0);
  assert.equal((await listJobs(db.sql, { workspaceId: workspaceId(), scope: 'recent', topicId: TOPIC })).jobs.length, 0);
});

test('one confirmation makes voiceover, picture and master, and buys the picture once', async () => {
  const jobs = await settleAll(await generate());
  assert.deepEqual(states(jobs), ['tts:succeeded', 'video:succeeded', 'render:succeeded'], JSON.stringify(jobs.map((j) => j.error)));
  assert.deepEqual([runway.bought, runway.renders], [1, 1]);

  const plan = await service.planVideo(illustrated);
  assert.deepEqual([plan.voiceover.action, plan.film.action, plan.maxUsd], ['reuse', 'reuse', 0]);
  assert.deepEqual(states(await settleAll(await generate())), ['render:succeeded']);
  assert.equal(runway.bought, 1);
});

test('a second click while one is running is refused', async () => {
  await newStoryboard('Running');
  runway.task = 'RUNNING';
  const jobs = await generate();
  await assert.rejects(generate(), /already being generated/);
  runway.task = 'SUCCEEDED';
  await settleAll(jobs);
});

test('a waiting picture job refuses a price above what was confirmed, without buying', async () => {
  await newStoryboard('Too dear');
  const bought = runway.bought;
  const made = await enqueueJob(db.sql, {
    workspaceId: workspaceId(), kind: 'video', topicId: TOPIC, topicCode: CODE, sceneNumber: null, fingerprint: 'd'.repeat(64),
    serialKey: `video:${CODE}`, forced: false, paid: true, provider: 'runway', params: { model: 'muse_video_2', deferred: { maxUsd: 0.5, fresh: false } },
    steps: [...JOB_STEPS.video], maxAttempts: 1, dependsOn: null, createdBy: null, createdByLabel: 'Test', createdVia: 'api', correlationId: null,
  }, { reuseSucceeded: () => false });
  runtime.kick('video');
  const job = await settle(await service.get(made.job.id, principal));
  assert.equal(job.state, 'failed');
  assert.match(job.error!.message, /more than the \$0\.50 you confirmed, so nothing was bought/);
  assert.equal(runway.bought, bought);
});

test('a picture whose download failed is collected by Retry, and the master follows', async () => {
  await newStoryboard('Lost download');
  const [bought, renders] = [runway.bought, runway.renders];
  runway.fileStatus = 500;
  const jobs = await settleAll(await generate());
  runway.fileStatus = 200;
  assert.deepEqual(states(jobs), ['video:failed', 'render:cancelled']);
  assert.equal(jobs[1].error!.message, 'Not started: the picture did not finish.');

  const retried = await service.retry(jobs[0].id, principal, {});
  assert.equal((await settle(retried.job)).state, 'succeeded');
  assert.ok(retried.chained, 'the master is queued again');
  assert.equal((await settle(retried.chained!)).state, 'succeeded');
  assert.deepEqual([runway.bought - bought, runway.renders - renders], [1, 1]);
});

test('a task the provider failed is not paid for twice without being asked', async () => {
  await newStoryboard('Provider refused');
  const bought = runway.bought;
  runway.task = 'FAILED';
  const jobs = await settleAll(await generate());
  runway.task = 'SUCCEEDED';
  assert.deepEqual(states(jobs), ['video:failed', 'render:cancelled']);
  assert.equal(runway.bought - bought, 1);

  // Retry may only look at the task already paid for; it never buys by itself.
  const retried = await service.retry(jobs[0].id, principal, {}).then(async (r) => (await settle(r.job)).state, (err: { code?: string }) => err.code);
  assert.notEqual(retried, 'succeeded');
  assert.equal(runway.bought - bought, 1);

  // Confirming a price again is what buys another one.
  const again = await settleAll(await generate());
  assert.deepEqual(states(again), ['video:succeeded', 'render:succeeded'], JSON.stringify(again.map((j) => j.error)));
  assert.equal(runway.bought - bought, 2);
});

test('asking for a new picture buys exactly one more', async () => {
  await newStoryboard('Another take');
  await settleAll(await generate());
  const bought = runway.bought;
  const jobs = await settleAll(await generate({ newPicture: true }));
  assert.deepEqual(states(jobs), ['video:succeeded', 'render:succeeded'], JSON.stringify(jobs.map((j) => j.error)));
  assert.equal(runway.bought, bought + 1);
  assert.equal((await getJobById(db.sql, jobs[0].id))!.params.model, 'muse_video_2');
});

test('text the compositor cannot draw stops every purchase, but a film already paid for is still collected', async () => {
  const compositor: JobConfig = { ...config, renderEngine: 'compositor' };
  const video = createVideoHandler({
    sql: db.sql, dataDir, config: compositor, fetchImpl, routing: () => 'one-pass', ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }),
    headers: () => ({}), sleep: () => new Promise((r) => setTimeout(r, 1)),
  });
  let spoken = 0;
  const tts = createTtsHandler({
    sql: db.sql, dataDir, config: compositor, synthesize: async () => { spoken += 1; throw new Error('must not be called'); },
    captionsRoute: () => 'studio',
    settings: () => ({ provider: 'elevenlabs', voice: 'Kore', style: '', model: null, elevenLabsVoiceId: 'voice123' }),
  });
  const handlers = { video, tts, render: standIn('render', async () => undefined) };
  const mainRuntime = runtime;
  const mainService = service;
  await mainRuntime.stop(500);
  service = createJobService({
    sql: db.sql, handlers, config: compositor, dataDir,
    plan: { routing: () => ({ voiceover: 'elevenlabs', sceneClips: 'one-pass' }), ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }) },
  });
  runtime = createJobRuntime({ sql: db.sql, handlers, config: compositor, dataDir });
  runtime.start();
  const retitle = async (title: string) => {
    const item = (await readItem(db.sql, 'topic', TOPIC))!;
    const topic = item.value as { title: string };
    const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'topic', id: TOPIC, baseVersion: item.version, changes: [{ field: 'title', base: topic.title, next: title }] }], { atomic: true });
    assert.equal(result.results[0].status, 'applied');
    return topic.title;
  };
  const refused = { statusCode: 422, message: /title has text in Japanese/ };
  try {
    await newStoryboard('Undrawable');
    await saveVoiceoverTake(db.sql, CODE, (await storedRun()).stage3!.scenes, TAKE);
    const bought = runway.bought;

    // One film is paid for, its download fails, and only then does the title change.
    runway.fileStatus = 500;
    const paid = await settle((await service.submit({ kind: 'video', topicId: TOPIC, model: 'muse_video_2' }, principal)).job);
    assert.equal(paid.state, 'failed');
    assert.equal(runway.bought, bought + 1);
    runway.fileStatus = 200;
    const title = await retitle('氷はなぜ浮くのか');

    assert.match((await service.planVideo(illustrated)).problem!, refused.message);
    await assert.rejects(service.generateVideo({ ...illustrated, maxUsd: 1000 }, principal), refused.message);
    await assert.rejects(service.submit({ kind: 'video', topicId: TOPIC, model: 'muse_video_2', force: true }, principal), refused);
    await assert.rejects(service.submit({ kind: 'tts', topicId: TOPIC, force: true }, principal), refused);

    const collected = await settle((await service.retry(paid.id, principal, { confirmPaid: false })).job);
    assert.equal(collected.state, 'succeeded', JSON.stringify(collected.error));
    assert.equal(runway.bought, bought + 1, 'collected, not bought again');

    // Jobs queued while the text was fine are checked again when they start, so a retry cannot get past the guard.
    await retitle(title);
    await runtime.stop(500);
    await newStoryboard('Queued before the title changed');
    await saveVoiceoverTake(db.sql, CODE, (await storedRun()).stage3!.scenes, TAKE);
    const film = await service.submit({ kind: 'video', topicId: TOPIC, model: 'muse_video_2' }, principal);
    const voice = await service.submit({ kind: 'tts', topicId: TOPIC, force: true }, principal);
    await retitle('氷はなぜ浮くのか');
    runtime = createJobRuntime({ sql: db.sql, handlers, config: compositor, dataDir });
    runtime.start();
    for (const queued of [film, voice]) {
      const first = await settle(queued.job);
      assert.equal(first.state, 'failed');
      const again = await settle((await service.retry(first.id, principal, { confirmPaid: true })).job);
      assert.deepEqual([first, again].map((job) => refused.message.test(job.error!.message)), [true, true], JSON.stringify(again.error));
    }
    assert.deepEqual([runway.bought, spoken], [bought + 1, 0]);
    await retitle(title);
  } finally {
    runway.fileStatus = 200;
    await runtime.stop(500);
    runtime = mainRuntime;
    service = mainService;
  }
});
