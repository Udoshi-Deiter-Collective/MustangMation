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
import { RUNWAY_API, createSceneClipHandler } from './handlers/sceneClip';
import { enqueueJob, getJobById, requestCancel, type JobRecord } from './repository';
import { createJobRuntime } from './runtime';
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

async function setup(fake: ReturnType<typeof fakeRunway>, over: Partial<JobConfig> = {}, routing: 'studio' | 'runway' | 'veo' = 'runway'): Promise<Env> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  const config: JobConfig = { ...jobConfig({}), pollIntervalMs: 50, clipPollIntervalMs: 1, clipPollTimeoutMs: 600_000,
    retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 }, ...over };
  const handler = createSceneClipHandler({
    sql: db.sql, dataDir, config, fetchImpl: fake.fetchImpl, routing: () => routing, headers: () => ({ Authorization: 'Bearer test' }),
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

async function enqueueClip(env: Env, scene = 2, prompt = 'p'): Promise<JobRecord> {
  const prepared = await env.handler.prepare({ kind: 'scene_clip', topicId: 13, sceneNumber: scene, prompt }, { userId: null, label: 'Ana', role: 'editor', via: 'api' });
  const { job } = await enqueueJob(env.db.sql, {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'scene_clip', topicId: prepared.topicId, topicCode: prepared.topicCode, sceneNumber: prepared.sceneNumber,
    fingerprint: jobFingerprint('scene_clip', prepared.topicCode, prepared.fingerprintInputs), serialKey: prepared.serialKey, forced: false,
    paid: prepared.paid, provider: prepared.provider, params: prepared.params, steps: prepared.steps, maxAttempts: 3, dependsOn: null,
    createdBy: null, createdByLabel: 'Ana', createdVia: 'api', correlationId: null,
  }, { reuseSucceeded: () => false });
  return job;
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

test('prepare validates scene, routing and prompt', async () => {
  const env = await setup(fakeRunway());
  try {
    const prepared = await env.handler.prepare({ kind: 'scene_clip', topicId: 13, sceneNumber: 2, prompt: 'p' }, { userId: null, label: 'a', role: 'editor', via: 'api' });
    assert.equal(prepared.paid, true);
    assert.equal(prepared.provider, 'runway');
    assert.equal(prepared.serialKey, 'clip:013:2');
    assert.deepEqual(prepared.steps, ['queued', 'submitted', 'processing', 'downloading']);
    assert.deepEqual(prepared.params, { prompt: 'p', model: 'gen4.5', duration: 5 });
    await assert.rejects(env.handler.prepare({ kind: 'scene_clip', topicId: 13, sceneNumber: 40, prompt: 'p' }, { userId: null, label: 'a', role: 'editor', via: 'api' }), /Choose a valid storyboard scene\./);
    const studio = createSceneClipHandler({ sql: env.db.sql, config: env.config, routing: () => 'studio' });
    await assert.rejects(studio.prepare({ kind: 'scene_clip', topicId: 13, sceneNumber: 2, prompt: 'p' }, { userId: null, label: 'a', role: 'editor', via: 'api' }), /Select a cloud scene clip provider in Admin\./);
  } finally {
    await cleanup(env);
  }
});

test('submits once, persists task before polling, downloads a versioned clip', async () => {
  let env!: Env;
  let spentAtFirstPoll: unknown = 'unset';
  let taskAtFirstPoll: unknown = 'unset';
  let jobId = '';
  const progressSeen: Array<number | null> = [];
  let first = true;
  const fake = fakeRunway({ onPoll: async () => {
    progressSeen.push((await getJobById(env.db.sql, jobId))?.progressPct ?? null);
    if (!first) return;
    first = false;
    const j = await getJobById(env.db.sql, jobId);
    spentAtFirstPoll = j?.spentAt; taskAtFirstPoll = j?.providerTaskId;
  } });
  env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    jobId = job.id;
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(fake.counts.submit, 1);
    assert.equal(taskAtFirstPoll, TASK);
    assert.ok(spentAtFirstPoll instanceof Date);
    assert.ok(progressSeen.length >= 3 && progressSeen.every((p) => p === null), 'no percentage while the provider works');
    const name = `VID_013_scene_2_${TASK}.mp4`;
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.filename, name);
    assert.ok(fs.existsSync(path.join(env.dataDir, 'renders', 'topic_013', name)));
    const meta = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'renders', 'topic_013', '.clips', 'scene-2.json'), 'utf8'));
    assert.equal(meta.status, 'ready');
    assert.equal(meta.downloadUrl, `/api/media/download/013/${name}`);
    assert.equal((done.result as { kind: string }).kind, 'scene_clip');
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
    assert.equal(fake.counts.submit, 1);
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
    assert.equal(ok.counts.submit, 1);
  } finally {
    await cleanup(env);
  }
  const bad = fakeRunway({ script: [502] });
  env = await setup(bad);
  try {
    const done = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(done.state, 'failed');
    assert.equal(bad.counts.submit, 1);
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
    assert.equal(fake.counts.submit, 1);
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
      while (!(await getJobById(env.db.sql, job.id))?.providerTaskId) {
        if (Date.now() > end) throw new Error('never submitted');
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
    assert.equal(fake.counts.submit, 1);
    assert.equal((await listVersions(env.db.sql, '013', { kind: 'clip' })).length, 0);
  } finally {
    await cleanup(env);
  }
});

test('a resume-only adopted job never submits', async () => {
  const fake = fakeRunway();
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    await env.db.sql`update studio.jobs set params = '{"resumeOnly": true}'::jsonb, provider_task_id = ${TASK}, spent_at = now(), step = 'processing' where id = ${job.id}`;
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(fake.counts.submit, 0);
    assert.equal((await activeVersion(env.db.sql, '013', 'clip', 2))?.filename, `VID_013_scene_2_${TASK}.mp4`);
  } finally {
    await cleanup(env);
  }
});

test('a job recovered after restart with a task id does not resubmit', async () => {
  const fake = fakeRunway();
  const env = await setup(fake);
  try {
    const job = await enqueueClip(env);
    await env.db.sql`update studio.jobs set provider_task_id = ${TASK}, spent_at = now(), step = 'processing', resumed_after_restart = true where id = ${job.id}`;
    const done = await runJob(env, job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(fake.counts.submit, 0);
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
    assert.equal(fake.counts.submit, 1, 'reuse makes no provider call');
  } finally {
    await cleanup(env);
  }
});

test('a submit that fails after it may have reached Runway is never resubmitted automatically (WR-08)', async () => {
  const counts = { submit: 0 };
  const dropAfterSend = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === `${RUNWAY_API}/text_to_video` && init?.method === 'POST') {
      counts.submit += 1;
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  }) as typeof fetch;
  const env = await setup({ counts: { submit: 0, poll: 0, del: 0, out: 0 }, fetchImpl: dropAfterSend });
  try {
    const job = await runJob(env, (await enqueueClip(env)).id);
    assert.equal(job.state, 'failed');
    assert.equal(counts.submit, 1, 'a possibly accepted paid submit is not retried');
    assert.ok(job.spentAt, 'it counts as spent, so a retry needs confirmation');
    assert.equal(job.errorRetryable, false);
  } finally {
    await cleanup(env);
  }

  // A connect-phase failure cannot have been accepted: it is retried within the bounds.
  const refused = { submit: 0 };
  const refusedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === `${RUNWAY_API}/text_to_video` && init?.method === 'POST') {
      refused.submit += 1;
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  }) as typeof fetch;
  const env2 = await setup({ counts: { submit: 0, poll: 0, del: 0, out: 0 }, fetchImpl: refusedFetch });
  try {
    const job = await runJob(env2, (await enqueueClip(env2)).id);
    assert.equal(job.state, 'failed');
    assert.equal(refused.submit, 3);
    assert.equal(job.spentAt, null);
  } finally {
    await cleanup(env2);
  }
});
