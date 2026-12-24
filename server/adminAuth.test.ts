import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import express from 'express';
import { getCredential } from './adminSettings';
import { limiterClientKey, registerAdminRoutes, resetLoginLimits, sameOriginMutation } from './adminAuth';
import { registerAuthRoutes } from './auth/authRoutes';
import { enforceRoutePolicy } from './auth/routePolicy';
import { createSession, markReauthenticated, setSessionCookie } from './auth/sessions';
import { authenticate, requireRole } from './auth/sessionMiddleware';
import { setSqlForTests, type Sql } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { apiErrorHandler } from './errorHandler';
import { setLogDestination } from './logger';
import { correlationMiddleware, rebindRequestContext } from './requestContext';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { createTestUser } from './testSupport/authHarness';
import { resolveTrustProxy } from './trustProxy';

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
let lines: string[] = [];
const saved = { DATA_DIR: process.env.DATA_DIR, STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY };

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-admin-auth-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'a'.repeat(64);
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await initAdminSettings(sql, { refreshMs: 0 });
});

after(async () => {
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  await db.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  resetLoginLimits();
  lines = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
});

async function withStudio(trustProxy: string | undefined, run: (base: string) => Promise<void>) {
  const app = express();
  app.set('trust proxy', resolveTrustProxy(trustProxy));
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  app.use('/api', authenticate);
  app.use(enforceRoutePolicy({ requireRole }));
  app.use('/api', sameOriginMutation);
  registerAuthRoutes(app, { oidc: () => ({ enabled: false, label: 'Authentik' }), usesDefaultLogin: () => false, devLoginEmail: () => null });
  registerAdminRoutes(app);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

interface Reply { status: number; body: Record<string, unknown>; headers: Headers }

async function call(base: string, method: string, url: string, opts: { body?: unknown; cookie?: string; forwardedFor?: string } = {}): Promise<Reply> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Studio-Request': '1',
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.forwardedFor ? { 'X-Forwarded-For': opts.forwardedFor } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, headers: res.headers };
}

async function signIn(base: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
}

async function makeAdmin(role: 'admin' | 'editor' = 'admin') {
  const { user, password } = await createTestUser(sql, { role });
  assert.ok(password);
  return { user, email: user.email, password };
}

const KEY = 'gemini-test-key-value-1234';

async function saveKey(base: string, cookie: string): Promise<void> {
  const res = await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: KEY } });
  assert.equal(res.status, 200);
}

async function auditRows(action: string) {
  return sql<{ actor_user_id: string | null; target_type: string | null; target_id: string | null; target_label: string | null; outcome: string; correlation_id: string | null; details: unknown }[]>`
    select actor_user_id, target_type, target_id, target_label, outcome, correlation_id, details
    from studio.audit_events where action = ${action} order by id`;
}

test('trust proxy accepts hop counts, loopback and addresses, and refuses blanket trust', () => {
  assert.equal(resolveTrustProxy(undefined), false);
  assert.equal(resolveTrustProxy(''), false);
  assert.equal(resolveTrustProxy('1'), 1);
  assert.equal(resolveTrustProxy('loopback'), 'loopback');
  assert.equal(resolveTrustProxy('10.0.0.5, 10.0.1.0/24'), '10.0.0.5,10.0.1.0/24');
  for (const unsafe of ['true', '*', '0.0.0.0/0', '::/0', '-1', '99', 'proxy.example.net']) {
    assert.throws(() => resolveTrustProxy(unsafe), /STUDIO_TRUST_PROXY/, unsafe);
  }
});

test("behind one trusted proxy, one client's failures do not lock out another client", async () => {
  const { email, password } = await makeAdmin();
  await withStudio('1', async (base) => {
    const login = (pw: string, forwardedFor: string) => call(base, 'POST', '/api/auth/login', { body: { email, password: pw }, forwardedFor });
    for (let i = 0; i < 8; i += 1) assert.equal((await login('wrong-password', '203.0.113.10')).status, 401);
    assert.equal((await login(password, '203.0.113.10')).status, 429, 'the failing client is limited');
    assert.equal((await login(password, '198.51.100.7')).status, 200, 'a different client is not');
  });
});

test('without trust proxy, a spoofed X-Forwarded-For does not reset the limit', async () => {
  const { email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const login = (pw: string, forwardedFor: string) => call(base, 'POST', '/api/auth/login', { body: { email, password: pw }, forwardedFor });
    for (let i = 0; i < 8; i += 1) assert.equal((await login('wrong-password', `203.0.113.${i}`)).status, 401);
    assert.equal((await login(password, '203.0.113.200')).status, 429);
  });
});

test('failures against the account are limited across addresses', async () => {
  const { email, password } = await makeAdmin();
  await withStudio('1', async (base) => {
    const login = (pw: string, forwardedFor: string) => call(base, 'POST', '/api/auth/login', { body: { email, password: pw }, forwardedFor });
    for (let i = 0; i < 20; i += 1) assert.equal((await login('wrong-password', `203.0.113.${i % 4 === 0 ? 50 + i : i}`)).status, 401);
    // WR-A02: the account limit answers like a wrong password (a 429 would reveal that the email has an account)...
    const fresh = await login('another-wrong-password', '198.51.100.98');
    assert.equal(fresh.status, 401, 'a distributed guess is still refused once the account limit trips');
    assert.equal(fresh.headers.get('retry-after'), null);
    // ...the right password from an address that has been guessing is refused too...
    assert.equal((await login(password, '203.0.113.1')).status, 401, 'a guessing address cannot land the right password');
    // ...and only a clean address with the right password gets in, so the owner cannot be locked out remotely.
    assert.equal((await login(password, '198.51.100.99')).status, 200);
  });
});

test('made-up emails are limited per address but do not consume the account limit', async () => {
  const { email, password } = await makeAdmin();
  await withStudio('1', async (base) => {
    for (let i = 0; i < 40; i += 1) {
      const res = await call(base, 'POST', '/api/auth/login', { body: { email: `guess-${i}@example.test`, password: 'x' }, forwardedFor: `203.0.113.${i}` });
      assert.equal(res.status, 401);
    }
    assert.equal((await call(base, 'POST', '/api/auth/login', { body: { email, password }, forwardedFor: '198.51.100.1' })).status, 200);
  });
});

test('IPv6 clients are limited per /64, so rotating addresses in one network does not reset the limit', async () => {
  const { email, password } = await makeAdmin();
  await withStudio('1', async (base) => {
    const login = (pw: string, forwardedFor: string) => call(base, 'POST', '/api/auth/login', { body: { email, password: pw }, forwardedFor });
    for (let i = 0; i < 8; i += 1) {
      assert.equal((await call(base, 'POST', '/api/auth/login', { body: { email: 'guess@example.test', password: 'x' }, forwardedFor: `2001:db8:1:2::${(i + 1).toString(16)}` })).status, 401);
    }
    assert.equal((await login(password, '2001:db8:1:2:ffff::9')).status, 429, 'same /64');
    assert.equal((await login(password, '2001:db8:1:3::1')).status, 200, 'different /64');
  });
});

test('client keys normalize IPv4, IPv4-mapped IPv6 and IPv6 networks', () => {
  assert.equal(limiterClientKey('203.0.113.9'), '203.0.113.9');
  assert.equal(limiterClientKey('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(limiterClientKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey('2001:0db8:0001:0002::1'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey('::1'), '0:0:0:0::/64');
  assert.equal(limiterClientKey(undefined), 'unknown');
});

test('saving and removing a credential is audited without the value, in the same transaction', async () => {
  const { user, email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    const save = await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: KEY } });
    assert.equal(save.status, 200);
    assert.equal(getCredential('gemini'), KEY);
    const correlation = save.headers.get('x-correlation-id');
    const saved = (await auditRows('credential.saved')).filter((r) => r.actor_user_id === user.id);
    assert.equal(saved.length, 1);
    assert.deepEqual([saved[0].target_type, saved[0].target_id, saved[0].outcome], ['credential', 'gemini', 'success']);
    assert.ok(saved[0].target_label);
    assert.equal(saved[0].correlation_id, correlation);
    assert.ok(!JSON.stringify(saved[0]).includes(KEY));

    const removed = await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: null } });
    assert.equal(removed.status, 200);
    assert.equal((await auditRows('credential.removed')).filter((r) => r.actor_user_id === user.id).length, 1);
    assert.ok(!lines.join('').includes(KEY));
  });
});

test('a failed audit write leaves the stored credential unchanged', async () => {
  const { email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    await saveKey(base, cookie);
    const before = await sql`select ciphertext from studio.admin_credentials where credential_id = 'gemini'`;
    await sql.unsafe(`create function studio.test_audit_fail() returns trigger language plpgsql as $$ begin raise exception 'audit down'; end $$`);
    await sql.unsafe(`create trigger test_audit_fail before insert on studio.audit_events for each row when (new.action in ('credential.saved','credential.revealed')) execute function studio.test_audit_fail()`);
    try {
      const replacement = 'replacement-key-value-9876';
      const res = await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: replacement } });
      assert.ok(res.status >= 500, `status ${res.status}`);
      assert.ok(!JSON.stringify(res.body).includes(replacement));
      const after = await sql`select ciphertext from studio.admin_credentials where credential_id = 'gemini'`;
      assert.equal(after[0].ciphertext, before[0].ciphertext);

      // Reveal fails closed too: no value in the response when the audit row cannot be written.
      const reveal = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password } });
      assert.ok(reveal.status >= 500, `status ${reveal.status}`);
      assert.ok(!JSON.stringify(reveal.body).includes(KEY));
    } finally {
      await sql.unsafe('drop trigger test_audit_fail on studio.audit_events');
      await sql.unsafe('drop function studio.test_audit_fail()');
    }
  });
});

test('reveal with the right password returns the value and is audited; the wrong password is refused and audited', async () => {
  const { user, email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    await saveKey(base, cookie);
    const wrong = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password: 'not-the-password' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'INVALID_CREDENTIALS');
    assert.equal(wrong.body.error, "Your password isn't right. Try again.");
    const ok = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.value, KEY);
    const rows = (await auditRows('credential.revealed')).filter((r) => r.actor_user_id === user.id || r.actor_user_id === null);
    assert.ok(rows.some((r) => r.outcome === 'success' && r.target_id === 'gemini'));
    assert.ok(rows.some((r) => r.outcome === 'failure'));
    assert.ok(!JSON.stringify(rows).includes(KEY));
    assert.ok(!lines.join('').includes(password));
    assert.ok(!lines.join('').includes(cookie.split('=')[1]));
  });
});

test('reveal password attempts are rate limited', async () => {
  const { email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    await saveKey(base, cookie);
    for (let i = 0; i < 8; i += 1) {
      assert.equal((await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password: 'nope' } })).status, 401);
    }
    const limited = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password } });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.match(String(limited.body.error), /^Too many attempts\. Wait \d+ minutes? and try again\.$/);
  });
});

test('an SSO-only admin reveals with a fresh single-use re-authentication, not a password', async () => {
  const { user } = await createTestUser(sql, { role: 'admin', password: null });
  const { token, session } = await createSession(sql, { userId: user.id, method: 'oidc' });
  const cookie = `mm_session=${token}`;
  // Cookie shape matches setSessionCookie; reference it so the two stay in step.
  assert.ok(typeof setSessionCookie === 'function');
  await withStudio(undefined, async (base) => {
    assert.equal((await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: KEY } })).status, 200);
    const password = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { password: 'anything-at-all' } });
    assert.equal(password.status, 400);
    assert.equal(password.body.error, 'Your account signs in with Authentik. Re-authenticate with Authentik to reveal.');

    const stale = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { reauth: true } });
    assert.equal(stale.status, 401);
    assert.equal(stale.body.code, 'REAUTH_REQUIRED');
    assert.equal(stale.body.error, "We couldn't confirm it's you. Try again.");

    await markReauthenticated(sql, session.id);
    const fresh = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { reauth: true } });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.value, KEY);
    const again = await call(base, 'POST', '/api/admin/keys/gemini/reveal', { cookie, body: { reauth: true } });
    assert.equal(again.status, 401, 'the marker is single use');
  });
});

test('GET /api/settings/summary gives editors routing and readiness only', async () => {
  const { email, password } = await makeAdmin('editor');
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    const res = await call(base, 'GET', '/api/settings/summary', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['platformReadiness', 'publishDefaults', 'publishTransport', 'routing', 'videoProviders']);
    assert.deepEqual(res.body.publishDefaults, { youtube: 'unlisted', tiktok: 'inbox_draft' });
    assert.equal((await call(base, 'GET', '/api/admin/settings', { cookie })).status, 403);
    assert.equal((await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: KEY } })).status, 403);
  });
});

test('a failed admin settings action logs the error under the response correlationId and never the secret', async () => {
  const { email, password } = await makeAdmin();
  await withStudio(undefined, async (base) => {
    const cookie = await signIn(base, email, password);
    // A malformed settings key makes credential encryption throw inside settingsAction.
    process.env.STUDIO_SETTINGS_KEY = 'not-a-hex-key';
    try {
      const secretValue = 'SECRET-KEY-VALUE-123456';
      const res = await call(base, 'PUT', '/api/admin/keys/gemini', { cookie, body: { value: secretValue } });
      assert.equal(res.status, 500);
      assert.match(String(res.body.error), /Could not access admin settings/);
      assert.equal(res.body.correlationId, res.headers.get('x-correlation-id'));
      const errorLines = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((l) => l.level === 'error' && l.correlationId === res.body.correlationId && l.msg === 'admin settings action failed');
      assert.equal(errorLines.length, 1, lines.join(''));
      assert.match(String((errorLines[0].err as { message?: string }).message), /STUDIO_SETTINGS_KEY/);
      const all = lines.join('');
      assert.ok(!all.includes(secretValue), 'the submitted credential must never be logged');
      assert.ok(!all.includes(cookie.split('=')[1]), 'the session cookie must never be logged');
    } finally {
      process.env.STUDIO_SETTINGS_KEY = 'a'.repeat(64);
    }
  });
});

test('credential handlers answer 401, not 500, when they find no signed-in user (IN-B01)', async () => {
  // Defence in depth below the route policy: mount the handlers with no policy and no principal.
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  registerAdminRoutes(app);
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [method, url, body] of [
      ['PUT', '/api/admin/keys/gemini', { value: 'abcdefgh-12345678' }],
      ['POST', '/api/admin/keys/gemini/reveal', { password: 'whatever-password' }],
    ] as const) {
      const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(((await res.json()) as { code?: string }).code, 'SIGN_IN_REQUIRED', `${method} ${url}`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
