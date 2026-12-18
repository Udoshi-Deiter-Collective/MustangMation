import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import type { Sql } from '../db/pool';
import { createTestUser } from '../testSupport/authHarness';
import { enqueueJob, getJob, listJobs, queuePositions, type NewJob } from './repository';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

export function fp(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

function newJob(seed: string, over: Partial<NewJob> = {}): NewJob {
  return {
    kind: 'render', topicId: 1, topicCode: '013', sceneNumber: null, fingerprint: fp(seed), serialKey: 'render:013', forced: false,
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
    assert.equal(await getJob(db.sql, randomUUID()), null);
    assert.equal(await getJob(db.sql, "not-a-uuid'; drop table x"), null);
  } finally {
    await db.drop();
  }
});

test('listJobs: active, recent window, cursor paging and topic filter', async () => {
  const db = await createTestDatabase();
  try {
    const a = await enqueueJob(db.sql, newJob('l1'), never);
    const b = await enqueueJob(db.sql, newJob('l2', { topicId: 2, topicCode: '014', serialKey: 'render:014' }), never);
    const active = await listJobs(db.sql, { scope: 'active' });
    assert.deepEqual(active.jobs.map((j) => j.id), [a.job.id, b.job.id]);
    assert.deepEqual((await listJobs(db.sql, { scope: 'active', topicId: 2 })).jobs.map((j) => j.id), [b.job.id]);
    await db.sql`update studio.jobs set state = 'failed', finished_at = now()`;
    for (let i = 0; i < 24; i += 1) {
      await db.sql`insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, finished_at, created_by_label, created_via)
        values (gen_random_uuid(), 'render', 1, '013', 'succeeded', ${fp('old' + i)}, 'render:013', now() - interval '3 days' - ${i} * interval '1 minute', 'T', 'api')`;
    }
    for (let i = 0; i < 25; i += 1) {
      await db.sql`insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, finished_at, created_by_label, created_via)
        values (gen_random_uuid(), 'render', 1, '013', 'succeeded', ${fp('new' + i)}, 'render:013', now() - ${i + 1} * interval '1 minute', 'T', 'api')`;
    }
    const page1 = await listJobs(db.sql, { scope: 'recent' });
    assert.equal(page1.jobs.length, 20);
    assert.ok(page1.olderCursor);
    for (let i = 1; i < page1.jobs.length; i += 1) assert.ok(page1.jobs[i - 1].finishedAt! >= page1.jobs[i].finishedAt!);
    const page2 = await listJobs(db.sql, { scope: 'recent', before: page1.olderCursor! });
    assert.equal(page2.jobs.length, 20);
    assert.ok(page2.jobs[0].finishedAt! <= page1.jobs[19].finishedAt!);
    const seen = new Set([...page1.jobs, ...page2.jobs].map((j) => j.id));
    assert.equal(seen.size, 40);
    await assert.rejects(() => listJobs(db.sql, { scope: 'recent', before: 'garbage' }), (e: { statusCode?: number }) => e.statusCode === 400);
    const topic2 = await listJobs(db.sql, { scope: 'recent', topicId: 2 });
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
