import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import express from 'express';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { IdempotencyInProgressError, idempotent, runIdempotentTool } from './idempotency';
import { markIdempotencySpent } from './idempotencySpend';
import { correlationMiddleware } from './requestContext';

let db: TestDatabase;
let server: http.Server;
let port = 0;
const calls: Record<string, number> = {};
const bump = (name: string): number => (calls[name] = (calls[name] ?? 0) + 1);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const HEARTBEAT = { lockSeconds: 1, heartbeatMs: 300 };

before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.post('/plain', idempotent('test.plain'), (req, res) => {
    res.json({ n: bump('plain'), echo: req.body });
  });
  app.post('/status/:code', idempotent('test.status'), (req, res) => {
    bump('status' + req.params.code);
    res.status(Number(req.params.code)).json({ error: 'x', n: calls['status' + req.params.code] });
  });
  app.post('/compact', idempotent('test.compact', {
    compact: (body) => ({ ref: (body as { audio: string }).audio.length }),
    expand: (stored) => ({ audio: 'a'.repeat((stored as { ref: number }).ref) }),
  }), (_req, res) => {
    bump('compact');
    res.json({ audio: 'aaaa' });
  });
  app.post('/slow', idempotent('test.slow', { settings: HEARTBEAT }), async (_req, res) => {
    bump('slow');
    await sleep(2500);
    res.json({ done: true });
  });
  app.post('/hold', idempotent('test.hold', { settings: HEARTBEAT }), async (_req, res) => {
    bump('hold');
    await sleep(200);
    res.json({ done: true });
  });
  app.post('/abortable', idempotent('test.abortable', { settings: HEARTBEAT }), async (_req, res) => {
    const n = bump('abortable');
    await sleep(700);
    res.json({ done: true, n });
  });
  app.post('/spent-then-503', idempotent('test.spent'), async (_req, res) => {
    const n = bump('spent');
    await sleep(10);
    markIdempotencySpent();
    await sleep(10);
    res.status(503).json({ error: 'database blip after the provider was paid', retryable: true, n });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  server.close();
  setSqlForTests(null);
  await db.drop();
  assert.equal(await databaseExists(db.name), false);
});

async function post(path: string, body: unknown, key?: string) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, replayed: res.headers.get('Idempotent-Replayed'), json: (await res.json()) as Record<string, unknown> };
}

test('requests without a key always run the handler', async () => {
  await post('/plain', { a: 1 });
  await post('/plain', { a: 1 });
  assert.equal(calls.plain, 2);
});

test('malformed keys are rejected with 400', async () => {
  for (const key of ['short', 'has spaces in it']) {
    const r = await post('/plain', {}, key);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'The Idempotency-Key header must be 8–128 letters, digits, dot, underscore, colon or dash.');
    assert.equal(r.json.code, 'IDEMPOTENCY_KEY_INVALID');
    assert.ok(r.json.correlationId);
  }
});

test('SEC-02-01: a body too deep to hash is refused with JSON 400 and the process keeps serving', async () => {
  const before = calls.plain ?? 0;
  const res = await fetch(`http://127.0.0.1:${port}/plain`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': 'deep-body-00001' },
    body: '['.repeat(5_000) + ']'.repeat(5_000),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.code, 'JSON_TOO_DEEP');
  assert.ok(body.correlationId);
  assert.equal(calls.plain ?? 0, before, 'the handler must not run');
  const ok = await post('/plain', { a: 'still serving' }, 'deep-body-00002');
  assert.equal(ok.status, 200);
});

test('same key and body replays the original without re-running', async () => {
  const before = calls.plain ?? 0;
  const first = await post('/plain', { a: 2 }, 'replay-key-0001');
  await sleep(100);
  const second = await post('/plain', { a: 2 }, 'replay-key-0001');
  assert.equal(calls.plain, before + 1);
  assert.equal(second.status, first.status);
  assert.equal(second.json.n, first.json.n);
  assert.equal(second.replayed, 'true');
  assert.equal(first.replayed, null);
});

test('same key with a different body is 422', async () => {
  await post('/plain', { a: 3 }, 'reuse-key-00001');
  await sleep(100);
  const r = await post('/plain', { a: 4 }, 'reuse-key-00001');
  assert.equal(r.status, 422);
  assert.equal(r.json.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(r.json.error, 'This Idempotency-Key was already used for a different request.');
  assert.ok(r.json.correlationId);
});

test('concurrent same-key request gets 409 retryable', async () => {
  const first = post('/hold', {}, 'hold-key-000001');
  await sleep(80);
  const second = await post('/hold', {}, 'hold-key-000001');
  assert.equal(second.status, 409);
  assert.equal(second.json.code, 'IDEMPOTENCY_IN_PROGRESS');
  assert.equal(second.json.retryable, true);
  assert.ok(second.json.correlationId);
  await first;
  assert.equal(calls.hold, 1);
});

test('transient failures release the key; 409 and 4xx are stored', async () => {
  for (const code of [500, 503, 429]) {
    await post(`/status/${code}`, {}, `transient-key-${code}`);
    await sleep(100);
    const again = await post(`/status/${code}`, {}, `transient-key-${code}`);
    assert.equal(again.replayed, null);
    assert.equal(calls['status' + code], 2, `status ${code} should re-run`);
  }
  for (const code of [409, 400]) {
    const first = await post(`/status/${code}`, {}, `stored-key-${code}-aa`);
    await sleep(100);
    const again = await post(`/status/${code}`, {}, `stored-key-${code}-aa`);
    assert.equal(again.replayed, 'true');
    assert.equal(again.status, code);
    assert.equal(again.json.n, first.json.n);
    assert.equal(calls['status' + code], 1);
  }
});

test('a 5xx after the paid step is stored (not released) and marked not retryable', async () => {
  const first = await post('/spent-then-503', {}, 'spent-key-00001');
  assert.equal(first.status, 503);
  assert.equal(first.json.retryable, false);
  const again = await post('/spent-then-503', {}, 'spent-key-00001');
  assert.equal(again.status, 503);
  assert.equal(again.replayed, 'true');
  assert.equal(again.json.n, 1);
  assert.equal(again.json.retryable, false);
  assert.equal(calls.spent, 1);
});

test('compact and expand hooks round-trip large bodies', async () => {
  const first = await post('/compact', {}, 'compact-key-0001');
  await sleep(100);
  const [row] = await db.sql`select response_body from studio.idempotency_keys where key = 'compact-key-0001'`;
  assert.deepEqual(row.response_body, { ref: 4 });
  const again = await post('/compact', {}, 'compact-key-0001');
  assert.equal(calls.compact, 1);
  assert.deepEqual(again.json, first.json);
  assert.equal(again.replayed, 'true');
});

test('heartbeat keeps a long handler locked, then stops after the response', async () => {
  const first = post('/slow', {}, 'slow-key-000001');
  await sleep(1500);
  const second = await post('/slow', {}, 'slow-key-000001');
  assert.equal(second.status, 409);
  assert.equal(second.json.code, 'IDEMPOTENCY_IN_PROGRESS');
  assert.equal((await first).status, 200);
  assert.equal(calls.slow, 1);
  await sleep(100);
  const third = await post('/slow', {}, 'slow-key-000001');
  assert.equal(third.replayed, 'true');
  assert.equal(calls.slow, 1);
  const [a] = await db.sql`select locked_until from studio.idempotency_keys where key = 'slow-key-000001'`;
  await sleep(700);
  const [b] = await db.sql`select locked_until from studio.idempotency_keys where key = 'slow-key-000001'`;
  assert.equal(String(a.locked_until), String(b.locked_until));
});

test('a client abort keeps the key and stores the result; the same-key retry never re-runs the handler', async () => {
  const key = 'abort-key-00001';
  const controller = new AbortController();
  const aborted = fetch(`http://127.0.0.1:${port}/abortable`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
    body: '{}',
    signal: controller.signal,
  }).then(() => 'completed', () => 'aborted');
  await sleep(200);
  controller.abort();
  assert.equal(await aborted, 'aborted');
  await sleep(100);
  const during = await post('/abortable', {}, key);
  assert.equal(during.status, 409, 'the handler is still running, so the key must stay locked');
  assert.equal(during.json.code, 'IDEMPOTENCY_IN_PROGRESS');
  await sleep(1000);
  const retry = await post('/abortable', {}, key);
  assert.equal(retry.status, 200);
  assert.equal(retry.replayed, 'true');
  assert.deepEqual(retry.json, { done: true, n: 1 });
  assert.equal(calls.abortable, 1);
});

test('the outcome is stored before the response is sent', async () => {
  await post('/plain', { stored: 'first' }, 'stored-first-0001');
  const [row] = await db.sql`select state from studio.idempotency_keys where key = 'stored-first-0001'`;
  assert.equal(row.state, 'completed');
});

test('runIdempotentTool replays, skips without key, and rejects mismatch', async () => {
  let runs = 0;
  const fn = async () => ({ id: ++runs });
  const args = { topic: 'x', idempotencyKey: 'tool-key-000001' };
  const a = await runIdempotentTool('mcp.generate_script', args.idempotencyKey, args, fn);
  const b = await runIdempotentTool('mcp.generate_script', args.idempotencyKey, args, fn);
  assert.deepEqual(a, b);
  assert.equal(runs, 1);
  await runIdempotentTool('mcp.generate_script', undefined, {}, fn);
  await runIdempotentTool('mcp.generate_script', undefined, {}, fn);
  assert.equal(runs, 3);
  await assert.rejects(
    runIdempotentTool('mcp.generate_script', args.idempotencyKey, { topic: 'y' }, fn),
    (err: Error & { statusCode?: number }) => err.statusCode === 422,
  );
  await assert.rejects(runIdempotentTool('mcp.x', 'bad', {}, fn),
    (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 400 && err.code === 'IDEMPOTENCY_KEY_INVALID');
});

test('runIdempotentTool keeps long tools locked and replays stored 4xx errors', async () => {
  let runs = 0;
  const slow = async () => {
    runs += 1;
    await sleep(2500);
    return { ok: true };
  };
  const first = runIdempotentTool('mcp.slow', 'tool-slow-00001', {}, slow, { settings: HEARTBEAT });
  await sleep(1500);
  await assert.rejects(runIdempotentTool('mcp.slow', 'tool-slow-00001', {}, slow, { settings: HEARTBEAT }), IdempotencyInProgressError);
  await first;
  assert.equal(runs, 1);

  let fails = 0;
  const bad = async () => {
    fails += 1;
    throw Object.assign(new Error('nope'), { statusCode: 409 });
  };
  await assert.rejects(runIdempotentTool('mcp.bad', 'tool-bad-000001', {}, bad), { message: 'nope', statusCode: 409 });
  await assert.rejects(runIdempotentTool('mcp.bad', 'tool-bad-000001', {}, bad), { message: 'nope', statusCode: 409 });
  assert.equal(fails, 1);
  const transient = async () => {
    fails += 1;
    throw Object.assign(new Error('later'), { statusCode: 503 });
  };
  await assert.rejects(runIdempotentTool('mcp.t', 'tool-trans-0001', {}, transient));
  await assert.rejects(runIdempotentTool('mcp.t', 'tool-trans-0001', {}, transient));
  assert.equal(fails, 3);
});

test('runIdempotentTool stores a failure that happens after the paid step instead of releasing the key', async () => {
  let paid = 0;
  const paidThenFail = async () => {
    paid += 1;
    markIdempotencySpent();
    throw Object.assign(new Error('The studio database is unavailable. Try again shortly.'), { statusCode: 503 });
  };
  await assert.rejects(runIdempotentTool('mcp.paid', 'tool-paid-00001', {}, paidThenFail), { statusCode: 503, retryable: false });
  await assert.rejects(runIdempotentTool('mcp.paid', 'tool-paid-00001', {}, paidThenFail), { statusCode: 503, retryable: false });
  assert.equal(paid, 1);

  const paidThenRaw = async () => {
    paid += 1;
    markIdempotencySpent();
    throw new Error('ENOSPC /secret/path');
  };
  await assert.rejects(runIdempotentTool('mcp.paid', 'tool-paid-00002', {}, paidThenRaw), /ENOSPC/);
  await assert.rejects(runIdempotentTool('mcp.paid', 'tool-paid-00002', {}, paidThenRaw),
    (err: Error & { statusCode?: number }) => err.statusCode === 500 && !err.message.includes('/secret/path'));
  assert.equal(paid, 2);
});

test('runIdempotentTool releases EDIT_CONFLICT and soft failures so the same key can run again', async () => {
  let conflicts = 0;
  const conflict = async () => {
    conflicts += 1;
    markIdempotencySpent();
    throw Object.assign(new Error('changed by someone else'), { statusCode: 409, code: 'EDIT_CONFLICT' });
  };
  await assert.rejects(runIdempotentTool('mcp.c', 'tool-conflict-01', {}, conflict), { code: 'EDIT_CONFLICT' });
  await assert.rejects(runIdempotentTool('mcp.c', 'tool-conflict-01', {}, conflict), { code: 'EDIT_CONFLICT' });
  assert.equal(conflicts, 2);

  let soft = 0;
  const softFail = async () => ({ isError: soft++ === 0 });
  const store = (value: { isError: boolean }) => !value.isError;
  assert.deepEqual(await runIdempotentTool('mcp.s', 'tool-soft-00001', {}, softFail, { store }), { isError: true });
  assert.deepEqual(await runIdempotentTool('mcp.s', 'tool-soft-00001', {}, softFail, { store }), { isError: false });
  assert.deepEqual(await runIdempotentTool('mcp.s', 'tool-soft-00001', {}, softFail, { store }), { isError: false });
  assert.equal(soft, 2);
});
