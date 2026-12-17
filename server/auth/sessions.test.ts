import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Sql } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import {
  consumeReauth, createSession, listUserSessions, markReauthenticated, purgeEndedSessions, readSessionToken,
  resolveSessionToken, revokeSession, revokeUserSessions, SESSION_COOKIE, sessionLifetimes, summarizeUserAgent,
} from './sessions';
import { hashToken } from './tokens';

let db: TestDatabase;
let sql: Sql;
before(async () => {
  db = await createTestDatabase();
  sql = db.sql;
});
after(async () => {
  await db.drop();
});

let seq = 0;
async function user(status = 'active', role = 'editor'): Promise<string> {
  seq += 1;
  const [r] = await sql<{ id: string }[]>`
    insert into studio.users (email, display_name, role, status) values (${`u${seq}@ex.co`}, 'U', ${role}, ${status}) returning id`;
  return r.id;
}

test('token stored only as digest; resolve returns user', async () => {
  const uid = await user();
  const { token, session } = await createSession(sql, { userId: uid, method: 'password', userAgent: 'x' });
  assert.match(token, /^[a-f0-9]{64}$/);
  const [row] = await sql<{ token_hash: string }[]>`select token_hash from studio.sessions where id = ${session.id}`;
  assert.equal(row.token_hash, hashToken(token));
  const r = await resolveSessionToken(sql, token);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.user.id, uid);
  assert.deepEqual(await resolveSessionToken(sql, 'nope'), { ok: false, reason: 'unknown' });
  assert.deepEqual(await resolveSessionToken(sql, null), { ok: false, reason: 'unknown' });
});

test('revoked, disabled, invited, role change', async () => {
  const uid = await user();
  const { token, session } = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.users set role = 'admin' where id = ${uid}`;
  const r = await resolveSessionToken(sql, token);
  assert.ok(r.ok && r.user.role === 'admin');
  await sql`update studio.users set status = 'disabled' where id = ${uid}`;
  assert.deepEqual(await resolveSessionToken(sql, token), { ok: false, reason: 'disabled' });
  await sql`update studio.users set status = 'invited' where id = ${uid}`;
  assert.deepEqual(await resolveSessionToken(sql, token), { ok: false, reason: 'revoked' });
  await sql`update studio.users set status = 'active' where id = ${uid}`;
  assert.equal(await revokeSession(sql, session.id, 'user'), true);
  assert.deepEqual(await resolveSessionToken(sql, token), { ok: false, reason: 'revoked' });
  // Disabled wins over revoked (WR-C08): disabling revokes every session, and the holder should learn why.
  await sql`update studio.users set status = 'disabled' where id = ${uid}`;
  assert.deepEqual(await resolveSessionToken(sql, token), { ok: false, reason: 'disabled' });
});

test('idle and absolute expiry', async () => {
  const uid = await user();
  const a = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.sessions set last_seen_at = now() - interval '31 days' where id = ${a.session.id}`;
  assert.deepEqual(await resolveSessionToken(sql, a.token), { ok: false, reason: 'expired' });
  const [ra] = await sql`select revoked_reason from studio.sessions where id = ${a.session.id}`;
  assert.equal(ra.revoked_reason, 'expired');
  const b = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.sessions set created_at = now() - interval '91 days' where id = ${b.session.id}`;
  assert.deepEqual(await resolveSessionToken(sql, b.token), { ok: false, reason: 'expired' });
});

test('touch is throttled to 5 minutes', async () => {
  const uid = await user();
  const { token, session } = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.sessions set last_seen_at = now() - interval '6 minutes' where id = ${session.id}`;
  const [before1] = await sql<{ t: Date }[]>`select last_seen_at as t from studio.sessions where id = ${session.id}`;
  await resolveSessionToken(sql, token);
  const [after1] = await sql<{ t: Date }[]>`select last_seen_at as t from studio.sessions where id = ${session.id}`;
  assert.ok(after1.t.getTime() > before1.t.getTime());
  const [u] = await sql`select last_active_at from studio.users where id = ${uid}`;
  assert.ok(u.last_active_at);
  await resolveSessionToken(sql, token);
  const [after2] = await sql<{ t: Date }[]>`select last_seen_at as t from studio.sessions where id = ${session.id}`;
  assert.equal(after2.t.getTime(), after1.t.getTime());
});

test('IDOR: revoking another user session fails; list and revokeUserSessions', async () => {
  const owner = await user();
  const other = await user();
  const s1 = await createSession(sql, { userId: owner, method: 'password', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537' });
  const s2 = await createSession(sql, { userId: owner, method: 'oidc' });
  const s3 = await createSession(sql, { userId: owner, method: 'password' });
  assert.equal(await revokeSession(sql, s1.session.id, 'user', { userId: other }), false);
  assert.equal((await resolveSessionToken(sql, s1.token)).ok, true);
  assert.equal(await revokeSession(sql, 'not-a-uuid', 'user'), false);
  const list = await listUserSessions(sql, owner, s2.session.id);
  assert.equal(list.length, 3);
  assert.equal(list[0].current, true);
  assert.equal(list[0].id, s2.session.id);
  assert.equal(await revokeUserSessions(sql, owner, 'admin', { exceptSessionId: s2.session.id }), 2);
  assert.equal((await resolveSessionToken(sql, s2.token)).ok, true);
  assert.equal((await resolveSessionToken(sql, s3.token)).ok, false);
  assert.equal((await listUserSessions(sql, owner, null)).length, 1);
});

test('reauth marker is one-shot and time-bound', async () => {
  const uid = await user();
  const { session } = await createSession(sql, { userId: uid, method: 'password' });
  assert.equal(await consumeReauth(sql, session.id), false);
  await markReauthenticated(sql, session.id);
  assert.equal(await consumeReauth(sql, session.id), true);
  assert.equal(await consumeReauth(sql, session.id), false);
  await markReauthenticated(sql, session.id);
  await sql`update studio.sessions set reauth_at = now() - interval '61 seconds' where id = ${session.id}`;
  assert.equal(await consumeReauth(sql, session.id), false);
});

test('purgeEndedSessions removes old ended sessions only', async () => {
  const uid = await user();
  const old = await createSession(sql, { userId: uid, method: 'password' });
  const live = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.sessions set revoked_at = now() - interval '40 days', revoked_reason = 'user' where id = ${old.session.id}`;
  assert.ok((await purgeEndedSessions(sql)) >= 1);
  const rows = await sql`select id from studio.sessions where id in ${sql([old.session.id, live.session.id])}`;
  assert.deepEqual(rows.map((r) => r.id), [live.session.id]);
});

test('purgeEndedSessions honours SESSION_IDLE_DAYS and keeps live sessions (WR-A03)', async () => {
  const saved = process.env.SESSION_IDLE_DAYS;
  const uid = await user();
  const idle40 = await createSession(sql, { userId: uid, method: 'password' });
  const idle100 = await createSession(sql, { userId: uid, method: 'password' });
  const recentlyRevoked = await createSession(sql, { userId: uid, method: 'password' });
  await sql`update studio.sessions set last_seen_at = now() - interval '40 days' where id = ${idle40.session.id}`;
  await sql`update studio.sessions set last_seen_at = now() - interval '50 days', created_at = now() - interval '100 days'
            where id = ${idle100.session.id}`;
  await sql`update studio.sessions set revoked_at = now() - interval '2 days', revoked_reason = 'user',
              last_seen_at = now() - interval '40 days' where id = ${recentlyRevoked.session.id}`;
  try {
    process.env.SESSION_IDLE_DAYS = '60';
    await purgeEndedSessions(sql);
    const ids = (await sql<{ id: string }[]>`select id from studio.sessions where user_id = ${uid}`).map((r) => r.id);
    assert.ok(ids.includes(idle40.session.id), 'a session idle 40 days is still live with a 60-day idle lifetime');
    assert.equal((await resolveSessionToken(sql, idle40.token)).ok, true);
    await sql`update studio.sessions set last_seen_at = now() - interval '40 days' where id = ${idle40.session.id}`; // undo the touch
    assert.ok(ids.includes(idle100.session.id), 'ended 10 days ago (90-day absolute): kept for the retention period');
    assert.ok(ids.includes(recentlyRevoked.session.id), 'revoked 2 days ago: kept for the audit trail');

    process.env.SESSION_IDLE_DAYS = '30';
    await purgeEndedSessions(sql, 5);
    const after = (await sql<{ id: string }[]>`select id from studio.sessions where user_id = ${uid}`).map((r) => r.id);
    assert.ok(!after.includes(idle40.session.id), '30-day idle + 5-day retention: a session idle 40 days is purged');
    assert.ok(!after.includes(idle100.session.id), 'past both lifetimes plus retention: purged');
    assert.ok(after.includes(recentlyRevoked.session.id), 'revoked 2 days ago, 5-day retention: kept');
  } finally {
    if (saved === undefined) delete process.env.SESSION_IDLE_DAYS;
    else process.env.SESSION_IDLE_DAYS = saved;
  }
});

test('sessionLifetimes defaults, overrides and clamps', () => {
  const keys = ['SESSION_IDLE_DAYS', 'SESSION_ABSOLUTE_DAYS'] as const;
  const saved = keys.map((k) => process.env[k]);
  const day = 86_400_000;
  try {
    delete process.env.SESSION_IDLE_DAYS;
    delete process.env.SESSION_ABSOLUTE_DAYS;
    assert.deepEqual(sessionLifetimes(), { idleMs: 30 * day, absoluteMs: 90 * day });
    process.env.SESSION_IDLE_DAYS = '1';
    process.env.SESSION_ABSOLUTE_DAYS = '2';
    assert.deepEqual(sessionLifetimes(), { idleMs: day, absoluteMs: 2 * day });
    process.env.SESSION_IDLE_DAYS = '50';
    process.env.SESSION_ABSOLUTE_DAYS = '10';
    assert.equal(sessionLifetimes().absoluteMs, 50 * day);
    process.env.SESSION_IDLE_DAYS = '9999';
    process.env.SESSION_ABSOLUTE_DAYS = '9999';
    assert.deepEqual(sessionLifetimes(), { idleMs: 365 * day, absoluteMs: 730 * day });
  } finally {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  }
});

test('summarizeUserAgent', () => {
  assert.equal(summarizeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'), 'Chrome on Windows');
  assert.equal(summarizeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605 Version/17.0 Mobile Safari/604.1'), 'Safari on iOS');
  assert.equal(summarizeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0'), 'Firefox on Linux');
  assert.equal(summarizeUserAgent(''), 'Unknown browser');
  assert.equal(summarizeUserAgent(undefined), 'Unknown browser');
  assert.ok(summarizeUserAgent('x'.repeat(500)).length <= 120);
});

test('readSessionToken accepts only a well-formed mm_session cookie', () => {
  const tok = 'a'.repeat(64);
  const req = (cookie?: string) => ({ get: () => cookie }) as never;
  assert.equal(readSessionToken(req(`foo=1; ${SESSION_COOKIE}=${tok}`)), tok);
  assert.equal(readSessionToken(req(`mustangmation_session=${tok}`)), null);
  assert.equal(readSessionToken(req(`${SESSION_COOKIE}=short`)), null);
  assert.equal(readSessionToken(req(undefined)), null);
});
