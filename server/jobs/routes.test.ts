import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { JobKind } from '../../src/types/jobs';
import { setSqlForTests } from '../db/pool';
import { createTestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { correlationMiddleware } from '../requestContext';
import { createTestUser, principalFor, withPrincipal } from '../testSupport/authHarness';
import { jobConfig } from './config';
import { registerJobRoutes } from './routes';
import { createJobService } from './service';
import type { JobHandler, JobHandlerRegistry, PreparedJob } from './types';

function handlers(paid: boolean): JobHandlerRegistry {
  const make = (kind: JobKind): JobHandler => ({
    kind,
    async prepare(input): Promise<PreparedJob> {
      return {
        topicId: input.topicId, topicCode: '013', sceneNumber: null, fingerprintInputs: { kind, t: input.topicId },
        serialKey: `k:${kind}`, paid: kind === 'tts' && paid, provider: kind === 'tts' ? 'gemini' : null, params: {}, steps: ['queued'],
      };
    },
    async reuseSucceeded() {
      return false;
    },
    async run() {
      throw new Error('not run');
    },
  });
  return { render: make('render'), tts: make('tts'), scene_clip: make('scene_clip') } as JobHandlerRegistry;
}

async function withApp(run: (ctx: { base: (who: 'a' | 'b') => string; sql: Awaited<ReturnType<typeof createTestDatabase>>['sql'] }) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  const a = (await createTestUser(db.sql, { displayName: 'Ana' })).user;
  const b = (await createTestUser(db.sql, { displayName: 'Bea' })).user;
  const service = createJobService({ sql: db.sql, handlers: handlers(true), config: jobConfig({}) });
  const servers: ReturnType<express.Express['listen']>[] = [];
  const start = async (principalUser: typeof a | null): Promise<string> => {
    const app = express();
    app.use(correlationMiddleware);
    app.use(express.json());
    app.use(withPrincipal(principalUser ? principalFor(principalUser) : null));
    registerJobRoutes(app, { sql: db.sql, service });
    app.use(apiErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const [ba, bb] = [await start(a), await start(b)];
  try {
    await run({ base: (who) => (who === 'a' ? ba : bb), sql: db.sql });
  } finally {
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise((resolve) => s.close(resolve));
    }
    setSqlForTests(null);
    await db.drop();
  }
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('POST /api/jobs: 202, dedup on a new key, replay on the same key', async () => {
  await withApp(async ({ base }) => {
    const first = await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 }, { 'Idempotency-Key': 'job-key-0000001' });
    assert.equal(first.status, 202);
    const body = (await first.json()) as { job: { id: string }; deduplicated: string | null; chained: unknown };
    assert.equal(body.deduplicated, null);
    assert.equal(body.chained, null);
    const second = await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 }, { 'Idempotency-Key': 'job-key-0000002' });
    assert.equal(second.status, 202);
    const b2 = (await second.json()) as { job: { id: string }; deduplicated: string | null };
    assert.equal(b2.deduplicated, 'running');
    assert.equal(b2.job.id, body.job.id);
    const replay = await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 }, { 'Idempotency-Key': 'job-key-0000001' });
    assert.equal(replay.status, 202);
    assert.equal(((await replay.json()) as { job: { id: string } }).job.id, body.job.id);
  });
});

test('GET /api/jobs: list, topic filter, bad cursor; GET /api/jobs/:id: found, unknown, malformed', async () => {
  await withApp(async ({ base }) => {
    const created = (await (await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 })).json()) as { job: { id: string } };
    const list = await fetch(`${base('a')}/api/jobs`);
    assert.equal(list.status, 200);
    const l = (await list.json()) as { active: unknown[]; recent: unknown[]; olderCursor: string | null };
    assert.equal(l.active.length, 1);
    const other = (await (await fetch(`${base('a')}/api/jobs?topicId=14`)).json()) as { active: unknown[] };
    assert.equal(other.active.length, 0);
    const mine = (await (await fetch(`${base('a')}/api/jobs?topicId=13`)).json()) as { active: unknown[] };
    assert.equal(mine.active.length, 1);
    const bad = await fetch(`${base('a')}/api/jobs?before=zzz`);
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: string }).error, 'Invalid jobs cursor.');
    const one = await fetch(`${base('a')}/api/jobs/${created.job.id}`);
    assert.equal(one.status, 200);
    const missing = await fetch(`${base('a')}/api/jobs/00000000-0000-4000-8000-000000000000`);
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, 'JOB_NOT_FOUND');
    assert.equal((await fetch(`${base('a')}/api/jobs/not-a-uuid`)).status, 404);
  });
});

test('cancel: another editor is refused, the starter succeeds', async () => {
  await withApp(async ({ base }) => {
    const created = (await (await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 })).json()) as { job: { id: string } };
    const refused = await post(`${base('b')}/api/jobs/${created.job.id}/cancel`, {});
    assert.equal(refused.status, 403);
    const rb = (await refused.json()) as { code: string; error: string };
    assert.equal(rb.code, 'JOB_CANCEL_FORBIDDEN');
    assert.equal(rb.error, 'Only the person who started this job or an admin can cancel it.');
    const ok = await post(`${base('a')}/api/jobs/${created.job.id}/cancel`, {});
    assert.equal(ok.status, 200);
    const okb = (await ok.json()) as { job: { id: string }; effect: string };
    assert.equal(okb.job.id, created.job.id);
    assert.ok(okb.effect);
  });
});

test('retry: paid interrupted job needs confirmation, then 202', async () => {
  await withApp(async ({ base, sql }) => {
    const created = (await (await post(`${base('a')}/api/jobs`, { kind: 'tts', topicId: 13 })).json()) as { job: { id: string } };
    await sql`update studio.jobs set state = 'interrupted', finished_at = now() where id = ${created.job.id}`;
    const need = await post(`${base('a')}/api/jobs/${created.job.id}/retry`, {});
    assert.equal(need.status, 409);
    assert.equal(((await need.json()) as { code: string }).code, 'JOB_RETRY_CONFIRM_REQUIRED');
    const ok = await post(`${base('a')}/api/jobs/${created.job.id}/retry`, { confirmPaid: true });
    assert.equal(ok.status, 202);
  });
});

test('created_via follows the X-Studio-Request marker', async () => {
  await withApp(async ({ base }) => {
    const ui = (await (await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 }, { 'X-Studio-Request': '1' })).json()) as { job: { createdVia: string } };
    assert.equal(ui.job.createdVia, 'ui');
  });
  await withApp(async ({ base }) => {
    const api = (await (await post(`${base('a')}/api/jobs`, { kind: 'render', topicId: 13 })).json()) as { job: { createdVia: string } };
    assert.equal(api.job.createdVia, 'api');
  });
});
