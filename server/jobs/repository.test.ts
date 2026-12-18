import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import test, { after } from 'node:test';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import type { Sql } from '../db/pool';
import { createTestUser } from '../testSupport/authHarness';
import {
  cancelBlockedDependents, claimJobs, completeJob, deleteFinishedJobsBefore, enqueueJob, failJob, getJobById, heartbeatJob, listJobs,
  markJobSpent, queuePositions, recordProviderTask, releaseOrphanIdempotencyKeys, requestCancel, requeueJob, updateJobProgress,
  type NewJob,
} from './repository';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

export function fp(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

function newJob(seed: string, over: Partial<NewJob> = {}): NewJob {
  return {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'render', topicId: 1, topicCode: '013', sceneNumber: null, fingerprint: fp(seed), serialKey: 'render:013', forced: false,
    paid: false, provider: null, params: {}, steps: ['queued', 'narration'], maxAttempts: 3, dependsOn: null, createdBy: null,
    createdByLabel: 'Ana', createdVia: 'api', correlationId: null, ...over,
  };
}

const never = { reuseSucceeded: () => false };

async function finish(sql: Sql, id: string, state = 'succeeded'): Promise<void> {
  await sql`update studio.jobs set state = ${state}, finished_at = now() where id = ${id}`;
}

test('enqueue: new fingerprint creates a queued job', async () => {
  const db = await createTestDatabase();
  try {
    const { user } = await createTestUser(db.sql);
    const r = await enqueueJob(db.sql, newJob('a', { createdBy: user.id }), never);
    assert.equal(r.status, 'created');
    assert.equal(r.job.state, 'queued');
    assert.equal(r.job.step, 'queued');
    assert.equal(r.job.attempt, 0);
    assert.equal(r.job.createdBy, user.id);
  } finally {
    await db.drop();
  }
});

test('enqueue: 10 concurrent submissions converge on one job', async () => {
  const db = await createTestDatabase();
  try {
    const results = await Promise.all(Array.from({ length: 10 }, () => enqueueJob(db.sql, newJob('same'), never)));
    assert.equal(results.filter((r) => r.status === 'created').length, 1);
    assert.equal(results.filter((r) => r.status === 'existing_active').length, 9);
    assert.equal(new Set(results.map((r) => r.job.id)).size, 1);
    const [{ n }] = await db.sql<{ n: string }[]>`select count(*) as n from studio.jobs`;
    assert.equal(Number(n), 1);
  } finally {
    await db.drop();
  }
});

test('enqueue: succeeded reuse, refusal, forced, and forced vs active', async () => {
  const db = await createTestDatabase();
  try {
    const first = await enqueueJob(db.sql, newJob('r'), never);
    const forcedWhileActive = await enqueueJob(db.sql, newJob('r', { forced: true }), never);
    assert.equal(forcedWhileActive.status, 'existing_active');
    assert.equal(forcedWhileActive.job.id, first.job.id);
    await finish(db.sql, first.job.id);
    const reuse = await enqueueJob(db.sql, newJob('r'), { reuseSucceeded: () => true });
    assert.equal(reuse.status, 'existing_succeeded');
    assert.equal(reuse.job.id, first.job.id);
    let called = false;
    const forced = await enqueueJob(db.sql, newJob('r', { forced: true }), { reuseSucceeded: () => { called = true; return true; } });
    assert.equal(forced.status, 'created');
    assert.equal(called, false);
    await finish(db.sql, forced.job.id);
    const refused = await enqueueJob(db.sql, newJob('r'), { reuseSucceeded: () => false });
    assert.equal(refused.status, 'created');
  } finally {
    await db.drop();
  }
});

test('enqueue: onCreated failure leaves no job row', async () => {
  const db = await createTestDatabase();
  try {
    await assert.rejects(() => enqueueJob(db.sql, newJob('x'), { reuseSucceeded: () => false, onCreated: async () => { throw new Error('audit failed'); } }));
    const [{ n }] = await db.sql<{ n: string }[]>`select count(*) as n from studio.jobs`;
    assert.equal(Number(n), 0);
  } finally {
    await db.drop();
  }
});

test('getJob: unknown and malformed ids return null', async () => {
  const db = await createTestDatabase();
  try {
    assert.equal(await getJobById(db.sql, randomUUID()), null);
    assert.equal(await getJobById(db.sql, "not-a-uuid'; drop table x"), null);
  } finally {
    await db.drop();
  }
});

test('listJobs: active, recent window, cursor paging and topic filter', async () => {
  const db = await createTestDatabase();
  try {
    const a = await enqueueJob(db.sql, newJob('l1'), never);
    const b = await enqueueJob(db.sql, newJob('l2', { topicId: 2, topicCode: '014', serialKey: 'render:014' }), never);
    const active = await listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'active' });
    assert.deepEqual(active.jobs.map((j) => j.id), [a.job.id, b.job.id]);
    assert.deepEqual((await listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'active', topicId: 2 })).jobs.map((j) => j.id), [b.job.id]);
    await db.sql`update studio.jobs set state = 'failed', finished_at = now()`;
    for (let i = 0; i < 24; i += 1) {
      await db.sql`insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, finished_at, created_by_label, created_via)
        values (gen_random_uuid(), 'render', 1, '013', 'succeeded', ${fp('old' + i)}, 'render:013', now() - interval '3 days' - ${i} * interval '1 minute', 'T', 'api')`;
    }
    for (let i = 0; i < 25; i += 1) {
      await db.sql`insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, finished_at, created_by_label, created_via)
        values (gen_random_uuid(), 'render', 1, '013', 'succeeded', ${fp('new' + i)}, 'render:013', now() - ${i + 1} * interval '1 minute', 'T', 'api')`;
    }
    const page1 = await listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'recent' });
    assert.equal(page1.jobs.length, 20);
    assert.ok(page1.olderCursor);
    for (let i = 1; i < page1.jobs.length; i += 1) assert.ok(page1.jobs[i - 1].finishedAt! >= page1.jobs[i].finishedAt!);
    const page2 = await listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'recent', before: page1.olderCursor! });
    assert.equal(page2.jobs.length, 20);
    assert.ok(page2.jobs[0].finishedAt! <= page1.jobs[19].finishedAt!);
    const seen = new Set([...page1.jobs, ...page2.jobs].map((j) => j.id));
    assert.equal(seen.size, 40);
    await assert.rejects(() => listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'recent', before: 'garbage' }), (e: { statusCode?: number }) => e.statusCode === 400);
    const topic2 = await listJobs(db.sql, { workspaceId: LEGACY_WORKSPACE_ID, scope: 'recent', topicId: 2 });
    assert.equal(topic2.jobs.length, 1);
  } finally {
    await db.drop();
  }
});

test('queuePositions: per kind by creation order', async () => {
  const db = await createTestDatabase();
  try {
    const r1 = await enqueueJob(db.sql, newJob('q1'), never);
    const r2 = await enqueueJob(db.sql, newJob('q2'), never);
    const r3 = await enqueueJob(db.sql, newJob('q3'), never);
    const t = await enqueueJob(db.sql, newJob('q4', { kind: 'tts', serialKey: 'tts:013' }), never);
    const positions = await queuePositions(db.sql, [r1.job, r2.job, r3.job, t.job]);
    assert.equal(positions.get(r1.job.id), 1);
    assert.equal(positions.get(r2.job.id), 2);
    assert.equal(positions.get(r3.job.id), 3);
    assert.equal(positions.get(t.job.id), 1);
  } finally {
    await db.drop();
  }
});

const FAIL = { code: 'PROVIDER_FAILED', message: 'boom', status: 502, retryable: true, correlationId: 'c1' };
const claimOpts = (instanceId: string, over: Record<string, unknown> = {}) =>
  ({ instanceId, kind: 'render' as const, limit: 5, maxRunning: 2, leaseSeconds: 30, ...over });

test('claim: global per-kind limit across instances and lease fields', async () => {
  const db = await createTestDatabase();
  try {
    for (let i = 0; i < 4; i += 1) await enqueueJob(db.sql, newJob('c' + i, { serialKey: 'render:' + i }), never);
    const A = randomUUID();
    const B = randomUUID();
    const [a, b] = await Promise.all([claimJobs(db.sql, claimOpts(A)), claimJobs(db.sql, claimOpts(B))]);
    assert.equal(a.length + b.length, 2);
    const claimed = [...a, ...b];
    assert.equal(new Set(claimed.map((j) => j.id)).size, 2);
    for (const j of claimed) {
      assert.equal(j.state, 'running');
      assert.equal(j.attempt, 1);
      assert.ok(j.firstAttemptAt && j.startedAt);
      const ms = j.lockedUntil!.getTime() - Date.now();
      assert.ok(ms > 20_000 && ms <= 31_000);
    }
    assert.equal((await claimJobs(db.sql, claimOpts(B))).length, 0);
  } finally {
    await db.drop();
  }
});

test('claim: a running job whose lease lapsed does not hold a concurrency slot', async () => {
  const db = await createTestDatabase();
  try {
    const dead = (await enqueueJob(db.sql, newJob('dead', { serialKey: 'render:a' }), never)).job;
    await db.sql`update studio.jobs set state = 'running', locked_by = ${randomUUID()}, locked_until = now() - interval '1 second' where id = ${dead.id}`;
    const next = (await enqueueJob(db.sql, newJob('next', { serialKey: 'render:b' }), never)).job;
    const got = await claimJobs(db.sql, { instanceId: randomUUID(), kind: 'render', limit: 1, maxRunning: 1, leaseSeconds: 30 });
    assert.deepEqual(got.map((j) => j.id), [next.id]);
  } finally {
    await db.drop();
  }
});

test('claim: concurrent claims never return the same job', async () => {
  const db = await createTestDatabase();
  try {
    await enqueueJob(db.sql, newJob('d1', { serialKey: 's1' }), never);
    await enqueueJob(db.sql, newJob('d2', { serialKey: 's2' }), never);
    const results = await Promise.all(Array.from({ length: 4 }, () => claimJobs(db.sql, claimOpts(randomUUID(), { maxRunning: 4, limit: 2 }))));
    const ids = results.flat().map((j) => j.id);
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, 2);
  } finally {
    await db.drop();
  }
});

test('claim: serial key, delayed and cancel-requested jobs', async () => {
  const db = await createTestDatabase();
  try {
    const first = await enqueueJob(db.sql, newJob('s1', { serialKey: 'same' }), never);
    const second = await enqueueJob(db.sql, newJob('s2', { serialKey: 'same' }), never);
    const A = randomUUID();
    const got = await claimJobs(db.sql, claimOpts(A, { maxRunning: 5 }));
    assert.deepEqual(got.map((j) => j.id), [first.job.id]);
    assert.equal((await claimJobs(db.sql, claimOpts(A, { maxRunning: 5 }))).length, 0);
    assert.ok(await completeJob(db.sql, first.job.id, A, { result: {}, artifactVersionId: null }));
    assert.deepEqual((await claimJobs(db.sql, claimOpts(A, { maxRunning: 5 }))).map((j) => j.id), [second.job.id]);
    await finish(db.sql, second.job.id);
    const delayed = await enqueueJob(db.sql, newJob('s3', { serialKey: 'x3' }), never);
    await db.sql`update studio.jobs set next_attempt_at = now() + interval '1 hour' where id = ${delayed.job.id}`;
    const cancelled = await enqueueJob(db.sql, newJob('s4', { serialKey: 'x4' }), never);
    await db.sql`update studio.jobs set cancel_requested_at = now() where id = ${cancelled.job.id}`;
    assert.equal((await claimJobs(db.sql, claimOpts(A, { maxRunning: 5 }))).length, 0);
  } finally {
    await db.drop();
  }
});

test('claim: dependencies wait for success and cancelBlockedDependents handles failures', async () => {
  const db = await createTestDatabase();
  try {
    const dep = await enqueueJob(db.sql, newJob('dep', { kind: 'tts', serialKey: 'tts:1' }), never);
    const child = await enqueueJob(db.sql, newJob('child', { dependsOn: dep.job.id, serialKey: 'render:1' }), never);
    assert.equal(child.job.step, 'waiting_dependency');
    const A = randomUUID();
    assert.equal((await claimJobs(db.sql, claimOpts(A))).length, 0);
    assert.equal(await cancelBlockedDependents(db.sql), 0);
    const [d] = await claimJobs(db.sql, claimOpts(A, { kind: 'tts' }));
    assert.equal(d.id, dep.job.id);
    assert.equal((await claimJobs(db.sql, claimOpts(A))).length, 0);
    await completeJob(db.sql, dep.job.id, A, { result: {}, artifactVersionId: null });
    const [c] = await claimJobs(db.sql, claimOpts(A));
    assert.equal(c.id, child.job.id);
    assert.equal(c.step, 'queued');

    const dep2 = await enqueueJob(db.sql, newJob('dep2', { kind: 'tts', serialKey: 'tts:2' }), never);
    const child2 = await enqueueJob(db.sql, newJob('child2', { dependsOn: dep2.job.id, serialKey: 'render:2' }), never);
    await db.sql`update studio.jobs set state = 'failed', finished_at = now() where id = ${dep2.job.id}`;
    assert.equal(await cancelBlockedDependents(db.sql), 1);
    const after = await getJobById(db.sql, child2.job.id);
    assert.equal(after?.state, 'cancelled');
    assert.equal(after?.errorCode, 'DEPENDENCY_FAILED');
    assert.equal(after?.errorMessage, 'Not started: voiceover did not finish.');
  } finally {
    await db.drop();
  }
});

test('fencing: a stale instance cannot write after takeover', async () => {
  const db = await createTestDatabase();
  try {
    const job = await enqueueJob(db.sql, newJob('f'), never);
    const A = randomUUID();
    const B = randomUUID();
    await claimJobs(db.sql, claimOpts(A));
    assert.deepEqual(await heartbeatJob(db.sql, job.job.id, A, 30), { owned: true, cancelRequested: false });
    // Lease expiry: recovery (instance null) may requeue, then B claims.
    await db.sql`update studio.jobs set locked_until = now() - interval '1 second' where id = ${job.job.id}`;
    assert.equal(await requeueJob(db.sql, job.job.id, null, { delayMs: 0, resumedAfterRestart: true }), true);
    const [taken] = await claimJobs(db.sql, claimOpts(B));
    assert.equal(taken.id, job.job.id);
    assert.equal(taken.resumedAfterRestart, true);
    assert.equal(taken.attempt, 2);
    assert.equal((await heartbeatJob(db.sql, job.job.id, A, 30)).owned, false);
    assert.equal(await updateJobProgress(db.sql, job.job.id, A, { progressPct: 50 }), false);
    assert.equal(await completeJob(db.sql, job.job.id, A, { result: {}, artifactVersionId: null }), false);
    assert.equal(await failJob(db.sql, job.job.id, A, FAIL, 'failed'), false);
    assert.equal(await requeueJob(db.sql, job.job.id, A, { delayMs: 0 }), false);
    assert.equal(await recordProviderTask(db.sql, job.job.id, A, 'runway', randomUUID()), false);
    // Recovery with null cannot touch a live lease.
    assert.equal(await failJob(db.sql, job.job.id, null, FAIL, 'interrupted'), false);
    const now = await getJobById(db.sql, job.job.id);
    assert.equal(now?.state, 'running');
    assert.equal(now?.lockedBy, B);
    assert.equal(now?.progressPct, null);
  } finally {
    await db.drop();
  }
});

test('cancel: queued, running, finished and unknown', async () => {
  const db = await createTestDatabase();
  try {
    const q = await enqueueJob(db.sql, newJob('k1', { serialKey: 'k1' }), never);
    const r = await enqueueJob(db.sql, newJob('k2', { serialKey: 'k2' }), never);
    const A = randomUUID();
    await claimJobs(db.sql, claimOpts(A, { limit: 1 }));
    // k1 is oldest and now running; k2 queued.
    const running = await requestCancel(db.sql, q.job.id, LEGACY_WORKSPACE_ID, 'Ana');
    assert.equal(running?.effect, 'requested');
    assert.equal(running?.job.state, 'running');
    assert.equal(running?.job.cancelRequestedBy, 'Ana');
    assert.equal((await heartbeatJob(db.sql, q.job.id, A, 30)).cancelRequested, true);
    const queued = await requestCancel(db.sql, r.job.id, LEGACY_WORKSPACE_ID, 'Ana', async (_tx, job, effect) => {
      assert.equal(effect, 'cancelled_queued');
      assert.equal(job.state, 'cancelled');
    });
    assert.equal(queued?.effect, 'cancelled_queued');
    assert.equal(queued?.job.errorCode, 'CANCELLED');
    assert.equal(queued?.job.errorMessage, 'Cancelled by Ana.');
    assert.ok(queued?.job.finishedAt);
    await completeJob(db.sql, q.job.id, A, { result: {}, artifactVersionId: null });
    assert.equal((await requestCancel(db.sql, q.job.id, LEGACY_WORKSPACE_ID, 'Ana'))?.effect, 'already_finished');
    assert.equal(await requestCancel(db.sql, randomUUID(), LEGACY_WORKSPACE_ID, 'Ana'), null);
  } finally {
    await db.drop();
  }
});

test('outcomes: provider task, spend, complete, fail and requeue', async () => {
  const db = await createTestDatabase();
  try {
    const A = randomUUID();
    const job = await enqueueJob(db.sql, newJob('o1', { kind: 'scene_clip', sceneNumber: 2, serialKey: 'clip:2' }), never);
    await claimJobs(db.sql, claimOpts(A, { kind: 'scene_clip' }));
    assert.ok(await updateJobProgress(db.sql, job.job.id, A, { step: 'submitted', progressPct: 40 }));
    const task = randomUUID();
    assert.ok(await recordProviderTask(db.sql, job.job.id, A, 'runway', task));
    const first = (await getJobById(db.sql, job.job.id))!;
    assert.equal(first.providerTaskId, task);
    assert.equal(first.step, 'submitted');
    assert.equal(first.progressPct, 40);
    assert.ok(first.spentAt);
    await recordProviderTask(db.sql, job.job.id, A, 'runway', randomUUID());
    assert.deepEqual((await getJobById(db.sql, job.job.id))!.spentAt, first.spentAt);
    assert.ok(await markJobSpent(db.sql, job.job.id, A));

    assert.ok(await requeueJob(db.sql, job.job.id, A, { delayMs: 5000, failure: FAIL }));
    const rq = (await getJobById(db.sql, job.job.id))!;
    assert.equal(rq.state, 'queued');
    assert.equal(rq.attempt, 1);
    assert.equal(rq.lockedBy, null);
    assert.equal(rq.errorCode, 'PROVIDER_FAILED');
    const delta = rq.nextAttemptAt.getTime() - Date.now();
    assert.ok(delta > 3000 && delta <= 5500);

    await db.sql`update studio.jobs set next_attempt_at = now() where id = ${job.job.id}`;
    await claimJobs(db.sql, claimOpts(A, { kind: 'scene_clip' }));
    assert.ok(await completeJob(db.sql, job.job.id, A, { result: { ok: true }, artifactVersionId: null }));
    const done = (await getJobById(db.sql, job.job.id))!;
    assert.equal(done.state, 'succeeded');
    assert.equal(done.progressPct, 100);
    assert.deepEqual(done.result, { ok: true });
    assert.equal(done.lockedBy, null);
    assert.ok(done.finishedAt);

    const other = await enqueueJob(db.sql, newJob('o2'), never);
    await claimJobs(db.sql, claimOpts(A));
    assert.ok(await failJob(db.sql, other.job.id, A, { ...FAIL, status: null }, 'failed'));
    const failed = (await getJobById(db.sql, other.job.id))!;
    assert.equal(failed.state, 'failed');
    assert.equal(failed.errorMessage, 'boom');
    assert.equal(failed.errorStatus, null);
    assert.ok(failed.finishedAt);
  } finally {
    await db.drop();
  }
});

test('requeue: a pending cancel request finishes the job as cancelled (WR-01)', async () => {
  const db = await createTestDatabase();
  try {
    const A = randomUUID();
    const job = (await enqueueJob(db.sql, newJob('rq-cancel'), never)).job;
    await claimJobs(db.sql, { instanceId: A, kind: 'render', limit: 1, maxRunning: 2, leaseSeconds: 30 });
    await requestCancel(db.sql, job.id, LEGACY_WORKSPACE_ID, 'Ana');
    assert.equal(await requeueJob(db.sql, job.id, A, { delayMs: 0, resumedAfterRestart: true }), true);
    const row = await getJobById(db.sql, job.id);
    assert.equal(row?.state, 'cancelled');
    assert.equal(row?.errorCode, 'CANCELLED');
    assert.equal(row?.errorMessage, 'Cancelled by Ana.');
    assert.equal(row?.errorRetryable, false);
    assert.equal(row?.lockedBy, null);
    assert.ok(row?.finishedAt);
  } finally {
    await db.drop();
  }
});

test('cleanup: orphan idempotency keys and finished-job retention', async () => {
  const db = await createTestDatabase();
  try {
    const hash = fp('h');
    const insert = (scope: string, key: string, age: string) => db.sql`
      insert into studio.idempotency_keys (scope, key, request_hash, state, locked_until, created_at, expires_at)
      values (${scope}, ${key}, ${hash}, 'in_progress', now() + interval '10 minutes', now() - ${age}::interval, now() + interval '1 day')`;
    await insert('jobs.submit|user-1', 'orphan-key-0001', '2 minutes');
    await insert('mcp.render_master_mp4|tok', 'orphan-key-0002', '2 minutes');
    await insert('jobs.submit|user-1', 'fresh-key-0003', '1 second');
    await insert('other.scope|user-1', 'other-key-0004', '2 minutes');
    const n = await releaseOrphanIdempotencyKeys(db.sql, ['jobs.submit', 'jobs.retry', 'mcp.render_master_mp4'], 30);
    assert.equal(n, 2);
    const rows = await db.sql<{ key: string; released: boolean }[]>`select key, locked_until <= now() as released from studio.idempotency_keys`;
    const released = Object.fromEntries(rows.map((r) => [r.key, r.released]));
    assert.deepEqual(released, { 'orphan-key-0001': true, 'orphan-key-0002': true, 'fresh-key-0003': false, 'other-key-0004': false });

    const old = await enqueueJob(db.sql, newJob('del1'), never);
    await db.sql`update studio.jobs set state = 'failed', finished_at = now() - interval '10 days' where id = ${old.job.id}`;
    const recent = await enqueueJob(db.sql, newJob('del2'), never);
    await finish(db.sql, recent.job.id);
    const live = await enqueueJob(db.sql, newJob('del3'), never);
    assert.equal(await deleteFinishedJobsBefore(db.sql, new Date(Date.now() - 24 * 3600 * 1000), LEGACY_WORKSPACE_ID), 1);
    assert.equal(await getJobById(db.sql, old.job.id), null);
    assert.ok(await getJobById(db.sql, recent.job.id));
    assert.ok(await getJobById(db.sql, live.job.id));
  } finally {
    await db.drop();
  }
});

test('enqueue: providerTaskId stores the task and spent_at', async () => {
  const db = await createTestDatabase();
  try {
    const r = await enqueueJob(db.sql, newJob('resume', { providerTaskId: 'task-1' }), never);
    assert.equal(r.job.providerTaskId, 'task-1');
    assert.ok(r.job.spentAt);
    const plain = await enqueueJob(db.sql, newJob('plain'), never);
    assert.equal(plain.job.providerTaskId, null);
    assert.equal(plain.job.spentAt, null);
  } finally {
    await db.drop();
  }
});
