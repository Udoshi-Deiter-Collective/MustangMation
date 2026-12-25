import assert from 'node:assert/strict';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, type TestDatabase } from '../db/testDb';
import { activateVersion, activeVersion, completeVersion, listVersions, reserveVersion } from '../provenance/artifacts';
import { jobFingerprint } from '../provenance/revisions';
import { readClipMetadata } from '../sceneClips';
import { createSeedWorkspace } from '../storage';
import { jobConfig, type JobConfig } from './config';
import { RUNWAY_API, SCENE_CLIPS_RETIRED, createSceneClipHandler } from './handlers/sceneClip';
import { enqueueJob, getJobById, requestCancel, type JobRecord } from './repository';
import { createJobRuntime } from './runtime';
import { createJobService } from './service';
import type { JobHandler } from './types';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

const TASK = '123e4567-e89b-12d3-a456-426614174000';
const OUT = 'https://cdn.cloudfront.net/clip.mp4';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);

interface Counts { submit: number; poll: number; del: number; out: number }
interface FakeOpts { script?: Array<'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | number>; output?: string; onPoll?: () => Promise<void> }

function fakeRunway(opts: FakeOpts = {}) {
  const counts: Counts = { submit: 0, poll: 0, del: 0, out: 0 };
  const script = [...(opts.script ?? ['PENDING', 'PENDING', 'SUCCEEDED'])];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === `${RUNWAY_API}/text_to_video` && method === 'POST') {
      counts.submit += 1;
      return Response.json({ id: TASK });
    }
    if (url === `${RUNWAY_API}/tasks/${TASK}` && method === 'DELETE') {
      counts.del += 1;
      return new Response(null, { status: 204 });
    }
    if (url === `${RUNWAY_API}/tasks/${TASK}`) {
      counts.poll += 1;
      await opts.onPoll?.();
      const step = script.length > 1 ? script.shift()! : script[0] ?? 'PENDING';
      if (typeof step === 'number') return new Response('x', { status: step });
      return Response.json(step === 'SUCCEEDED' ? { status: step, output: [opts.output ?? OUT] } : { status: step });
    }
    if (url.startsWith('https://')) {
      counts.out += 1;
      return new Response(MP4);
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { counts, fetchImpl };
}

interface Env { db: TestDatabase; dataDir: string; config: JobConfig; handler: JobHandler }

async function setup(fake: ReturnType<typeof fakeRunway>, over: Partial<JobConfig> = {}): Promise<Env> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  const config: JobConfig = { ...jobConfig({}), pollIntervalMs: 50, clipPollIntervalMs: 1, clipPollTimeoutMs: 600_000,
    retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 }, ...over };
  const handler = createSceneClipHandler({
    sql: db.sql, dataDir, config, fetchImpl: fake.fetchImpl, headers: () => ({ Authorization: 'Bearer test' }),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const t = setTimeout(resolve, Math.min(ms, 5));
      signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    }),
  });
  return { db, dataDir, config, handler };
}

async function cleanup(env: Env): Promise<void> {
  fs.rmSync(env.dataDir, { recursive: true, force: true });
  await env.db.drop();
}

/** A job row as it was queued before scene clips were retired. With a `taskId`, the provider was already paid for it. */
async function enqueueClip(env: Env, opts: { taskId?: string | null; provider?: string } = {}): Promise<JobRecord> {
  const { taskId = TASK, provider = 'runway' } = opts;
  const { job } = await enqueueJob(env.db.sql, {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'scene_clip', topicId: 13, topicCode: '013', sceneNumber: 2,
    fingerprint: jobFingerprint('scene_clip', '013', { scene: 2, provider }), serialKey: 'clip:013:2', forced: false,
    paid: true, provider, params: { prompt: 'p', model: 'gen4.5', duration: 5 }, steps: ['queued', 'submitted', 'processing', 'downloading'],
    maxAttempts: 3, dependsOn: null, createdBy: null, createdByLabel: 'Ana', createdVia: 'api', correlationId: null,
  }, { reuseSucceeded: () => false });
  if (taskId) await env.db.sql`update studio.jobs set provider_task_id = ${taskId}, spent_at = now(), step = 'processing' where id = ${job.id}`;
  return (await getJobById(env.db.sql, job.id))!;
}

async function runJob(env: Env, jobId: string, until: string[] = ['succeeded', 'failed', 'cancelled', 'interrupted']): Promise<JobRecord> {
  const rt = createJobRuntime({ sql: env.db.sql, handlers: { scene_clip: env.handler }, config: env.config });
  try {
    rt.start();
    const end = Date.now() + 10_000;
    for (;;) {
      const j = await getJobById(env.db.sql, jobId);
      if (j && until.includes(j.state)) return j;
      if (Date.now() > end) throw new Error(`timed out in ${j?.state}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  } finally {
    await rt.stop(200);
  }
}

const editor = { userId: null, label: 'a', role: 'editor', via: 'api' } as const;

test('every new scene clip is refused before any provider or database call', async () => {
  const calls: string[] = [];
  const handler = createSceneClipHandler({
    sql: (() => { throw new Error('the database was read'); }) as unknown as TestDatabase['sql'], config: jobConfig({}),
    routing: () => 'runway',
    fetchImpl: (async (input: string | URL | Request) => { calls.push(String(input)); return new Response(null); }) as typeof fetch,
    omniCreate: async () => { calls.push('omni'); throw new Error('unexpected'); },
  });
  for (const input of [{ sceneNumber: 2, prompt: 'p' }, { sceneNumber: 40 }, {}, { sceneNumber: 2, force: true }]) {
    await assert.rejects(handler.prepare({ kind: 'scene_clip', topicId: 13, ...input }, editor),
      { message: SCENE_CLIPS_RETIRED, code: 'VALIDATION', statusCode: 400 });
  }
  assert.deepEqual(calls, []);
});

test('a queued job that bought nothing is ended with the refusal, whichever provider it named', async () => {
  for (const provider of ['runway', 'veo', 'omni']) {
    const fake = fakeRunway();
    const env = await setup(fake);
    try {
      const done = await runJob(env, (await enqueueClip(env, { taskId: null, provider })).id);
      assert.equal(done.state, 'failed', provider);
      assert.equal(done.errorMessage, SCENE_CLIPS_RETIRED);
      assert.equal(done.attempt, 1);
      assert.equal(done.spentAt, null);
      assert.deepEqual(fake.counts, { submit: 0, poll: 0, del: 0, out: 0 });
      assert.equal((await listVersions(env.db.sql, '013', { kind: 'clip' })).length, 0);
    } finally {
      await cleanup(env);
    }
  }
});

test('an interrupted paid job is still collected on recovery: polled and stored, never submitted again', async () => {
  let env!: Env;
  let jobId = '';
  const progressSeen: Array<number | null> = [];
  const fake = fakeRunway({ onPoll: async () => { progressSeen.push((await getJobById(env.db.sql, jobId))?.progressPct ?? null); } });
  env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    jobId = job.id;
    assert.equal(env.handler.recover?.(job), 'resume');
    await env.db.sql`update studio.jobs set resumed_after_restart = true where id = ${job.id}`;
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(fake.counts.submit, 0);
    assert.ok(progressSeen.length >= 3 && progressSeen.every((p) => p === null), 'no percentage while the provider works');
    const name = `VID_013_scene_2_${TASK}.mp4`;
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.filename, name);
    assert.ok(fs.existsSync(path.join(env.dataDir, 'renders', 'topic_013', name)));
    const meta = await readClipMetadata('013', 2, env.dataDir);
    assert.equal(meta?.status, 'ready');
    assert.equal(meta?.downloadUrl, `/api/media/download/013/${name}`);
    assert.equal((done.result as { kind: string }).kind, 'scene_clip');
  } finally {
    await cleanup(env);
  }
});

test('retrying a failed job that holds a task id collects the clip without paying again', async () => {
  const fake = fakeRunway();
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    await env.db.sql`update studio.jobs set state = 'interrupted', finished_at = now() where id = ${job.id}`;
    const service = createJobService({ sql: env.db.sql, handlers: { scene_clip: env.handler }, config: env.config });
    const retried = await service.retry(job.id, editor, {});
    assert.equal((await runJob(env, retried.job.id)).state, 'succeeded');
    assert.equal(fake.counts.submit, 0);
  } finally {
    await cleanup(env);
  }
});

test('provider FAILED fails the job without retry', async () => {
  const fake = fakeRunway({ script: ['RUNNING', 'FAILED'] });
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorMessage, 'Runway could not generate this clip. Adjust the prompt and try again.');
    assert.equal(fake.counts.submit, 0);
  } finally {
    await cleanup(env);
  }
});

test('transient poll failures are tolerated up to five, then the job fails without resubmitting', async () => {
  const ok = fakeRunway({ script: [502, 502, 'SUCCEEDED'] });
  let env = await setup(ok);
  try {
    const done = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(done.state, 'succeeded');
    assert.equal(ok.counts.submit, 0);
  } finally {
    await cleanup(env);
  }
  const bad = fakeRunway({ script: [502] });
  env = await setup(bad);
  try {
    const done = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(done.state, 'failed');
    assert.equal(bad.counts.submit, 0);
    assert.equal(bad.counts.poll, 6);
  } finally {
    await cleanup(env);
  }
});

test('poll timeout fails with the timeout message', async () => {
  const fake = fakeRunway({ script: ['RUNNING'] });
  const env = await setup(fake, { clipPollTimeoutMs: 50 });
  try {
    const done = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorMessage, 'Runway did not finish this clip in time. It may still complete; check again later or start a new take.');
    assert.equal(fake.counts.submit, 0);
  } finally {
    await cleanup(env);
  }
});

test('cancel while processing sends one DELETE and leaves no clip', async () => {
  const fake = fakeRunway({ script: ['RUNNING'] });
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    const rt = createJobRuntime({ sql: env.db.sql, handlers: { scene_clip: env.handler }, config: env.config });
    rt.start();
    try {
      const end = Date.now() + 10_000;
      while (fake.counts.poll === 0) {
        if (Date.now() > end) throw new Error('never polled');
        await new Promise((r) => setTimeout(r, 25));
      }
      await requestCancel(env.db.sql, job.id, LEGACY_WORKSPACE_ID, 'Ana');
      const rtDone = await (async () => {
        for (;;) {
          const j = await getJobById(env.db.sql, job.id);
          if (j && ['cancelled', 'failed', 'succeeded'].includes(j.state)) return j;
          await new Promise((r) => setTimeout(r, 25));
        }
      })();
      assert.equal(rtDone.state, 'cancelled');
    } finally {
      await rt.stop(200);
    }
    assert.equal(fake.counts.del, 1);
    assert.equal(fake.counts.submit, 0);
    assert.equal((await listVersions(env.db.sql, '013', { kind: 'clip' })).length, 0);
  } finally {
    await cleanup(env);
  }
});

test('a resume-only adopted job with its task id is collected and never submits', async () => {
  const fake = fakeRunway();
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    await env.db.sql`update studio.jobs set params = '{"resumeOnly": true}'::jsonb where id = ${job.id}`;
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(fake.counts.submit, 0);
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.filename, `VID_013_scene_2_${TASK}.mp4`);
  } finally {
    await cleanup(env);
  }
});

test('output outside the allowlist fails the job', async () => {
  const fake = fakeRunway({ output: 'https://evil.example.com/clip.mp4' });
  const env = await setup(fake);
  try {
    const done = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorMessage, 'The clip output host is outside the supported Runway delivery domains.');
    assert.equal(fake.counts.out, 0);
  } finally {
    await cleanup(env);
  }
});

test('reusing a superseded clip take makes it the scene clip again (WR-07)', async () => {
  const fake = fakeRunway();
  const env = await setup(fake);
  try {
    const job = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(job.state, 'succeeded');
    const v1 = (await activeVersion(env.db.sql, '013', 'clip', 2))!;
    // A newer take of the same scene replaces it.
    const newer = await reserveVersion(env.db.sql, {
      topicCode: '013', kind: 'clip', sceneNumber: 2, fingerprint: null, revisions: {}, jobId: null, provider: 'runway', model: 'gen4.5',
      createdBy: null, createdByLabel: 'Bea', taskId: '223e4567-e89b-12d3-a456-426614174000',
    });
    await completeVersion(env.db.sql, newer.id, { details: { taskId: '223e4567-e89b-12d3-a456-426614174000' } });
    await activateVersion(env.db.sql, newer.id);
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.id, newer.id);

    assert.equal(await env.handler.reuseSucceeded((await getJobById(env.db.sql, job.id))!), true);
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.id, v1.id);
    const meta = await readClipMetadata('013', 2, env.dataDir);
    assert.equal(meta?.status, 'ready');
    assert.equal(meta?.filename, v1.filename);
    assert.equal(fake.counts.submit, 0, 'reuse makes no provider call');
  } finally {
    await cleanup(env);
  }
});
