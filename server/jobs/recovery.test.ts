import assert from 'node:assert/strict';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import { createHash } from 'node:crypto';
import test, { after } from 'node:test';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import type { Sql } from '../db/pool';
import { jobConfig } from './config';
import { JOB_IDEMPOTENCY_SCOPES, defaultRecoveryDecision, recoverJobs } from './recovery';
import { enqueueJob, getJobById, type JobRecord, type NewJob } from './repository';
import type { JobHandlerRegistry } from './types';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

const fp = (seed: string): string => createHash('sha256').update(seed).digest('hex');

function newJob(seed: string, over: Partial<NewJob> = {}): NewJob {
  return {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'render', topicId: 1, topicCode: '013', sceneNumber: null, fingerprint: fp(seed), serialKey: `k:${seed}`, forced: false,
    paid: false, provider: null, params: {}, steps: ['queued'], maxAttempts: 3, dependsOn: null, createdBy: null,
    createdByLabel: 'Ana', createdVia: 'api', correlationId: null, ...over,
  };
}

/** A job whose owner died: running with an expired lease. */
async function orphan(sql: Sql, seed: string, over: Partial<NewJob> = {}, patch: { step?: string; task?: string; spent?: boolean } = {}): Promise<JobRecord> {
  const { job } = await enqueueJob(sql, newJob(seed, over), { reuseSucceeded: () => false });
  await sql`update studio.jobs set state = 'running', attempt = 1, locked_by = gen_random_uuid(), locked_until = now() - interval '1 minute',
    step = ${patch.step ?? 'queued'}, provider_task_id = ${patch.task ?? null}, spent_at = ${patch.spent ? sql`now()` : null} where id = ${job.id}`;
  return job;
}

const handlers: JobHandlerRegistry = {};

test('defaultRecoveryDecision covers local, task id, early paid and mid-call paid', () => {
  const base = { paid: false, providerTaskId: null, spentAt: null, step: 'queued' } as unknown as JobRecord;
  assert.equal(defaultRecoveryDecision(base), 'rerun');
  assert.equal(defaultRecoveryDecision({ ...base, paid: true, providerTaskId: 't' }), 'resume');
  assert.equal(defaultRecoveryDecision({ ...base, paid: true }), 'rerun');
  assert.equal(defaultRecoveryDecision({ ...base, paid: true, step: 'synthesizing' }), 'interrupt');
  assert.equal(defaultRecoveryDecision({ ...base, paid: true, spentAt: new Date() }), 'interrupt');
});

test('recoverJobs applies the restart rules to expired leases', async () => {
  const db = await createTestDatabase();
  try {
    const local = await orphan(db.sql, 'l', {}, { step: 'encoding' });
    const resume = await orphan(db.sql, 'r', { kind: 'scene_clip', sceneNumber: 1, paid: true, provider: 'runway' }, { step: 'processing', task: 'abc', spent: true });
    const early = await orphan(db.sql, 'e', { kind: 'tts', paid: true, provider: 'elevenlabs' });
    const mid = await orphan(db.sql, 'm', { kind: 'tts', paid: true, provider: 'elevenlabs' }, { step: 'synthesizing' });
    const live = (await enqueueJob(db.sql, newJob('live'), { reuseSucceeded: () => false })).job;
    await db.sql`update studio.jobs set state = 'running', locked_by = gen_random_uuid(), locked_until = now() + interval '1 minute' where id = ${live.id}`;

    const res = await recoverJobs(db.sql, handlers, { leaseSeconds: 30 });
    assert.equal(res.requeued, 3);
    assert.equal(res.interrupted, 1);
    const l = await getJobById(db.sql, local.id);
    assert.equal(l?.state, 'queued');
    assert.equal(l?.resumedAfterRestart, true);
    assert.equal((await getJobById(db.sql, resume.id))?.state, 'queued');
    assert.equal((await getJobById(db.sql, resume.id))?.step, 'processing');
    assert.equal((await getJobById(db.sql, early.id))?.state, 'queued');
    const m = await getJobById(db.sql, mid.id);
    assert.equal(m?.state, 'interrupted');
    assert.equal(m?.errorCode, 'INTERRUPTED');
    assert.equal(m?.errorMessage, 'The studio restarted while ElevenLabs was working on this job. It may or may not have started, so it was not resubmitted.');
    assert.equal((await getJobById(db.sql, live.id))?.state, 'running');
  } finally {
    await db.drop();
  }
});

test('a handler recover hook overrides the default decision', async () => {
  const db = await createTestDatabase();
  try {
    const job = await orphan(db.sql, 'h', { paid: true, provider: 'runway' }, { step: 'processing' });
    const res = await recoverJobs(db.sql, { render: { kind: 'render', prepare: () => Promise.reject(new Error('x')), reuseSucceeded: () => Promise.resolve(false), run: () => Promise.reject(new Error('x')), recover: () => 'rerun' } }, { leaseSeconds: 30 });
    assert.equal(res.requeued, 1);
    assert.equal((await getJobById(db.sql, job.id))?.state, 'queued');
  } finally {
    await db.drop();
  }
});

test('concurrent recovery passes do the work once', async () => {
  const db = await createTestDatabase();
  try {
    for (let i = 0; i < 5; i += 1) await orphan(db.sql, `c${i}`);
    const results = await Promise.all([recoverJobs(db.sql, handlers, { leaseSeconds: 30 }), recoverJobs(db.sql, handlers, { leaseSeconds: 30 })]);
    assert.equal(results.reduce((n, r) => n + r.requeued, 0), 5);
  } finally {
    await db.drop();
  }
});

test('recovery releases only job-submission idempotency scopes', async () => {
  const db = await createTestDatabase();
  try {
    const cols = await db.sql<{ column_name: string; is_nullable: string; column_default: string | null }[]>`
      select column_name, is_nullable, column_default from information_schema.columns
      where table_schema = 'studio' and table_name = 'idempotency_keys'`;
    assert.ok(cols.length > 0);
    const insert = async (key: string, scope: string): Promise<void> => {
      await db.sql`insert into studio.idempotency_keys (key, scope, request_hash, state, locked_until, created_at, expires_at)
        values (${key}, ${scope}, ${'a'.repeat(64)}, 'in_progress', now() + interval '1 hour', now() - interval '5 minutes', now() + interval '1 day')`;
    };
    await insert('key-one-xx', `${JOB_IDEMPOTENCY_SCOPES[0]}|user`);
    await insert('key-two-xx', 'other.scope|user');
    const res = await recoverJobs(db.sql, handlers, { leaseSeconds: 30 });
    assert.equal(res.releasedKeys, 1);
    const [a] = await db.sql<{ released: boolean }[]>`select locked_until <= now() as released from studio.idempotency_keys where key = 'key-one-xx'`;
    const [b] = await db.sql<{ released: boolean }[]>`select locked_until <= now() as released from studio.idempotency_keys where key = 'key-two-xx'`;
    assert.equal(a.released, true);
    assert.equal(b.released, false);
  } finally {
    await db.drop();
  }
});

test('recovery finishes a cancel-requested job as cancelled instead of requeueing it, and stops the provider task (WR-01)', async () => {
  const db = await createTestDatabase();
  try {
    const stopped: string[] = [];
    const clipHandlers: JobHandlerRegistry = {
      scene_clip: {
        kind: 'scene_clip', prepare: () => Promise.reject(new Error('x')), reuseSucceeded: () => Promise.resolve(false), run: () => Promise.reject(new Error('x')),
        cancelProvider: (job) => { stopped.push(job.id); return Promise.resolve(); },
      },
    };
    const clip = await orphan(db.sql, 'cx', { kind: 'scene_clip', sceneNumber: 1, paid: true, provider: 'runway' }, { step: 'processing', task: 'abc', spent: true });
    const local = await orphan(db.sql, 'cl', {}, { step: 'encoding' });
    await db.sql`update studio.jobs set cancel_requested_at = now(), cancel_requested_by = 'Ana' where id in ${db.sql([clip.id, local.id])}`;
    // A row stranded by the pre-fix behaviour: queued with a cancel request, which the claim query never picks.
    const stuck = (await enqueueJob(db.sql, newJob('stuck'), { reuseSucceeded: () => false })).job;
    await db.sql`update studio.jobs set cancel_requested_at = now(), cancel_requested_by = 'Bea' where id = ${stuck.id}`;

    const res = await recoverJobs(db.sql, clipHandlers, { leaseSeconds: 30 });
    assert.equal(res.cancelled, 3);
    assert.equal(res.requeued, 0);
    for (const [id, by] of [[clip.id, 'Ana'], [local.id, 'Ana'], [stuck.id, 'Bea']] as const) {
      const row = await getJobById(db.sql, id);
      assert.equal(row?.state, 'cancelled');
      assert.equal(row?.errorCode, 'CANCELLED');
      assert.equal(row?.errorMessage, `Cancelled by ${by}.`);
      assert.ok(row?.finishedAt);
    }
    assert.deepEqual(stopped, [clip.id]);
    // The fingerprint slot is free again.
    const again = await enqueueJob(db.sql, newJob('stuck'), { reuseSucceeded: () => false });
    assert.equal(again.status, 'created');
  } finally {
    await db.drop();
  }
});

test('render restart rules: a paid render reruns only when nothing paid can have started (WR-03)', async () => {
  const { createRenderHandler } = await import('./handlers/render');
  const render = createRenderHandler({ sql: {} as unknown as Sql, config: jobConfig({}) });
  const base = { paid: true, providerTaskId: null, spentAt: null, step: 'queued', params: {} } as unknown as JobRecord;
  const rec = render.recover!;
  assert.equal(rec({ ...base, paid: false, step: 'encoding' }), 'rerun');
  assert.equal(rec(base), 'rerun');
  // A paid voiceover is synthesized inside `narration`: a crash there may already have been charged.
  assert.equal(rec({ ...base, step: 'narration', params: { paidVoice: true } }), 'interrupt');
  assert.equal(rec({ ...base, step: 'narration' }), 'interrupt');
  // Paid captions only: narration is local work, the paid call comes later.
  assert.equal(rec({ ...base, step: 'narration', params: { paidVoice: false } }), 'rerun');
  assert.equal(rec({ ...base, step: 'captions', params: { paidVoice: false } }), 'interrupt');
  assert.equal(rec({ ...base, spentAt: new Date() }), 'interrupt');
});

test('a job whose instance keeps dying is failed after the recovery limit instead of crash-looping (WR-09)', async () => {
  const db = await createTestDatabase();
  try {
    const job = await orphan(db.sql, 'crashy', {}, { step: 'encoding' });
    const crashAgain = async (): Promise<void> => {
      // The rerun was claimed and its instance died again mid-run.
      await db.sql`update studio.jobs set state = 'running', attempt = attempt + 1, locked_by = gen_random_uuid(),
        locked_until = now() - interval '1 minute', step = 'encoding' where id = ${job.id}`;
    };
    for (let restarts = 1; restarts <= 2; restarts += 1) {
      const res = await recoverJobs(db.sql, handlers, { leaseSeconds: 30, maxRecoveries: 2 });
      assert.equal(res.requeued, 1);
      const row = await getJobById(db.sql, job.id);
      assert.equal(row?.state, 'queued');
      assert.equal(row?.recoveryCount, restarts);
      await crashAgain();
    }
    const res = await recoverJobs(db.sql, handlers, { leaseSeconds: 30, maxRecoveries: 2 });
    assert.equal(res.requeued, 0);
    assert.equal(res.failed, 1);
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'failed');
    assert.equal(row?.errorCode, 'RECOVERY_LIMIT');
    assert.equal(row?.errorRetryable, false);
    assert.equal(row?.errorMessage, 'The studio stopped 3 times while this job was running, so it was not restarted again. Check the server log before retrying it.');
  } finally {
    await db.drop();
  }
});
