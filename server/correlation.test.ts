import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import express from 'express';
import { resetLoginLimits } from './adminAuth';
import { registerAuthRoutes } from './auth/authRoutes';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { apiErrorHandler } from './errorHandler';
import { setLogDestination } from './logger';
import { correlationMiddleware, getCorrelationId, rebindRequestContext } from './requestContext';

let db: TestDatabase;
// The sign-in route reads the account table, so the 401 case runs against a scratch database.
before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
});
after(async () => {
  setSqlForTests(null);
  await db.drop();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function withApp(run: (base: string, lines: string[]) => Promise<void>) {
  const lines: string[] = [];
  setLogDestination({ write: (m) => { lines.push(m); } }, 'debug');
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  registerAuthRoutes(app, { oidc: () => ({ enabled: false, label: 'Authentik' }), usesDefaultLogin: () => false, devLoginEmail: () => null });
  app.post('/api/echo-context', (_req, res) => { res.json({ correlationId: getCorrelationId() }); });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  resetLoginLimits();
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, lines);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    setLogDestination('stdout');
  }
}

const headers = { 'Content-Type': 'application/json', 'X-Studio-Request': '1' };

test('401 carries a correlationId equal to the response header, plus a completion log line', async () => {
  await withApp(async (base, lines) => {
    const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong-password' }) });
    assert.equal(res.status, 401);
    const id = res.headers.get('x-correlation-id');
    assert.match(id ?? '', UUID);
    assert.equal((await res.json()).correlationId, id);
    await new Promise((r) => setTimeout(r, 20));
    const entry = lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'request completed' && l.correlationId === id);
    assert.ok(entry, lines.join('\n'));
    assert.equal(entry.route, 'POST /api/auth/login');
    assert.equal(entry.status, 401);
    assert.equal(typeof entry.durationMs, 'number');
    assert.equal(entry.user, null);
    assert.equal(entry.level, 'warn');
    for (const key of ['body', 'password', 'cookie']) assert.ok(!(key in entry), key);
    assert.ok(!lines.join('').includes('wrong-password'));
  });
});

test('inbound correlation headers are never echoed', async () => {
  await withApp(async (base) => {
    const res = await fetch(`${base}/api/auth/session`, { headers: { 'X-Correlation-Id': 'attacker-value', 'X-Request-Id': 'attacker-value' } });
    const id = res.headers.get('x-correlation-id');
    assert.notEqual(id, 'attacker-value');
    assert.match(id ?? '', UUID);
  });
});

test('2xx responses have the header but no correlationId in the body', async () => {
  await withApp(async (base) => {
    const res = await fetch(`${base}/api/auth/session`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('x-correlation-id') ?? '', UUID);
    assert.ok(!('correlationId' in await res.json()));
  });
});

test('context survives body parsing', async () => {
  await withApp(async (base) => {
    const res = await fetch(`${base}/api/echo-context`, { method: 'POST', headers, body: JSON.stringify({ a: 1 }) });
    assert.equal((await res.json()).correlationId, res.headers.get('x-correlation-id'));
  });
});

test('unknown /api routes return 404 JSON with a correlationId', async () => {
  await withApp(async (base) => {
    const res = await fetch(`${base}/api/nope`);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).correlationId, res.headers.get('x-correlation-id'));
  });
});
