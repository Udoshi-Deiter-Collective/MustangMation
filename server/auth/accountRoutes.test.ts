import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import express from 'express';
import type { AccountSession, McpTokenCreated, McpTokenSummary } from '../../src/types/auth';
import { setSqlForTests } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { correlationMiddleware, rebindRequestContext } from '../requestContext';
import { createTestUser, principalFor, withPrincipal } from '../testSupport/authHarness';
import { SERVICE_PRINCIPAL, type Principal } from './context';
import { registerAccountRoutes, resetAccountLimitsForTests } from './accountRoutes';
import { inspectLink, issueLink } from './oneTimeLinks';
import { verifyPassword } from './passwords';
import { createSession, resolveSessionToken } from './sessions';
import { findUserById } from './users';

let db: TestDatabase;
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base = '';
let currentPrincipal: Principal | null = null;

before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  app.use((req, res, next) => withPrincipal(currentPrincipal)(req, res, next));
  registerAccountRoutes(app);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  setSqlForTests(null);
  await db.drop();
});

beforeEach(() => {
  resetAccountLimitsForTests();
  currentPrincipal = null;
});

function call(method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(base + route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function actor(opts: { password?: string | null } = {}) {
  const { user, password } = await createTestUser(db.sql, opts);
  const { token, session } = await createSession(db.sql, { userId: user.id, method: 'password', userAgent: 'Chrome/120 Linux' });
  return { user, password, token, session, principal: principalFor(user, session.id) };
}

const auditCount = async (action: string) =>
  (await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = ${action}`)[0].n;

test('every account route requires a user principal', async () => {
  for (const p of [null, SERVICE_PRINCIPAL]) {
    currentPrincipal = p;
    for (const [m, r] of [
      ['GET', '/api/account'],
      ['POST', '/api/account/password'],
      ['GET', '/api/account/sessions'],
      ['POST', '/api/account/sessions/revoke-others'],
      ['GET', '/api/account/tokens'],
      ['POST', '/api/account/tokens'],
      ['PUT', '/api/account/preferences'],
    ] as const) {
      const res = await call(m, r, m === 'GET' ? undefined : {});
      assert.equal(res.status, 401, `${m} ${r}`);
      assert.equal(((await res.json()) as { code: string }).code, 'SIGN_IN_REQUIRED');
    }
  }
});

test('GET /api/account returns the user and preferences', async () => {
  const a = await actor();
  currentPrincipal = a.principal;
  const body = (await (await call('GET', '/api/account')).json()) as { user: { id: string; signInMethods: { password: boolean } }; preferences: unknown };
  assert.equal(body.user.id, a.user.id);
  assert.equal(body.user.signInMethods.password, true);
  assert.deepEqual(body.preferences, { view: { activeTopicId: null, activeStage: null } });
});

test('password change: wrong current, weak new, success revokes other sessions only', async () => {
  const a = await actor();
  const other = await createSession(db.sql, { userId: a.user.id, method: 'password' });
  const pendingReset = await db.sql.begin((tx) => issueLink(tx, { userId: a.user.id, purpose: 'reset', createdBy: null }));
  currentPrincipal = a.principal;

  let res = await call('POST', '/api/account/password', { currentPassword: 'nope-nope-nope', newPassword: 'a-brand-new-passphrase-1' });
  assert.equal(res.status, 400);
  const wrong = (await res.json()) as { code: string; error: string };
  assert.equal(wrong.code, 'WRONG_CURRENT_PASSWORD');
  assert.equal(wrong.error, "Your current password isn't right.");

  res = await call('POST', '/api/account/password', { currentPassword: a.password, newPassword: 'short' });
  assert.equal(res.status, 400);
  const weak = (await res.json()) as { code: string; error: string };
  assert.equal(weak.code, 'PASSWORD_TOO_SHORT');
  assert.equal(weak.error, 'Use at least 12 characters.');

  res = await call('POST', '/api/account/password', { currentPassword: a.password, newPassword: 'a-brand-new-passphrase-1' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { revokedSessions: 1 });
  const fresh = await findUserById(db.sql, a.user.id);
  assert.equal(await verifyPassword('a-brand-new-passphrase-1', fresh!.passwordHash), true);
  assert.equal(await verifyPassword(a.password!, fresh!.passwordHash), false);
  assert.equal((await resolveSessionToken(db.sql, a.token)).ok, true);
  assert.equal((await resolveSessionToken(db.sql, other.token)).ok, false);
  assert.ok((await auditCount('user.password_changed')) >= 1);
  // WR-A01: an outstanding reset link cannot undo the password the owner just chose.
  assert.deepEqual(await inspectLink(db.sql, pendingReset.token), { state: 'invalid' });
});

test('password change throttles the 9th wrong attempt', async () => {
  const a = await actor();
  currentPrincipal = a.principal;
  for (let i = 0; i < 8; i += 1) {
    const res = await call('POST', '/api/account/password', { currentPassword: 'wrong-wrong-wrong', newPassword: 'a-brand-new-passphrase-1' });
    assert.equal(res.status, 400);
  }
  const res = await call('POST', '/api/account/password', { currentPassword: 'wrong-wrong-wrong', newPassword: 'a-brand-new-passphrase-1' });
  assert.equal(res.status, 429);
  assert.equal(((await res.json()) as { code: string }).code, 'RATE_LIMITED');
});

test('password change for an SSO-only user is a 409 without a code', async () => {
  const a = await actor({ password: null });
  currentPrincipal = a.principal;
  const res = await call('POST', '/api/account/password', { currentPassword: 'x', newPassword: 'a-brand-new-passphrase-1' });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { error: string; code?: string };
  assert.equal(body.error, "Your account signs in with Authentik, so there's no studio password to change.");
  assert.equal(body.code, undefined);
});

test('sessions: lists only own, current first; IDOR returns 404 and leaves the session valid', async () => {
  const a = await actor();
  const b = await actor();
  const second = await createSession(db.sql, { userId: a.user.id, method: 'password' });
  currentPrincipal = a.principal;
  const list = (await (await call('GET', '/api/account/sessions')).json()) as AccountSession[];
  assert.equal(list.length, 2);
  assert.equal(list[0].current, true);
  assert.equal(list.some((s) => s.id === b.session.id), false);

  const idor = await call('DELETE', `/api/account/sessions/${b.session.id}`);
  assert.equal(idor.status, 404);
  assert.equal(((await idor.json()) as { error: string }).error, 'Session not found.');
  assert.equal((await resolveSessionToken(db.sql, b.token)).ok, true);
  assert.equal((await call('DELETE', '/api/account/sessions/not-a-uuid')).status, 404);
  assert.equal((await call('DELETE', '/api/account/sessions/00000000-0000-4000-8000-000000000000')).status, 404);

  assert.equal((await call('DELETE', `/api/account/sessions/${second.session.id}`)).status, 204);
  assert.equal((await resolveSessionToken(db.sql, second.token)).ok, false);
  assert.ok((await auditCount('session.revoked')) >= 1);

  const cur = await call('DELETE', `/api/account/sessions/${a.session.id}`);
  assert.equal(cur.status, 204);
  assert.match(cur.headers.get('set-cookie') ?? '', /mm_session=;/);
});

test('revoke-others keeps the current session', async () => {
  const a = await actor();
  const s2 = await createSession(db.sql, { userId: a.user.id, method: 'password' });
  await createSession(db.sql, { userId: a.user.id, method: 'password' });
  currentPrincipal = a.principal;
  const res = await call('POST', '/api/account/sessions/revoke-others');
  assert.deepEqual(await res.json(), { revoked: 2 });
  assert.equal((await resolveSessionToken(db.sql, a.token)).ok, true);
  assert.equal((await resolveSessionToken(db.sql, s2.token)).ok, false);
});

test('tokens: create shows secret once, list hides it, audit carries no secret, IDOR 404', async () => {
  const a = await actor();
  const b = await actor();
  currentPrincipal = a.principal;
  const res = await call('POST', '/api/account/tokens', { name: 'Desktop' });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const created = (await res.json()) as McpTokenCreated;
  assert.ok(created.secret.length > 20);

  const listRes = await call('GET', '/api/account/tokens');
  const listText = await listRes.text();
  assert.equal(listText.includes(created.secret), false);
  assert.equal((JSON.parse(listText) as McpTokenSummary[]).length, 1);

  const [ev] = await db.sql<{ target_label: string; details: unknown }[]>`
    select target_label, details from studio.audit_events where action = 'token.created' and actor_user_id = ${a.user.id}`;
  assert.equal(ev.target_label, 'Desktop');
  const dump = JSON.stringify(ev);
  assert.equal(dump.includes(created.secret), false);
  assert.equal(dump.includes(created.token.prefix), false);

  for (const body of [{ name: '  ' }, { name: 'n'.repeat(61) }, { name: 'n'.repeat(201) }, { label: 'x' }]) {
    const bad = await call('POST', '/api/account/tokens', body);
    assert.equal(bad.status, 400, JSON.stringify(body).slice(0, 40));
    assert.equal(((await bad.json()) as { code: string }).code, 'INVALID_TOKEN_NAME');
  }
  const dup = await call('POST', '/api/account/tokens', { name: 'desktop' });
  assert.equal(dup.status, 409);
  assert.equal(((await dup.json()) as { code: string }).code, 'DUPLICATE_TOKEN_NAME');

  currentPrincipal = b.principal;
  const idor = await call('DELETE', `/api/account/tokens/${created.token.id}`);
  assert.equal(idor.status, 404);
  assert.equal(((await idor.json()) as { error: string }).error, 'Token not found.');
  assert.equal(((await (await call('GET', '/api/account/tokens')).json()) as unknown[]).length, 0);

  currentPrincipal = a.principal;
  assert.equal((await call('DELETE', `/api/account/tokens/${created.token.id}`)).status, 204);
  assert.equal(((await (await call('GET', '/api/account/tokens')).json()) as unknown[]).length, 0);
  assert.equal(await auditCount('token.revoked'), 1);
});

test('preferences: save echoes, invalid is 400', async () => {
  const a = await actor();
  currentPrincipal = a.principal;
  const view = { view: { activeTopicId: 3, activeStage: 2 } };
  const res = await call('PUT', '/api/account/preferences', view);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), view);
  assert.deepEqual(((await (await call('GET', '/api/account')).json()) as { preferences: unknown }).preferences, view);
  assert.equal((await call('PUT', '/api/account/preferences', { view: { activeTopicId: 'x' } })).status, 400);
});
