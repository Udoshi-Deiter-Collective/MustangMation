import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import express from 'express';
import { sameOriginMutation } from '../adminAuth';
import { setSqlForTests, type Sql } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { setLogDestination } from '../logger';
import { correlationMiddleware, rebindRequestContext } from '../requestContext';
import { createTestUser } from '../testSupport/authHarness';
import { registerAuthRoutes, resetAuthLimitsForTests } from './authRoutes';
import { issueLink } from './oneTimeLinks';
import { authenticate, requireRole } from './sessionMiddleware';
import { disableUser, setUserRole } from './users';

let db: TestDatabase;
let sql: Sql;
let lines: string[] = [];
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base = '';

before(async () => {
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  setLogDestination({ write: (m) => { lines.push(m); } }, 'debug');
  const app = express();
  // Lets a test choose its client address with X-Forwarded-For; requests without the header keep 127.0.0.1.
  app.set('trust proxy', 'loopback');
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  app.use(authenticate);
  app.use('/api/auth', sameOriginMutation);
  registerAuthRoutes(app, { oidc: () => ({ enabled: false, label: 'Authentik' }), usesDefaultLogin: () => false, devLoginEmail: () => null });
  app.get('/api/probe/editor', requireRole('editor'), (_req, res) => { res.json({ ok: true }); });
  app.get('/api/probe/admin', requireRole('admin'), (_req, res) => { res.json({ ok: true }); });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  setLogDestination('stdout');
  setSqlForTests(null);
  await db.drop();
});

beforeEach(() => {
  resetAuthLimitsForTests();
  lines = [];
});

const STRONG = 'correct horse battery staple 42';

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cookie: string | null;
  setCookies: string[];
  headers: Headers;
}

async function call(path: string, opts: { method?: string; body?: unknown; cookie?: string | null; studio?: boolean; from?: string; expectUser?: string } = {}): Promise<Reply> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.expectUser !== undefined ? { 'X-Studio-User': opts.expectUser } : {}),
      ...(opts.from ? { 'X-Forwarded-For': opts.from } : {}),
      ...(opts.studio === false ? {} : { 'X-Studio-Request': '1' }),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const setCookies = res.headers.getSetCookie();
  const session = setCookies.find((c) => c.startsWith('mm_session=') && !/mm_session=;/.test(c));
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    cookie: session ? session.split(';')[0] : null,
    setCookies,
    headers: res.headers,
  };
}

const login = (email: string, password: string, cookie?: string | null) =>
  call('/api/auth/login', { body: { email, password }, cookie });

async function signedIn(role: 'editor' | 'admin' = 'editor') {
  const { user, password } = await createTestUser(sql, { role, password: STRONG });
  const res = await login(user.email, STRONG);
  assert.equal(res.status, 200);
  assert.ok(res.cookie);
  return { user, password: password as string, cookie: res.cookie as string };
}

async function issue(userId: string, purpose: 'invite' | 'reset') {
  return sql.begin((tx) => issueLink(tx, { userId, purpose, createdBy: null }));
}

test('session without cookie reports signed out with deployment flags', async () => {
  const res = await call('/api/auth/session');
  assert.deepEqual(res.body, {
    authenticated: false,
    user: null,
    oidc: { enabled: false, label: 'Authentik' },
    usesDefaultLogin: false,
    devLoginEmail: null,
    endedReason: null,
  });
});

test('login succeeds with case-insensitive email, sets hardened cookie, audits success', async () => {
  const { user } = await createTestUser(sql, { email: 'editor@example.test', password: STRONG });
  const res = await login('Editor@Example.test', STRONG);
  assert.equal(res.status, 200);
  assert.equal((res.body.user as { id: string }).id, user.id);
  const raw = res.setCookies.find((c) => c.startsWith('mm_session='));
  assert.match(raw ?? '', /^mm_session=[a-f0-9]{64}; .*HttpOnly/);
  assert.match(raw ?? '', /SameSite=Strict/);
  assert.match(raw ?? '', /Path=\//);
  const [row] = await sql<{ outcome: string; method: string }[]>`
    select outcome, method from studio.audit_events where action = 'auth.sign_in' and actor_user_id = ${user.id}`;
  assert.deepEqual(row, { outcome: 'success', method: 'password' });
  const session = await call('/api/auth/session', { cookie: res.cookie });
  assert.equal(session.body.authenticated, true);
  assert.equal((session.body.user as { role: string }).role, 'editor');
});

test('wrong password and unknown email get the identical 401; unknown email leaves no identifier in audit', async () => {
  const { user } = await createTestUser(sql, { password: STRONG });
  const wrong = await login(user.email, 'not the password at all');
  const unknown = await login('ghost-address@example.test', 'not the password at all');
  for (const r of [wrong, unknown]) {
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'INVALID_CREDENTIALS');
    assert.equal(r.body.error, "That email and password don't match. Check them and try again.");
  }
  const rows = await sql<{ target_id: string | null; text: string }[]>`
    select target_id, audit_events::text as text from studio.audit_events where action = 'auth.sign_in' and outcome = 'failure'`;
  assert.equal(rows.length, 2);
  assert.ok(rows.some((r) => r.target_id === user.id));
  assert.ok(rows.every((r) => !r.text.includes('ghost-address')));
  assert.ok(rows.filter((r) => r.target_id === null).length === 1);
});

test('disabled account is disclosed only after the correct password', async () => {
  const { user } = await createTestUser(sql, { status: 'disabled', password: STRONG });
  const good = await login(user.email, STRONG);
  assert.equal(good.status, 403);
  assert.equal(good.body.code, 'ACCOUNT_DISABLED');
  const bad = await login(user.email, 'definitely wrong password');
  assert.equal(bad.status, 401);
  assert.equal(bad.body.code, 'INVALID_CREDENTIALS');
});

test('invited account without a password gets the generic 401', async () => {
  const { user } = await createTestUser(sql, { status: 'invited', password: null });
  const res = await login(user.email, STRONG);
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'INVALID_CREDENTIALS');
});

test('9th failure from one client is rate limited with Retry-After', async () => {
  const { user } = await createTestUser(sql, { password: STRONG });
  for (let i = 0; i < 8; i += 1) assert.equal((await login(user.email, 'wrong password here')).status, 401);
  const res = await login(user.email, STRONG);
  assert.equal(res.status, 429);
  assert.equal(res.body.code, 'RATE_LIMITED');
  assert.equal(res.body.error, 'Too many sign-in attempts. Wait 15 minutes and try again.');
  assert.ok(((res.body.details as { retryAfterSeconds: number }).retryAfterSeconds) > 0);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
});

test('a tripped account counter answers like a wrong password, for known and unknown emails alike (WR-A02)', async () => {
  const { user } = await createTestUser(sql, { password: STRONG });
  const unknown = `nobody-${Date.now()}@example.test`;
  const attempt = (email: string, password: string, from: string) => call('/api/auth/login', { body: { email, password }, from });
  // 21 failures spread over three addresses stay under the per-client limit (8) but trip the account limit (20).
  for (const [n, email] of [user.email, unknown].entries()) {
    for (let i = 0; i < 21; i += 1) {
      const res = await attempt(email, 'wrong password here', `198.51.10${n}.${Math.floor(i / 7) + 1}`);
      assert.equal(res.status, 401, `${email} attempt ${i}`);
    }
  }
  for (const email of [user.email, unknown]) {
    const res = await attempt(email, 'wrong password here', '203.0.113.50');
    assert.equal(res.status, 401, `${email} after the account limit`);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    assert.equal(res.headers.get('retry-after'), null);
  }
  // The right password from an address that has been guessing is refused like a wrong one...
  const guesser = await attempt(user.email, STRONG, '198.51.100.2');
  assert.equal(guesser.status, 401);
  assert.equal(guesser.body.code, 'INVALID_CREDENTIALS');
  // ...but the owner, on an address with no recent failures, still gets in: the account cannot be locked out remotely.
  const owner = await attempt(user.email, STRONG, '203.0.113.99');
  assert.equal(owner.status, 200);
  assert.ok(owner.cookie);
});

test('login without X-Studio-Request is refused', async () => {
  const res = await call('/api/auth/login', { body: { email: 'a@b.test', password: 'x' }, studio: false });
  assert.equal(res.status, 403);
});

test('oversized password is treated as wrong', async () => {
  const { user } = await createTestUser(sql, { password: STRONG });
  const res = await login(user.email, STRONG + 'x'.repeat(2000));
  assert.equal(res.status, 401);
});

test('signing in revokes the session the browser presented and mints a fresh one', async () => {
  const first = await signedIn();
  const second = await login(first.user.email, first.password, first.cookie);
  assert.equal(second.status, 200);
  assert.notEqual(second.cookie, first.cookie);
  const [row] = await sql<{ revoked_reason: string | null }[]>`
    select s.revoked_reason from studio.sessions s where s.user_id = ${first.user.id} order by s.created_at asc limit 1`;
  assert.equal(row.revoked_reason, 'sign_in');
  const old = await call('/api/probe/editor', { cookie: first.cookie });
  assert.equal(old.status, 401);
  assert.equal(old.body.code, 'SESSION_ENDED');
});

test('logout revokes the session, clears the cookie, audits, and later requests are 401 SESSION_ENDED', async () => {
  const { user, cookie } = await signedIn();
  assert.equal((await call('/api/probe/editor', { cookie })).status, 200);
  const out = await call('/api/auth/logout', { method: 'POST', body: {}, cookie });
  assert.equal(out.status, 204);
  assert.ok(out.setCookies.some((c) => /^mm_session=;/.test(c)));
  const [row] = await sql<{ revoked_reason: string }[]>`select revoked_reason from studio.sessions where user_id = ${user.id}`;
  assert.equal(row.revoked_reason, 'sign_out');
  const [audit] = await sql<{ n: string }[]>`select count(*)::text as n from studio.audit_events where action = 'auth.sign_out' and actor_user_id = ${user.id}`;
  assert.equal(audit.n, '1');
  const [outRow] = await sql<{ method: string }[]>`select method from studio.audit_events where action = 'auth.sign_out' and actor_user_id = ${user.id}`;
  assert.equal(outRow.method, 'session');
  const after = await call('/api/probe/editor', { cookie });
  assert.equal(after.status, 401);
  assert.equal(after.body.code, 'SESSION_ENDED');
  const state = await call('/api/auth/session', { cookie });
  assert.equal(state.body.authenticated, false);
  assert.equal(state.body.endedReason, 'SESSION_ENDED');
  assert.ok(state.setCookies.some((c) => /^mm_session=;/.test(c)));
  // Idempotent without a session.
  assert.equal((await call('/api/auth/logout', { method: 'POST', body: {} })).status, 204);
});

test('X-Studio-User: a tab expecting another user is refused and the session is left alone (WR-C01)', async () => {
  const a = await signedIn();
  const b = await signedIn();
  // The browser's cookie now belongs to B; a tab still showing A sends A's id.
  assert.equal((await call('/api/probe/editor', { cookie: b.cookie, expectUser: b.user.id })).status, 200);
  const stale = await call('/api/probe/editor', { cookie: b.cookie, expectUser: a.user.id });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, 'SESSION_USER_CHANGED');
  assert.equal(typeof stale.body.error, 'string');
  assert.equal(typeof stale.body.correlationId, 'string');
  assert.equal(stale.setCookies.some((c) => /^mm_session=/.test(c)), false, 'the cookie is not cleared');
  // Mutations and the session probe are refused the same way, without signing B out.
  const out = await call('/api/auth/logout', { method: 'POST', body: {}, cookie: b.cookie, expectUser: a.user.id });
  assert.equal(out.status, 401);
  assert.equal(out.body.code, 'SESSION_USER_CHANGED');
  assert.equal((await call('/api/auth/session', { cookie: b.cookie, expectUser: a.user.id })).body.code, 'SESSION_USER_CHANGED');
  // B's session is untouched, and an absent header keeps today's behaviour.
  assert.equal((await call('/api/probe/editor', { cookie: b.cookie })).status, 200);
  const [row] = await sql<{ revoked: boolean }[]>`select revoked_at is not null as revoked from studio.sessions where user_id = ${b.user.id}`;
  assert.equal(row.revoked, false);
  // Without a session there is nothing to compare: the usual sign-in-required answer.
  assert.equal((await call('/api/probe/editor', { expectUser: a.user.id })).body.code, 'SIGN_IN_REQUIRED');
  // Signing in establishes a new identity, so a stale header does not block it.
  assert.equal((await call('/api/auth/login', { body: { email: a.user.email, password: a.password }, cookie: b.cookie, expectUser: 'someone-else' })).status, 200);
});

test('no cookie on a protected route is SIGN_IN_REQUIRED', async () => {
  const res = await call('/api/probe/editor');
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'SIGN_IN_REQUIRED');
  assert.equal(res.body.error, 'Sign in to continue.');
});

test('disabling a user takes effect on the next request', async () => {
  const { user, cookie } = await signedIn();
  const admin = await createTestUser(sql, { role: 'admin', password: STRONG });
  assert.ok(admin.user);
  assert.equal((await call('/api/probe/editor', { cookie })).status, 200);
  await disableUser(sql, user.id);
  const res = await call('/api/probe/editor', { cookie });
  assert.equal(res.status, 401);
  // WR-C08: disabling also revokes the session, yet the holder learns the account is disabled, not just "ended".
  assert.equal(res.body.code, 'ACCOUNT_DISABLED');
  assert.equal(res.body.error, 'This account is disabled. Ask a studio admin to re-enable it.');
  const state = await call('/api/auth/session', { cookie });
  assert.equal(state.body.endedReason, 'ACCOUNT_DISABLED');
});

test('a disabled-account session answers ACCOUNT_DISABLED when its row is not revoked', async () => {
  const { user, cookie } = await signedIn();
  await sql`update studio.users set status = 'disabled' where id = ${user.id}`;
  const res = await call('/api/probe/editor', { cookie });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'ACCOUNT_DISABLED');
  const state = await call('/api/auth/session', { cookie });
  assert.equal(state.body.endedReason, 'ACCOUNT_DISABLED');
});

test('demoting an admin takes effect on the next request', async () => {
  const { user, cookie } = await signedIn('admin');
  await createTestUser(sql, { role: 'admin', password: STRONG }); // keeps one admin so the demotion is allowed
  assert.equal((await call('/api/probe/admin', { cookie })).status, 200);
  await setUserRole(sql, user.id, 'editor');
  const res = await call('/api/probe/admin', { cookie });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'FORBIDDEN');
  assert.equal((await call('/api/probe/editor', { cookie })).status, 200);
});

test('links/inspect reports valid, used, expired and invalid tokens; token in path is never accepted', async () => {
  const { user } = await createTestUser(sql, { status: 'invited', password: null, email: 'invitee@example.test', displayName: 'Invitee' });
  const { token } = await issue(user.id, 'invite');
  const ok = await call('/api/auth/links/inspect', { body: { token } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { purpose: 'invite', email: 'invitee@example.test', displayName: 'Invitee', role: 'editor' });

  const garbage = await call('/api/auth/links/inspect', { body: { token: 'garbage' } });
  assert.equal(garbage.status, 404);
  assert.equal(garbage.body.code, 'LINK_INVALID');

  const viaPath = await call(`/api/auth/links/inspect/${token}`, { body: {} });
  assert.equal(viaPath.status, 404);

  await sql`update studio.one_time_links set expires_at = now() - interval '1 minute'`;
  const expired = await call('/api/auth/links/inspect', { body: { token } });
  assert.equal(expired.status, 410);
  assert.equal(expired.body.code, 'LINK_EXPIRED');

  await sql`update studio.one_time_links set expires_at = now() + interval '1 day', used_at = now()`;
  const used = await call('/api/auth/links/inspect', { body: { token } });
  assert.equal(used.status, 409);
  assert.equal(used.body.code, 'LINK_USED');
});

test('invite accept: policy failures keep the link usable; success activates, signs in, audits; replay is LINK_USED', async () => {
  const { user } = await createTestUser(sql, { status: 'invited', password: null });
  const { token } = await issue(user.id, 'invite');
  const short = await call('/api/auth/links/accept', { body: { token, password: 'short' } });
  assert.equal(short.status, 400);
  assert.equal(short.body.code, 'PASSWORD_TOO_SHORT');
  const common = await call('/api/auth/links/accept', { body: { token, password: 'passwordpassword' } });
  assert.equal(common.status, 400);
  assert.equal(common.body.code, 'PASSWORD_COMMON');

  const ok = await call('/api/auth/links/accept', { body: { token, password: STRONG } });
  assert.equal(ok.status, 200);
  assert.ok(ok.cookie);
  const [row] = await sql<{ status: string }[]>`select status from studio.users where id = ${user.id}`;
  assert.equal(row.status, 'active');
  const [audit] = await sql<{ n: string }[]>`select count(*)::text as n from studio.audit_events where action = 'user.activated' and actor_user_id = ${user.id}`;
  assert.equal(audit.n, '1');
  assert.equal((await call('/api/probe/editor', { cookie: ok.cookie })).status, 200);

  const replay = await call('/api/auth/links/accept', { body: { token, password: STRONG } });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.code, 'LINK_USED');
});

test('reset accept revokes every previous session, issues a new one and audits the change', async () => {
  const { user, cookie: oldCookie } = await signedIn();
  const { token } = await issue(user.id, 'reset');
  const next = 'a brand new passphrase 77';
  const ok = await call('/api/auth/links/accept', { body: { token, password: next } });
  assert.equal(ok.status, 200);
  assert.ok(ok.cookie);
  const old = await call('/api/probe/editor', { cookie: oldCookie });
  assert.equal(old.status, 401);
  const [revoked] = await sql<{ revoked_reason: string }[]>`
    select revoked_reason from studio.sessions where user_id = ${user.id} and method = 'password'`;
  assert.equal(revoked.revoked_reason, 'reset');
  assert.equal((await call('/api/probe/editor', { cookie: ok.cookie })).status, 200);
  const [audit] = await sql<{ n: string }[]>`select count(*)::text as n from studio.audit_events where action = 'user.password_changed' and actor_user_id = ${user.id}`;
  assert.equal(audit.n, '1');
  assert.equal((await login(user.email, next)).status, 200);
});

test('neither passwords nor link tokens reach logs or responses', async () => {
  const { user } = await createTestUser(sql, { status: 'invited', password: null });
  const { token } = await issue(user.id, 'invite');
  const secret = 'unique secret passphrase 9137';
  const bad = await login('someone@example.test', secret);
  const accepted = await call('/api/auth/links/accept', { body: { token, password: secret } });
  await new Promise((r) => setTimeout(r, 30));
  const everything = lines.join('\n') + JSON.stringify(bad.body) + JSON.stringify(accepted.body);
  assert.ok(!everything.includes(secret));
  assert.ok(!everything.includes(token));
  const audit = await sql<{ text: string }[]>`select audit_events::text as text from studio.audit_events`;
  assert.ok(audit.every((r) => !r.text.includes(secret) && !r.text.includes(token)));
});
