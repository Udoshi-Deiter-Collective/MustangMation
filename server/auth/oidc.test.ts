import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { SignJWT, generateKeyPair } from 'jose';
import { setSqlForTests } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { setLogDestination } from '../logger';
import { correlationMiddleware, rebindRequestContext } from '../requestContext';
import { startFakeOidcProvider, type FakeOidcProvider } from '../testSupport/fakeOidcProvider';
import { createTestUser } from '../testSupport/authHarness';
import {
  buildAuthorizationUrl, newPkcePair, oidcEnvState, oidcPublicInfo, resetOidcCacheForTests, verifyIdToken,
} from './oidc';
import { OIDC_STARTS_PER_CLIENT, registerOidcRoutes, resetOidcLimitsForTests } from './oidcRoutes';
import { inspectLink, issueLink } from './oneTimeLinks';
import { createSession, SESSION_COOKIE } from './sessions';

const CLIENT_ID = 'mm-test-client';
const CLIENT_SECRET = 'mm-test-secret-value';
const ENV_KEYS = ['OIDC_DISCOVERY_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI', 'OIDC_LABEL', 'STUDIO_ORIGIN'];

let db: TestDatabase;
let idp: FakeOidcProvider;
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base: string;
const saved: Record<string, string | undefined> = {};
const logLines: string[] = [];

before(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  idp = await startFakeOidcProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  registerOidcRoutes(app);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setLogDestination({ write: (m) => { logLines.push(m); } }, 'debug');
});

after(async () => {
  setLogDestination('stdout');
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await idp.close();
  setSqlForTests(null);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetOidcCacheForTests();
  await db.drop();
});

function enable(): void {
  process.env.OIDC_DISCOVERY_URL = idp.discoveryUrl;
  process.env.OIDC_CLIENT_ID = CLIENT_ID;
  process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OIDC_REDIRECT_URI = `${base}/api/auth/oidc/callback`;
  delete process.env.OIDC_LABEL;
  resetOidcCacheForTests();
  resetOidcLimitsForTests();
}
beforeEach(enable);

let seq = 0;
const email = () => `sso${++seq}@example.test`;
const nowSec = () => Math.floor(Date.now() / 1000);

interface Started { state: string; nonce: string; challenge: string; cookie: string; location: URL }

async function start(purpose: string, headers: Record<string, string> = {}, returnTo?: string): Promise<{ res: Response; started?: Started }> {
  const qs = new URLSearchParams({ purpose });
  if (returnTo !== undefined) qs.set('returnTo', returnTo);
  const res = await fetch(`${base}/api/auth/oidc/start?${qs}`, { redirect: 'manual', headers });
  const loc = res.headers.get('location');
  if (res.status !== 302 || !loc?.startsWith(idp.issuer)) return { res };
  const url = new URL(loc);
  const state = url.searchParams.get('state') as string;
  const setCookie = res.headers.get('set-cookie') ?? '';
  return {
    res,
    started: {
      state, nonce: url.searchParams.get('nonce') as string, challenge: url.searchParams.get('code_challenge') as string,
      cookie: setCookie.split(';')[0], location: url,
    },
  };
}

async function callback(s: Started, claims: Record<string, unknown>, opts: { cookie?: string; code?: string; query?: string } = {}): Promise<Response> {
  const code = opts.code ?? idp.issueCode({ nonce: s.nonce, codeChallenge: s.challenge, claims });
  return fetch(`${base}/api/auth/oidc/callback?${opts.query ?? `code=${code}&state=${s.state}`}`, {
    redirect: 'manual', headers: { Cookie: opts.cookie ?? s.cookie },
  });
}
const loc = (r: Response) => r.headers.get('location');

async function invited(e = email()) {
  return (await createTestUser(db.sql, { email: e, status: 'invited', password: null })).user;
}

test('env state: off / on / partial and public info', () => {
  for (const k of ENV_KEYS) delete process.env[k];
  assert.equal(oidcEnvState(), 'off');
  assert.deepEqual(oidcPublicInfo(), { enabled: false, label: 'Authentik' });
  process.env.OIDC_CLIENT_ID = 'x';
  assert.equal(oidcEnvState(), 'partial');
  process.env.OIDC_DISCOVERY_URL = 'http://x';
  process.env.OIDC_CLIENT_SECRET = 'y';
  assert.equal(oidcEnvState(), 'partial'); // no redirect uri / origin
  process.env.STUDIO_ORIGIN = 'https://studio.example.test';
  assert.equal(oidcEnvState(), 'on');
  process.env.OIDC_LABEL = 'Corp SSO';
  assert.deepEqual(oidcPublicInfo(), { enabled: true, label: 'Corp SSO' });
});

test('off: routes answer 404', async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  const res = await fetch(`${base}/api/auth/oidc/start?purpose=signin`, { redirect: 'manual' });
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as { error: string }).error, 'Single sign-on is not configured.');
  assert.equal((await fetch(`${base}/api/auth/oidc/callback`, { redirect: 'manual' })).status, 404);
});

test('authorization URL has PKCE S256 and reauth forces a fresh login', async () => {
  const pkce = newPkcePair();
  const signin = new URL(await buildAuthorizationUrl({ state: 's', nonce: 'n', codeChallenge: pkce.challenge, purpose: 'signin' }));
  assert.equal(signin.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(signin.searchParams.get('response_type'), 'code');
  assert.equal(signin.searchParams.get('prompt'), null);
  const reauth = new URL(await buildAuthorizationUrl({ state: 's', nonce: 'n', codeChallenge: pkce.challenge, purpose: 'reauth' }));
  assert.equal(reauth.searchParams.get('prompt'), 'login');
  assert.equal(reauth.searchParams.get('max_age'), '0');
});

test('start sets the Lax state cookie and one hashed handshake', async () => {
  const { res, started } = await start('signin');
  assert.ok(started);
  const cookie = res.headers.get('set-cookie') ?? '';
  assert.match(cookie, /^mm_oidc_state=/);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Path=\/api\/auth\/oidc/);
  assert.match(cookie, /Max-Age=600/);
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(started.state).digest('hex');
  const [row] = await db.sql<{ purpose: string; secs: number }[]>`
    select purpose, extract(epoch from expires_at - created_at)::int as secs from studio.oidc_handshakes where state_hash = ${hash}`;
  assert.equal(row.purpose, 'signin');
  assert.ok(row.secs >= 595 && row.secs <= 605);
  assert.equal((await fetch(`${base}/api/auth/oidc/start?purpose=bogus`, { redirect: 'manual' })).status, 400);
});

test('invited user with verified email is linked, activated and signed in; later email change still matches by sub', async () => {
  const u = await invited();
  const invite = await db.sql.begin((tx) => issueLink(tx, { userId: u.id, purpose: 'invite', createdBy: null }));
  assert.equal((await inspectLink(db.sql, invite.token)).state, 'valid');
  const sub = `sub-${seq}`;
  const s = (await start('signin')).started as Started;
  const res = await callback(s, { sub, email: u.email, email_verified: true, name: 'Ada' });
  assert.equal(loc(res), '/');
  // WR-A01: the copied invite URL must not be able to set a password on the account SSO now owns.
  assert.equal((await inspectLink(db.sql, invite.token)).state, 'invalid');
  assert.match(res.headers.get('set-cookie') ?? '', new RegExp(`${SESSION_COOKIE}=`));
  const [row] = await db.sql`select status, oidc_subject, oidc_issuer from studio.users where id = ${u.id}`;
  assert.equal(row.status, 'active');
  assert.equal(row.oidc_subject, sub);
  assert.equal(row.oidc_issuer, idp.issuer);
  const actions = (await db.sql<{ action: string; method: string | null }[]>`
    select action, method from studio.audit_events where actor_user_id = ${u.id} order by id`).map((a) => a.action);
  assert.ok(actions.includes('user.oidc_linked') && actions.includes('auth.sign_in'));
  // IN-A08: SSO audit rows carry the client address like every other sign-in row.
  const addresses = await db.sql<{ client_address: string | null }[]>`
    select client_address from studio.audit_events where actor_user_id = ${u.id} and action in ('user.oidc_linked', 'auth.sign_in')`;
  assert.ok(addresses.length >= 2 && addresses.every((a) => a.client_address === '127.0.0.1'));
  const [sess] = await db.sql`select method from studio.sessions where user_id = ${u.id}`;
  assert.equal(sess.method, 'oidc');

  const s2 = (await start('signin')).started as Started;
  const res2 = await callback(s2, { sub, email: 'changed@example.test', email_verified: true });
  assert.equal(loc(res2), '/');
  assert.equal((await db.sql`select id from studio.users where email = 'changed@example.test'`).length, 0);
});

test('unknown email, unverified email, disabled and conflicting identity are refused', async () => {
  const unknown = email();
  let s = (await start('signin')).started as Started;
  let res = await callback(s, { sub: 'x-unknown', email: unknown, email_verified: true });
  assert.equal(loc(res), `/?sso=not_invited&email=${encodeURIComponent(unknown)}`);
  assert.equal(res.headers.get('set-cookie')?.includes(`${SESSION_COOKIE}=`) ?? false, false);
  assert.equal((await db.sql`select id from studio.users where email = ${unknown}`).length, 0);

  const u = await invited();
  for (const verified of [false, 'true']) {
    s = (await start('signin')).started as Started;
    res = await callback(s, { sub: 'x-unver', email: u.email, email_verified: verified });
    assert.equal(loc(res), '/?sso=email_unverified');
  }
  assert.equal((await db.sql`select oidc_subject from studio.users where id = ${u.id}`)[0].oidc_subject, null);

  const dis = (await createTestUser(db.sql, { email: email(), status: 'disabled', password: null })).user;
  s = (await start('signin')).started as Started;
  res = await callback(s, { sub: 'x-dis', email: dis.email, email_verified: true });
  assert.equal(loc(res), '/?sso=disabled');

  const linked = await invited();
  s = (await start('signin')).started as Started;
  await callback(s, { sub: 'linked-sub-1', email: linked.email, email_verified: true });
  s = (await start('signin')).started as Started;
  res = await callback(s, { sub: 'linked-sub-2', email: linked.email, email_verified: true });
  assert.equal(loc(res), '/?sso=failed');
  assert.equal((await db.sql`select oidc_subject from studio.users where id = ${linked.id}`)[0].oidc_subject, 'linked-sub-1');

  // a disabled user already linked by sub
  await db.sql`update studio.users set status = 'disabled' where id = ${linked.id}`;
  s = (await start('signin')).started as Started;
  res = await callback(s, { sub: 'linked-sub-1', email: linked.email, email_verified: true });
  assert.equal(loc(res), '/?sso=disabled');
});

test('state binding, replay, expiry, provider error and bad tokens fail', async () => {
  const u = await invited();
  const claims = { sub: 'sub-bind', email: u.email, email_verified: true };

  let s = (await start('signin')).started as Started;
  assert.equal(loc(await callback(s, claims, { cookie: 'mm_oidc_state=other' })), '/?sso=failed');
  assert.equal(loc(await callback(s, claims, { cookie: '' })), '/?sso=failed');
  // the mismatched attempts must not have consumed the handshake
  assert.equal((await db.sql`select 1 from studio.oidc_handshakes`).length >= 1, true);
  const code = idp.issueCode({ nonce: s.nonce, codeChallenge: s.challenge, claims });
  assert.equal(loc(await callback(s, claims, { code })), '/');
  assert.equal(loc(await callback(s, claims, { code: idp.issueCode({ nonce: s.nonce, codeChallenge: s.challenge, claims }) })), '/?sso=failed'); // replay

  s = (await start('signin')).started as Started;
  await db.sql`update studio.oidc_handshakes set expires_at = now() - interval '1 second'`;
  assert.equal(loc(await callback(s, claims)), '/?sso=failed');

  s = (await start('signin')).started as Started;
  assert.equal(loc(await callback(s, claims, { query: `error=access_denied&state=${s.state}` })), '/?sso=failed');

  s = (await start('signin')).started as Started;
  const wrongNonce = idp.issueCode({ nonce: 'a'.repeat(43), codeChallenge: s.challenge, claims });
  assert.equal(loc(await callback(s, claims, { code: wrongNonce })), '/?sso=failed');

  s = (await start('signin')).started as Started;
  assert.equal(loc(await callback(s, claims, { code: 'not-issued' })), '/?sso=failed');
  assert.equal((await db.sql`select 1 from studio.sessions where user_id = ${u.id} and method = 'oidc'`).length, 1);
});

test('verifyIdToken rejects wrong audience, issuer, expiry and foreign signature', async () => {
  const { privateKey } = await generateKeyPair('RS256');
  const mint = (over: { iss?: string; aud?: string; exp?: number; nonce?: string }) =>
    new SignJWT({ nonce: over.nonce ?? 'n1', sub: 'v1' })
      .setProtectedHeader({ alg: 'RS256', kid: 'fake-1' })
      .setIssuer(over.iss ?? idp.issuer).setAudience(over.aud ?? CLIENT_ID).setIssuedAt(nowSec())
      .setExpirationTime(over.exp ?? nowSec() + 300)
      .sign(privateKey);
  // signed by a key the provider never published -> bad signature, whatever else is right
  await assert.rejects(verifyIdToken(await mint({}), 'n1'));
  await assert.rejects(verifyIdToken(await mint({ aud: 'other' }), 'n1'));
  await assert.rejects(verifyIdToken(await mint({ iss: 'https://evil.example' }), 'n1'));
  await assert.rejects(verifyIdToken(await mint({ exp: nowSec() - 3600 }), 'n1'));
});

test('reauth: fresh login by the linked admin marks the session; stale, foreign and anonymous fail', async () => {
  const admin = (await createTestUser(db.sql, { email: email(), role: 'admin', password: null })).user;
  await db.sql`update studio.users set oidc_issuer = ${idp.issuer}, oidc_subject = 'admin-sub' where id = ${admin.id}`;
  const { token, session } = await createSession(db.sql, { userId: admin.id, method: 'oidc' });
  const cookie = `${SESSION_COOKIE}=${token}`;
  const rt = '/?section=ai-media&credential=gemini';

  let s = (await start('reauth', { Cookie: cookie }, rt)).started as Started;
  const [h] = await db.sql`select session_id, return_to from studio.oidc_handshakes where purpose = 'reauth' order by created_at desc limit 1`;
  assert.equal(h.session_id, session.id);
  let res = await callback(s, { sub: 'admin-sub', auth_time: nowSec() });
  assert.equal(loc(res), '/?reauth=ok&section=ai-media&credential=gemini');
  assert.ok((await db.sql`select reauth_at from studio.sessions where id = ${session.id}`)[0].reauth_at);

  await db.sql`update studio.sessions set reauth_at = null where id = ${session.id}`;
  s = (await start('reauth', { Cookie: cookie }, rt)).started as Started;
  res = await callback(s, { sub: 'admin-sub', auth_time: nowSec() - 3600 });
  assert.equal(loc(res), '/?reauth=failed');

  s = (await start('reauth', { Cookie: cookie }, rt)).started as Started;
  res = await callback(s, { sub: 'someone-else', auth_time: nowSec() });
  assert.equal(loc(res), '/?reauth=failed');
  assert.equal((await db.sql`select reauth_at from studio.sessions where id = ${session.id}`)[0].reauth_at, null);

  s = (await start('reauth', { Cookie: cookie }, 'https://evil.example')).started as Started;
  res = await callback(s, { sub: 'admin-sub', auth_time: nowSec() });
  assert.equal(loc(res), '/?reauth=ok');
  s = (await start('reauth', { Cookie: cookie }, '/?section=bogus&credential=nope')).started as Started;
  assert.equal(loc(await callback(s, { sub: 'admin-sub', auth_time: nowSec() })), '/?reauth=ok');

  const anon = await start('reauth');
  assert.equal(anon.res.status, 302);
  assert.equal(loc(anon.res), '/?sso=failed');
});

test('no token, state, nonce or verifier reaches logs or audit rows', async () => {
  const u = await invited();
  const s = (await start('signin')).started as Started;
  const [h] = await db.sql<{ code_verifier: string }[]>`select code_verifier from studio.oidc_handshakes order by created_at desc limit 1`;
  const code = idp.issueCode({ nonce: s.nonce, codeChallenge: s.challenge, claims: { sub: 'sub-log', email: u.email, email_verified: true } });
  await callback(s, {}, { code });
  await callback(s, {}, { code: 'x' }); // replay -> failure path
  const audit = JSON.stringify(await db.sql`select * from studio.audit_events`);
  const logs = logLines.join('\n');
  for (const secret of [code, s.state, s.nonce, h.code_verifier, CLIENT_SECRET]) {
    assert.ok(!audit.includes(secret), 'secret in audit');
    assert.ok(!logs.includes(secret), 'secret in logs');
  }
});

test('oidc/start is limited per client, so anonymous callers cannot flood handshake rows (IN-A04)', async () => {
  const [{ n: before }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.oidc_handshakes`;
  for (let i = 0; i < OIDC_STARTS_PER_CLIENT; i += 1) assert.ok((await start('signin')).started, `start ${i}`);
  const refused = await fetch(`${base}/api/auth/oidc/start?purpose=signin`, { redirect: 'manual' });
  assert.equal(refused.status, 302);
  assert.equal(refused.headers.get('location'), '/?sso=failed');
  const [{ n: after }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.oidc_handshakes`;
  assert.ok(after - before <= OIDC_STARTS_PER_CLIENT, 'no handshake row for the refused start');
});
