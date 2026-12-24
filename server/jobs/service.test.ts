import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { JobKind } from '../../src/types/jobs';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import type { Sql } from '../db/pool';
import { createTestUser } from '../testSupport/authHarness';
import { jobConfig } from './config';
import { jobError } from './errors';
import { getJobById } from './repository';
import { setCurrentJobRuntime, type JobRuntime } from './runtime';
import { createJobService } from './service';
import type { JobHandler, JobHandlerRegistry, JobPrincipal, PreparedJob } from './types';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

interface Fake {
  handlers: JobHandlerRegistry;
  reuse: { value: boolean };
  renderOpts: unknown[];
  stale: { value: boolean };
  paid: { value: boolean };
}

function fakes(): Fake {
  const reuse = { value: false };
  const stale = { value: false };
  const paid = { value: false };
  const renderOpts: unknown[] = [];
  const make = (kind: JobKind): JobHandler & { prepare: (...a: unknown[]) => Promise<PreparedJob> } => ({
    kind,
    async prepare(...args: unknown[]): Promise<PreparedJob> {
      const input = args[0] as { topicId: number };
      if (kind === 'render') {
        renderOpts.push(args[2]);
        if (stale.value && !args[2]) throw jobError(409, 'NARRATION_STALE', 'Narration changed.', { changedScenes: [2] });
      }
      return {
        topicId: input.topicId, topicCode: '013', sceneNumber: null, fingerprintInputs: { kind, t: input.topicId, p: args[2] ? 'after' : 'now' },
        serialKey: `k:${kind}`, paid: kind === 'tts' && paid.value, provider: kind === 'tts' ? 'gemini' : null, params: {}, steps: ['queued'],
      };
    },
    async reuseSucceeded() {
      return reuse.value;
    },
    async run() {
      throw new Error('not run');
    },
  });
  return { handlers: { render: make('render'), tts: make('tts'), scene_clip: make('scene_clip') } as JobHandlerRegistry, reuse, renderOpts, stale, paid };
}

async function setup() {
  const db = await createTestDatabase();
  const a = (await createTestUser(db.sql, { displayName: 'Ana' })).user;
  const b = (await createTestUser(db.sql, { displayName: 'Bea' })).user;
  const adm = (await createTestUser(db.sql, { role: 'admin', displayName: 'Root' })).user;
  const pr = (id: string, label: string, role: 'admin' | 'editor'): JobPrincipal => ({ userId: id, label, role, via: 'ui' });
  const f = fakes();
  const service = createJobService({ sql: db.sql, handlers: f.handlers, config: jobConfig({}) });
  return { db, f, service, A: pr(a.id, 'Ana', 'editor'), B: pr(b.id, 'Bea', 'editor'), ADMIN: pr(adm.id, 'Root', 'admin') };
}

const auditCount = async (sql: Sql, action: string): Promise<number> =>
  (await sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = ${action}`)[0].n;

async function expectError(p: Promise<unknown>, status: number, code: string, message?: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => {
    const err = e as { statusCode: number; code: string; message: string };
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    if (message) assert.equal(err.message, message);
    return true;
  });
}

test('submit: 10 concurrent identical submissions create one job', async () => {
  const { db, service, A } = await setup();
  try {
    const rs = await Promise.all(Array.from({ length: 10 }, () => service.submit({ kind: 'render', topicId: 1 }, A)));
    assert.equal(new Set(rs.map((r) => r.job.id)).size, 1);
    assert.equal(rs.filter((r) => r.deduplicated === 'running').length, 9);
  } finally {
    await db.drop();
  }
});

test('submit: succeeded result is reused; New take creates a new audited job', async () => {
  const { db, service, f, A } = await setup();
  try {
    const first = await service.submit({ kind: 'render', topicId: 1 }, A);
    await db.sql`update studio.jobs set state = 'succeeded', finished_at = now() where id = ${first.job.id}`;
    f.reuse.value = true;
    const again = await service.submit({ kind: 'render', topicId: 1 }, A);
    assert.equal(again.deduplicated, 'succeeded');
    assert.equal(again.job.id, first.job.id);
    const take = await service.submit({ kind: 'render', topicId: 1, force: true }, A);
    assert.notEqual(take.job.id, first.job.id);
    assert.equal(take.job.forced, true);
    assert.equal(take.deduplicated, null);
    assert.equal(await auditCount(db.sql, 'job.new_take'), 1);
    const [row] = await db.sql<{ details: { kind: string; jobId: string }; actor_user_id: string }[]>`select details, actor_user_id from studio.audit_events where action = 'job.new_take'`;
    assert.equal(row.details.jobId, take.job.id);
    assert.equal(row.actor_user_id, A.userId);
    // Forced while one is running returns the running job and writes no new audit row.
    const running = await service.submit({ kind: 'render', topicId: 1, force: true }, A);
    assert.equal(running.job.id, take.job.id);
    assert.equal(running.deduplicated, 'running');
    assert.equal(await auditCount(db.sql, 'job.new_take'), 1);
  } finally {
    await db.drop();
  }
});

test('submit: voiceover then render creates two linked jobs', async () => {
  const { db, service, f, A } = await setup();
  try {
    const r = await service.submit({ kind: 'tts', topicId: 1, then: 'render' }, A);
    assert.equal(r.job.kind, 'tts');
    assert.equal(r.chained?.kind, 'render');
    assert.equal(r.chained?.dependsOn, r.job.id);
    assert.equal(r.chained?.step, 'waiting_dependency');
    const opts = f.renderOpts.at(-1) as { afterVoiceover: { fingerprint: string } };
    const tts = await getJobById(db.sql, r.job.id);
    assert.equal(opts.afterVoiceover.fingerprint, tts?.fingerprint);
  } finally {
    await db.drop();
  }
});

test('submit: voiceover then render validates the render before queueing the paid voiceover (WR-06)', async () => {
  const { db, service, f, A } = await setup();
  try {
    f.paid.value = true;
    const render = f.handlers.render as JobHandler;
    const original = render.prepare;
    render.prepare = () => Promise.reject(jobError(400, 'VALIDATION', 'Approve a storyboard before rendering a master.'));
    await expectError(service.submit({ kind: 'tts', topicId: 1, then: 'render' }, A), 400, 'VALIDATION', 'Approve a storyboard before rendering a master.');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.jobs`;
    assert.equal(n, 0, 'no paid voiceover job was queued');
    render.prepare = original;
  } finally {
    await db.drop();
  }
});

test('submit: voiceover then render on an already-current voiceover renders it directly', async () => {
  const { db, service, f, A } = await setup();
  try {
    const first = await service.submit({ kind: 'tts', topicId: 1 }, A);
    await db.sql`update studio.jobs set state = 'succeeded', finished_at = now() where id = ${first.job.id}`;
    f.reuse.value = true;
    const r = await service.submit({ kind: 'tts', topicId: 1, then: 'render' }, A);
    assert.equal(r.deduplicated, 'succeeded');
    assert.equal(r.chained?.dependsOn, null);
    assert.equal(f.renderOpts.at(-1), undefined, 'the render is prepared against the current voiceover');
  } finally {
    await db.drop();
  }
});

test('submit: stale narration propagates and queues nothing; bad input is rejected', async () => {
  const { db, service, f, A } = await setup();
  try {
    f.stale.value = true;
    await assert.rejects(service.submit({ kind: 'render', topicId: 1 }, A), (e: unknown) => {
      const err = e as { statusCode: number; code: string; details?: { changedScenes: number[] } };
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, 'NARRATION_STALE');
      assert.deepEqual(err.details?.changedScenes, [2]);
      return true;
    });
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.jobs`;
    assert.equal(n, 0);
    await expectError(service.submit({ kind: 'nope', topicId: 1 }, A), 400, 'VALIDATION', 'Choose a job kind: render, tts, scene_clip or video.');
    await expectError(service.submit({ kind: 'render', topicId: 1.5 }, A), 400, 'VALIDATION', 'Choose a valid topic.');
  } finally {
    await db.drop();
  }
});

test('cancel: ownership, audit, finished and unknown jobs', async () => {
  const { db, service, A, B, ADMIN } = await setup();
  try {
    const j = await service.submit({ kind: 'render', topicId: 1 }, A);
    await expectError(service.cancel(j.job.id, B), 403, 'JOB_CANCEL_FORBIDDEN', 'Only the person who started this job or an admin can cancel it.');
    assert.equal(await auditCount(db.sql, 'job.cancelled'), 0);
    const res = await service.cancel(j.job.id, A);
    assert.equal(res.effect, 'cancelled_queued');
    assert.equal(res.job.state, 'cancelled');
    assert.deepEqual(res.job.cancelledBy, { userId: A.userId, label: 'Ana' });
    assert.equal(await auditCount(db.sql, 'job.cancelled'), 1);
    await expectError(service.cancel(j.job.id, A), 409, 'JOB_ALREADY_FINISHED', 'This job already finished, so there was nothing to cancel.');
    const k = await service.submit({ kind: 'render', topicId: 2 }, A);
    const byAdmin = await service.cancel(k.job.id, ADMIN);
    assert.equal(byAdmin.job.cancelledBy?.label, 'Root');
    await expectError(service.cancel('22222222-2222-2222-2222-222222222222', A), 404, 'JOB_NOT_FOUND', 'This job no longer exists.');
  } finally {
    await db.drop();
  }
});

test('cancel: running job requests cancellation and signals the local runtime', async () => {
  const { db, service, A } = await setup();
  const cancelled: string[] = [];
  setCurrentJobRuntime({ kick() {}, cancelLocal: (id: string) => (cancelled.push(id), true) } as unknown as JobRuntime);
  try {
    const j = await service.submit({ kind: 'render', topicId: 1 }, A);
    await db.sql`update studio.jobs set state = 'running', locked_by = gen_random_uuid(), locked_until = now() + interval '1 minute' where id = ${j.job.id}`;
    const res = await service.cancel(j.job.id, A);
    assert.equal(res.effect, 'requested');
    assert.equal(res.job.cancelRequested, true);
    assert.deepEqual(cancelled, [j.job.id]);
  } finally {
    setCurrentJobRuntime(null);
    await db.drop();
  }
});

test('retry: only failed or interrupted; paid interrupted needs confirmation and is audited', async () => {
  const { db, service, f, A, B } = await setup();
  try {
    f.paid.value = true;
    const j = await service.submit({ kind: 'tts', topicId: 1 }, A);
    await db.sql`update studio.jobs set state = 'succeeded', finished_at = now() where id = ${j.job.id}`;
    await expectError(service.retry(j.job.id, B, {}), 409, 'JOB_NOT_RETRYABLE', 'Only failed or interrupted jobs can be retried.');
    await db.sql`update studio.jobs set state = 'interrupted' where id = ${j.job.id}`;
    await expectError(
      service.retry(j.job.id, B, {}), 409, 'JOB_RETRY_CONFIRM_REQUIRED',
      'Retrying could charge twice because the provider may already have started this work. Confirm to retry.',
    );
    const r = await service.retry(j.job.id, B, { confirmPaid: true });
    assert.notEqual(r.job.id, j.job.id);
    assert.equal(r.job.state, 'queued');
    assert.equal(r.job.createdBy.userId, B.userId);
    assert.equal(await auditCount(db.sql, 'job.retried'), 1);
    // An identical active job is returned, never duplicated.
    const again = await service.retry(j.job.id, B, { confirmPaid: true });
    assert.equal(again.job.id, r.job.id);
    assert.equal(again.deduplicated, 'running');
  } finally {
    await db.drop();
  }
});

test('retry: a failed paid job that already spent needs confirmation and is audited (WR-05)', async () => {
  const { db, service, f, A, B } = await setup();
  try {
    f.paid.value = true;
    const j = await service.submit({ kind: 'tts', topicId: 1 }, A);
    // The paid call returned (spent_at), then saving the audio failed.
    await db.sql`update studio.jobs set state = 'failed', spent_at = now(), finished_at = now() where id = ${j.job.id}`;
    await expectError(service.retry(j.job.id, B, {}), 409, 'JOB_RETRY_CONFIRM_REQUIRED');
    assert.equal(await auditCount(db.sql, 'job.retried'), 0);
    const r = await service.retry(j.job.id, B, { confirmPaid: true });
    assert.notEqual(r.job.id, j.job.id);
    assert.equal(await auditCount(db.sql, 'job.retried'), 1);

    // A task whose result was already downloaded is not resumed, so retrying submits (and pays) again.
    const k = await service.submit({ kind: 'tts', topicId: 2 }, A);
    const [{ id: versionId }] = await db.sql<{ id: string }[]>`
      insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label)
      values ('013', 'voiceover', 1, 'VID_013_voiceover_v1.wav', 'active', 'Test') returning id`;
    await db.sql`update studio.jobs set state = 'failed', provider_task_id = 'task-7', artifact_version_id = ${versionId}, spent_at = now(),
      finished_at = now() where id = ${k.job.id}`;
    await expectError(service.retry(k.job.id, B, {}), 409, 'JOB_RETRY_CONFIRM_REQUIRED');

    // A free job that recorded spend (a finished local master) never asks.
    f.paid.value = false;
    const free = await service.submit({ kind: 'render', topicId: 3 }, A);
    await db.sql`update studio.jobs set state = 'failed', spent_at = now(), finished_at = now() where id = ${free.job.id}`;
    const ok = await service.retry(free.job.id, B, {});
    assert.equal(ok.job.state, 'queued');
    assert.equal(await auditCount(db.sql, 'job.retried'), 1);
  } finally {
    await db.drop();
  }
});

test('retry: failed job with a provider task resumes it without confirmation or audit', async () => {
  const { db, service, f, A, B } = await setup();
  try {
    f.paid.value = true;
    const j = await service.submit({ kind: 'tts', topicId: 1 }, A);
    await db.sql`update studio.jobs set state = 'failed', provider_task_id = 'task-9', spent_at = now(), finished_at = now() where id = ${j.job.id}`;
    const r = await service.retry(j.job.id, B, {});
    const created = await getJobById(db.sql, r.job.id);
    assert.equal(created?.providerTaskId, 'task-9');
    assert.ok(created?.spentAt);
    assert.equal(await auditCount(db.sql, 'job.retried'), 0);
  } finally {
    await db.drop();
  }
});

test('list fills queue positions; get and wait behave', async () => {
  const { db, service, A } = await setup();
  try {
    const one = await service.submit({ kind: 'render', topicId: 1 }, A);
    const two = await service.submit({ kind: 'render', topicId: 2 }, A);
    const list = await service.list(A);
    assert.deepEqual(list.active.map((j) => [j.id, j.queuePosition]), [[one.job.id, 1], [two.job.id, 2]]);
    await expectError(service.get('22222222-2222-2222-2222-222222222222', A), 404, 'JOB_NOT_FOUND');

    const t0 = Date.now();
    const still = await service.wait(one.job.id, 200, A);
    assert.equal(still.state, 'queued');
    assert.ok(Date.now() - t0 >= 150);

    setTimeout(() => {
      // postgres.js queries are lazy; .then() executes it.
      void db.sql`update studio.jobs set state = 'succeeded', finished_at = now() where id = ${two.job.id}`.then(() => undefined);
    }, 50);
    const t1 = Date.now();
    const done = await service.wait(two.job.id, 2000, A);
    assert.equal(done.state, 'succeeded');
    assert.ok(Date.now() - t1 < 1000);
  } finally {
    await db.drop();
  }
});
