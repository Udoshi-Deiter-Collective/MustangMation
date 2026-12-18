import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import test, { after } from 'node:test';
import type { JobKind } from '../../src/types/jobs';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import type { Sql } from '../db/pool';
import { JOB_CLAIM_LOCK } from '../db/locks';
import { markIdempotencySpent } from '../idempotencySpend';
import { providerError } from '../providerClient';
import { jobConfig, type JobConfig } from './config';
import { createJobRuntime } from './runtime';
import { enqueueJob, getJobById, requestCancel, type JobRecord, type NewJob } from './repository';
import type { JobContext, JobHandler, JobHandlerResult } from './types';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

const config: JobConfig = {
  ...jobConfig({}),
  pollIntervalMs: 50,
  heartbeatSeconds: 1,
  leaseSeconds: 3,
  retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 },
};

const fp = (seed: string): string => createHash('sha256').update(seed).digest('hex');

function newJob(seed: string, over: Partial<NewJob> = {}): NewJob {
  return {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'render', topicId: 1, topicCode: '013', sceneNumber: null, fingerprint: fp(seed), serialKey: `render:${seed}`, forced: false,
    paid: false, provider: null, params: {}, steps: ['queued', 'narration'], maxAttempts: 3, dependsOn: null, createdBy: null,
    createdByLabel: 'Ana', createdVia: 'api', correlationId: null, ...over,
  };
}

const ok: JobHandlerResult = { result: { done: true }, artifactVersionId: null };

function handler(kind: JobKind, run: (ctx: JobContext) => Promise<JobHandlerResult>, extra: Partial<JobHandler> = {}): JobHandler {
  return {
    kind,
    prepare: () => Promise.reject(new Error('unused')),
    reuseSucceeded: () => Promise.resolve(false),
    run,
    ...extra,
  };
}

const never = { reuseSucceeded: () => false };
const enqueue = (sql: Sql, seed: string, over: Partial<NewJob> = {}): Promise<JobRecord> => enqueueJob(sql, newJob(seed, over), never).then((r) => r.job);

async function waitFor<T>(fn: () => Promise<T | null | false>, timeoutMs = 8000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const waitState = (sql: Sql, id: string, states: string[]): Promise<JobRecord> =>
  waitFor(async () => {
    const j = await getJobById(sql, id);
    return j && states.includes(j.state) ? j : null;
  });

function abortable(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

test('runs a queued job to success and kick starts it promptly', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({ sql: db.sql, handlers: { render: handler('render', async (ctx) => { await ctx.setStep('narration'); return ok; }) }, config: { ...config, pollIntervalMs: 5000 } });
  try {
    rt.start();
    await new Promise((r) => setTimeout(r, 100));
    const job = await enqueue(db.sql, 'a');
    rt.kick('render');
    const done = await waitState(db.sql, job.id, ['succeeded']);
    assert.deepEqual(done.result, { done: true });
    assert.equal(done.progressPct, 100);
    assert.ok(done.startedAt && done.finishedAt);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('retryable provider failure is retried until success', async () => {
  const db = await createTestDatabase();
  let calls = 0;
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { render: handler('render', async () => { calls += 1; if (calls < 3) throw providerError(502, 'busy', { category: 'overloaded', retryable: true }); return ok; }) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'retry');
    const done = await waitState(db.sql, job.id, ['succeeded', 'failed']);
    assert.equal(done.state, 'succeeded');
    assert.equal(done.attempt, 3);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('retryable failures that never clear fail after the attempt limit', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { render: handler('render', () => Promise.reject(providerError(502, 'busy', { category: 'overloaded', retryable: true }))) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'exhaust');
    const done = await waitState(db.sql, job.id, ['failed']);
    assert.equal(done.attempt, 3);
    assert.equal(done.errorCode, 'PROVIDER_FAILED');
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('failure after spend is not retried and records spent_at', async () => {
  const db = await createTestDatabase();
  let calls = 0;
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { render: handler('render', () => { calls += 1; markIdempotencySpent(); return Promise.reject(providerError(502, 'busy', { category: 'overloaded', retryable: true })); }) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'spent');
    const done = await waitState(db.sql, job.id, ['failed']);
    assert.equal(calls, 1);
    assert.equal(done.attempt, 1);
    assert.ok(done.spentAt);
    assert.equal(done.errorRetryable, true);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('no_quota failure stops with the provider message unchanged', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { render: handler('render', () => Promise.reject(providerError(429, 'Add credits to your provider account.', { category: 'no_quota', retryable: false }))) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'quota');
    const done = await waitState(db.sql, job.id, ['failed']);
    assert.equal(done.attempt, 1);
    assert.equal(done.errorMessage, 'Add credits to your provider account.');
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('cancel aborts the handler and asks the provider to stop only when a task exists', async () => {
  const db = await createTestDatabase();
  const cancelled: string[] = [];
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: {
      scene_clip: handler('scene_clip', async (ctx) => {
        if (ctx.job.params.withTask) await ctx.setProviderTask('runway', 'task-1');
        return abortable(ctx.signal);
      }, { cancelProvider: (job) => { cancelled.push(job.id); return Promise.resolve(); } }),
    },
  });
  try {
    rt.start();
    const withTask = await enqueue(db.sql, 'c1', { kind: 'scene_clip', sceneNumber: 1, serialKey: 'clip:1', params: { withTask: true }, paid: true });
    const without = await enqueue(db.sql, 'c2', { kind: 'scene_clip', sceneNumber: 2, serialKey: 'clip:2' });
    await waitFor(async () => (await getJobById(db.sql, withTask.id))?.providerTaskId && (await getJobById(db.sql, without.id))?.state === 'running');
    await requestCancel(db.sql, withTask.id, LEGACY_WORKSPACE_ID, 'Ana');
    await requestCancel(db.sql, without.id, LEGACY_WORKSPACE_ID, 'Ana');
    const a = await waitState(db.sql, withTask.id, ['cancelled']);
    const b = await waitState(db.sql, without.id, ['cancelled']);
    assert.equal(a.errorMessage, 'Cancelled by Ana.');
    assert.equal(b.errorMessage, 'Cancelled by Ana.');
    assert.deepEqual(cancelled, [withTask.id]);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('per-kind concurrency is respected and all queued jobs finish', async () => {
  const db = await createTestDatabase();
  let active = 0;
  let max = 0;
  const rt = createJobRuntime({
    sql: db.sql, config: { ...config, concurrency: { ...config.concurrency, render: 2 } },
    handlers: { render: handler('render', async () => { active += 1; max = Math.max(max, active); await new Promise((r) => setTimeout(r, 150)); active -= 1; return ok; }) },
  });
  try {
    const jobs = await Promise.all(Array.from({ length: 5 }, (_, i) => enqueue(db.sql, `k${i}`)));
    rt.start();
    for (const j of jobs) await waitState(db.sql, j.id, ['succeeded']);
    assert.equal(max, 2);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('lost lease aborts the handler without writing', async () => {
  const db = await createTestDatabase();
  let aborted = false;
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { render: handler('render', async (ctx) => { try { await abortable(ctx.signal); } finally { aborted = true; } return ok; }) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'lease');
    await waitState(db.sql, job.id, ['running']);
    const other = randomUUID();
    await db.sql`update studio.jobs set locked_by = ${other} where id = ${job.id}`;
    await waitFor(async () => aborted);
    await new Promise((r) => setTimeout(r, 200));
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'running');
    assert.equal(row?.lockedBy, other);
    assert.equal(row?.errorCode, null);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('stop releases leases by the restart rules, within the grace period', async () => {
  const db = await createTestDatabase();
  let releaseStubborn: () => void = () => {};
  const stubborn = new Promise<void>((r) => { releaseStubborn = r; });
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: {
      render: handler('render', async (ctx) => abortable(ctx.signal)),
      tts: handler('tts', async (ctx) => { await ctx.setStep('synthesizing'); await stubborn; return ok; }),
      scene_clip: handler('scene_clip', async (ctx) => { await ctx.setProviderTask('runway', 'task-9'); return abortable(ctx.signal); }),
    },
  });
  try {
    rt.start();
    const local = await enqueue(db.sql, 's1', { kind: 'render' });
    const paid = await enqueue(db.sql, 's2', { kind: 'tts', paid: true, provider: 'elevenlabs', serialKey: 'tts:1' });
    const task = await enqueue(db.sql, 's3', { kind: 'scene_clip', sceneNumber: 1, paid: true, provider: 'runway', serialKey: 'clip:1' });
    await waitFor(async () => {
      const p = await getJobById(db.sql, paid.id);
      const t = await getJobById(db.sql, task.id);
      return (await getJobById(db.sql, local.id))?.state === 'running' && p?.step === 'synthesizing' && t?.providerTaskId;
    });
    const began = Date.now();
    await rt.stop(500);
    assert.ok(Date.now() - began < 700, 'stop within grace + 200ms');
    const l = await getJobById(db.sql, local.id);
    const p = await getJobById(db.sql, paid.id);
    const t = await getJobById(db.sql, task.id);
    assert.equal(l?.state, 'queued');
    assert.equal(l?.resumedAfterRestart, true);
    assert.equal(t?.state, 'queued');
    assert.equal(p?.state, 'interrupted');
    assert.equal(p?.errorCode, 'INTERRUPTED');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await getJobById(db.sql, local.id))?.state, 'queued', 'no claims after stop');
  } finally {
    releaseStubborn();
    await rt.stop(0);
    await db.drop();
  }
});

test('a failed dependency cancels its waiting dependent', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({
    sql: db.sql, config,
    handlers: { tts: handler('tts', () => Promise.reject(providerError(429, 'No credits.', { category: 'no_quota', retryable: false }))), render: handler('render', async () => ok) },
  });
  try {
    const voice = await enqueue(db.sql, 'dep1', { kind: 'tts', serialKey: 'tts:d' });
    const render = await enqueue(db.sql, 'dep2', { kind: 'render', dependsOn: voice.id });
    rt.start();
    await waitState(db.sql, voice.id, ['failed']);
    const r = await waitState(db.sql, render.id, ['cancelled']);
    assert.equal(r.errorCode, 'DEPENDENCY_FAILED');
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('a job stranded by a crashed instance with a still-live lease is recovered once the lease lapses (CR-01)', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({
    sql: db.sql, config: { ...config, recoveryIntervalMs: 200 },
    handlers: { render: handler('render', async () => ok) },
  });
  try {
    const job = await enqueue(db.sql, 'stranded');
    // The dead instance heartbeated just before it died: its lease is still live when this worker starts.
    await db.sql`update studio.jobs set state = 'running', attempt = 1, locked_by = ${randomUUID()}, locked_until = now() + interval '1 second'
      where id = ${job.id}`;
    rt.start();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await getJobById(db.sql, job.id))?.state, 'running', 'a live lease is never touched');
    const done = await waitState(db.sql, job.id, ['succeeded']);
    assert.equal(done.resumedAfterRestart, true);
    assert.equal(done.attempt, 2);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('the periodic sweep never touches a lease another live instance keeps renewing', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({ sql: db.sql, config: { ...config, recoveryIntervalMs: 100 }, handlers: { render: handler('render', async () => ok) } });
  const other = randomUUID();
  try {
    const job = await enqueue(db.sql, 'live-elsewhere');
    await db.sql`update studio.jobs set state = 'running', attempt = 1, locked_by = ${other}, locked_until = now() + interval '1 second' where id = ${job.id}`;
    rt.start();
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      await db.sql`update studio.jobs set locked_until = now() + interval '1 second' where id = ${job.id} and locked_by = ${other}`;
    }
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'running');
    assert.equal(row?.lockedBy, other);
    assert.equal(row?.attempt, 1);
  } finally {
    await rt.stop(200);
    await db.drop();
  }
});

test('a cancel requested just before shutdown finishes the job as cancelled, never requeued (WR-01)', async () => {
  const db = await createTestDatabase();
  const rt = createJobRuntime({ sql: db.sql, config: { ...config, heartbeatSeconds: 60 }, handlers: { render: handler('render', async (ctx) => abortable(ctx.signal)) } });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'cancel-then-stop');
    await waitState(db.sql, job.id, ['running']);
    // The heartbeat has not seen the request yet, so the abort reason is shutdown.
    await requestCancel(db.sql, job.id, LEGACY_WORKSPACE_ID, 'Ana');
    await rt.stop(500);
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'cancelled');
    assert.equal(row?.errorMessage, 'Cancelled by Ana.');
  } finally {
    await rt.stop(0);
    await db.drop();
  }
});

test('spend is written the moment a paid call returns, not on the next heartbeat (WR-03)', async () => {
  const db = await createTestDatabase();
  let release: () => void = () => {};
  const blocked = new Promise<void>((r) => { release = r; });
  const rt = createJobRuntime({
    sql: db.sql, config: { ...config, heartbeatSeconds: 60 },
    handlers: { render: handler('render', async (ctx) => { await ctx.setStep('narration'); markIdempotencySpent(); await blocked; return ok; }) },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'eager-spend', { paid: true, provider: 'elevenlabs' });
    const row = await waitFor(async () => {
      const j = await getJobById(db.sql, job.id);
      return j?.spentAt ? j : null;
    }, 2000);
    assert.equal(row.state, 'running');
  } finally {
    release();
    await rt.stop(200);
    await db.drop();
  }
});

test('a paid job still inside local work when the shutdown grace ends is interrupted, not rerun (WR-03)', async () => {
  const db = await createTestDatabase();
  let release: () => void = () => {};
  const stubborn = new Promise<void>((r) => { release = r; });
  // The heartbeat is 60 s, so only the eager spend write or stop()'s use of the in-memory spend can record it.
  const rt = createJobRuntime({
    sql: db.sql, config: { ...config, heartbeatSeconds: 60 },
    handlers: {
      render: handler('render', async (ctx) => {
        await ctx.setStep('queued');
        markIdempotencySpent();
        await stubborn;
        return ok;
      }),
    },
  });
  try {
    rt.start();
    const job = await enqueue(db.sql, 'grace-spend', { paid: true, provider: 'elevenlabs' });
    await waitState(db.sql, job.id, ['running']);
    await new Promise((r) => setTimeout(r, 100));
    await rt.stop(100);
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'interrupted', 'a paid call that returned must never be made again automatically');
    assert.ok(row?.spentAt);
  } finally {
    release();
    await rt.stop(0);
    await db.drop();
  }
});

test('a claim still in flight when stop() begins is handed back, never started (WR-04)', async () => {
  const db = await createTestDatabase();
  let ran = false;
  const rt = createJobRuntime({ sql: db.sql, config, handlers: { render: handler('render', async () => { ran = true; return ok; }) } });
  const held = await db.sql.reserve();
  try {
    // Hold the claim lock so the runtime's first claim blocks inside claimJobs.
    await held`select pg_advisory_lock(${JOB_CLAIM_LOCK})`;
    const job = await enqueue(db.sql, 'claim-race');
    rt.start();
    await new Promise((r) => setTimeout(r, 200));
    const stopping = rt.stop(2000);
    await new Promise((r) => setTimeout(r, 100));
    await held`select pg_advisory_unlock(${JOB_CLAIM_LOCK})`;
    await stopping;
    await new Promise((r) => setTimeout(r, 300));
    const row = await getJobById(db.sql, job.id);
    assert.equal(ran, false, 'no work starts after stop()');
    assert.equal(row?.state, 'queued');
    assert.equal(row?.lockedBy, null);
    assert.equal(row?.attempt, 0, 'the undone claim does not use up an attempt');
  } finally {
    held.release();
    await rt.stop(0);
    await db.drop();
  }
});
