import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import express from 'express';
import type { AuditActorOption, AuditPage, UserLinkResponse, UserListResponse, UserSummary } from '../../src/types/auth';
import { setSqlForTests } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import { correlationMiddleware, rebindRequestContext } from '../requestContext';
import { createTestUser, principalFor, withPrincipal } from '../testSupport/authHarness';
import { registerAdminUserRoutes } from './adminUserRoutes';
import { SERVICE_PRINCIPAL, type Principal } from './context';
import { createMcpToken } from './mcpTokens';
import { inspectLink } from './oneTimeLinks';
import { createSession, resolveSessionToken } from './sessions';

let db: TestDatabase;
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base = '';
let currentPrincipal: Principal | null = null;
let admin: Awaited<ReturnType<typeof createTestUser>>['user'];

before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  admin = (await createTestUser(db.sql, { role: 'admin', displayName: 'Root Admin' })).user;
  currentPrincipal = principalFor(admin);
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(rebindRequestContext);
  app.use((req, res, next) => withPrincipal(currentPrincipal)(req, res, next));
  registerAdminUserRoutes(app);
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

function call(method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(base + route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
const tokenOf = (url: string) => url.split('/').pop() as string;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const auditCount = async (action: string) =>
  (await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = ${action}`)[0].n;

let seq = 0;
async function invite(role: 'admin' | 'editor' = 'editor'): Promise<UserLinkResponse> {
  seq += 1;
  const res = await call('POST', '/api/admin/invites', { displayName: `Person ${seq}`, email: `Person${seq}@Example.test`, role });
  assert.equal(res.status, 201);
  return json<UserLinkResponse>(res);
}

test('admin routes require a user principal', async () => {
  const saved = currentPrincipal;
  for (const p of [null, SERVICE_PRINCIPAL]) {
    currentPrincipal = p;
    assert.equal((await call('GET', '/api/admin/users')).status, 401);
    assert.equal((await call('GET', '/api/admin/audit')).status, 401);
  }
  currentPrincipal = saved;
});

test('invite: creates invited user, hashed link, audit without secrets; duplicates and bad input rejected', async () => {
  const out = await invite();
  assert.equal(out.user.status, 'invited');
  assert.equal(out.user.accessState, 'invited');
  assert.match(out.user.email, /^person\d+@example\.test$/);
  assert.equal(out.link.purpose, 'invite');
  assert.match(out.link.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/invite/[A-Za-z0-9_-]{43}$`));
  const token = tokenOf(out.link.url);
  const [row] = await db.sql<{ token_hash: string }[]>`select token_hash from studio.one_time_links where user_id = ${out.user.id}`;
  assert.equal(row.token_hash, hash(token));
  const events = await db.sql<{ target_label: string; details: unknown }[]>`
    select target_label, details from studio.audit_events where action = 'user.invited' and target_id = ${out.user.id}`;
  assert.equal(events.length, 1);
  assert.equal(events[0].target_label, out.user.displayName);
  assert.equal(JSON.stringify(events[0]).includes(token), false);

  const dup = await call('POST', '/api/admin/invites', { displayName: 'X', email: out.user.email.toUpperCase(), role: 'editor' });
  assert.equal(dup.status, 409);
  assert.equal((await json<{ code: string }>(dup)).code, 'DUPLICATE_EMAIL');
  assert.equal((await call('POST', '/api/admin/invites', { displayName: 'X', email: 'a@b.co', role: 'owner' })).status, 400);
  assert.equal((await call('POST', '/api/admin/invites', { displayName: 'X', email: 'not-an-email', role: 'editor' })).status, 400);
  assert.equal((await call('POST', '/api/admin/invites', { displayName: '  ', email: 'a@b.co', role: 'editor' })).status, 400);
});

test('re-issue invalidates the old link; active user conflicts; revoke makes it expired', async () => {
  const out = await invite();
  const oldToken = tokenOf(out.link.url);
  const res = await call('POST', `/api/admin/users/${out.user.id}/invite`);
  assert.equal(res.status, 200);
  const again = await json<UserLinkResponse>(res);
  assert.notEqual(tokenOf(again.link.url), oldToken);
  assert.equal((await inspectLink(db.sql, oldToken)).state, 'invalid');
  assert.equal((await inspectLink(db.sql, tokenOf(again.link.url))).state, 'valid');
  assert.equal(await auditCount('user.invite_reissued'), 1);

  const del = await call('DELETE', `/api/admin/users/${out.user.id}/invite`);
  assert.equal(del.status, 204);
  assert.equal((await inspectLink(db.sql, tokenOf(again.link.url))).state, 'invalid');
  const list = await json<UserListResponse>(await call('GET', '/api/admin/users?query=' + encodeURIComponent(out.user.email)));
  assert.equal(list.users[0].accessState, 'invite_expired');
  assert.equal(await auditCount('user.invite_revoked'), 1);

  const active = (await createTestUser(db.sql)).user;
  const conflict = await call('POST', `/api/admin/users/${active.id}/invite`);
  assert.equal(conflict.status, 409);
  assert.equal((await json<{ error: string }>(conflict)).error, 'This account is already active. Use Reset password instead.');
});

test('user list: filters, query, activeAdminCount, invalid filter', async () => {
  const out = await invite();
  const invited = await json<UserListResponse>(await call('GET', '/api/admin/users?filter=invited'));
  assert.ok(invited.users.length >= 1 && invited.users.every((u) => u.status === 'invited'));
  assert.ok(invited.users.some((u) => u.id === out.user.id));
  const q = await json<UserListResponse>(await call('GET', `/api/admin/users?query=${out.user.displayName.split(' ')[1]}`));
  assert.ok(q.users.length >= 1);
  assert.ok(q.activeAdminCount >= 1);
  assert.equal((await call('GET', '/api/admin/users?filter=bogus')).status, 400);
});

test('role change: audited with from/to; last admin cannot be demoted and nothing is audited', async () => {
  const out = await invite();
  const res = await call('PATCH', `/api/admin/users/${out.user.id}/role`, { role: 'admin' });
  assert.equal(res.status, 200);
  assert.equal((await json<UserSummary>(res)).role, 'admin');
  const [ev] = await db.sql<{ details: { from: string; to: string } }[]>`
    select details from studio.audit_events where action = 'user.role_changed' and target_id = ${out.user.id}`;
  assert.deepEqual(ev.details, { from: 'editor', to: 'admin' });
  assert.equal((await call('PATCH', `/api/admin/users/${out.user.id}/role`, { role: 'superuser' })).status, 400);

  // Only one active admin: the root admin (the invited one is not active yet).
  const before = await auditCount('user.role_changed');
  const last = await call('PATCH', `/api/admin/users/${admin.id}/role`, { role: 'editor' });
  assert.equal(last.status, 409);
  assert.equal((await json<{ code: string }>(last)).code, 'LAST_ADMIN');
  assert.equal(await auditCount('user.role_changed'), before);
});

test('disable: revokes sessions and tokens, guards self and last admin; enable restores', async () => {
  const target = await createTestUser(db.sql, { displayName: 'Target' });
  const session = await createSession(db.sql, { userId: target.user.id, method: 'password' });
  const res = await call('POST', `/api/admin/users/${target.user.id}/disable`);
  assert.equal(res.status, 200);
  const body = await json<{ user: UserSummary; sessionsRevoked: number; tokensRevoked: number }>(res);
  assert.equal(body.user.status, 'disabled');
  assert.equal(body.sessionsRevoked, 1);
  const resolved = await resolveSessionToken(db.sql, session.token);
  // disableUser revokes the row first, and resolveSessionToken checks revocation before status.
  assert.equal(resolved.ok, false);
  assert.equal(await auditCount('user.disabled'), 1);

  const self = await call('POST', `/api/admin/users/${admin.id}/disable`);
  assert.equal(self.status, 409);
  assert.equal((await json<{ code: string }>(self)).code, 'SELF_ACTION');

  // Another admin acting on the last active admin hits LAST_ADMIN.
  const other = (await createTestUser(db.sql, { role: 'admin' })).user;
  await db.sql`update studio.users set status = 'invited' where id = ${other.id}`;
  const saved = currentPrincipal;
  currentPrincipal = principalFor(other);
  const last = await call('POST', `/api/admin/users/${admin.id}/disable`);
  currentPrincipal = saved;
  assert.equal(last.status, 409);
  assert.equal((await json<{ code: string }>(last)).code, 'LAST_ADMIN');
  await db.sql`update studio.users set status = 'active' where id = ${other.id}`;

  const en = await call('POST', `/api/admin/users/${target.user.id}/enable`);
  assert.equal(en.status, 200);
  assert.equal((await json<UserSummary>(en)).status, 'active');
  assert.equal(await auditCount('user.enabled'), 1);
});

const tokenRevoked = async (id: string) =>
  (await db.sql<{ r: boolean }[]>`select revoked_at is not null as r from studio.mcp_tokens where id = ${id}`)[0].r;

test('revoke sessions and reset', async () => {
  const target = await createTestUser(db.sql);
  const s1 = await createSession(db.sql, { userId: target.user.id, method: 'password' });
  await createSession(db.sql, { userId: target.user.id, method: 'password' });
  const rev = await call('POST', `/api/admin/users/${target.user.id}/sessions/revoke`);
  assert.deepEqual(await rev.json(), { revoked: 2 });
  assert.equal((await resolveSessionToken(db.sql, s1.token)).ok, false);
  const [ev] = await db.sql<{ details: { scope: string; count: number } }[]>`
    select details from studio.audit_events where action = 'session.revoked' and target_id = ${target.user.id}`;
  assert.deepEqual(ev.details, { scope: 'all', count: 2 });

  const s2 = await createSession(db.sql, { userId: target.user.id, method: 'password' });
  const res = await call('POST', `/api/admin/users/${target.user.id}/reset`);
  assert.equal(res.status, 201);
  const out = await json<UserLinkResponse>(res);
  assert.equal(out.link.purpose, 'reset');
  assert.match(out.link.url, /\/reset\/[A-Za-z0-9_-]{43}$/);
  assert.equal((await resolveSessionToken(db.sql, s2.token)).ok, false);
  assert.equal((await inspectLink(db.sql, tokenOf(out.link.url))).state, 'valid');
  assert.equal(await auditCount('user.reset_issued'), 1);

  // IN-A09: the admin can also end the person's personal MCP tokens; without the option they stay.
  const tok = await createMcpToken(db.sql, target.user.id, 'laptop');
  assert.equal((await call('POST', `/api/admin/users/${target.user.id}/reset`, {})).status, 201);
  assert.equal(await tokenRevoked(tok.token.id), false);
  assert.equal((await call('POST', `/api/admin/users/${target.user.id}/reset`, { revokeMcpTokens: true })).status, 201);
  assert.equal(await tokenRevoked(tok.token.id), true);
  assert.equal((await call('POST', `/api/admin/users/${target.user.id}/reset`, { revokeMcpTokens: 'yes' })).status, 400);

  await call('POST', `/api/admin/users/${target.user.id}/disable`);
  const before = await auditCount('user.reset_issued');
  const dis = await call('POST', `/api/admin/users/${target.user.id}/reset`);
  // IN-A10: no dead link for a disabled account, and nothing audited as issued.
  assert.equal(dis.status, 409);
  assert.match(((await dis.json()) as { error: string }).error, /Re-enable it first/);
  assert.equal(await auditCount('user.reset_issued'), before);
  const [{ n }] = await db.sql<{ n: number }[]>`
    select count(*)::int as n from studio.one_time_links where user_id = ${target.user.id} and used_at is null and revoked_at is null`;
  assert.equal(n, 0);
});

test('unknown and malformed ids are 404', async () => {
  for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    for (const [m, r] of [
      ['POST', `/api/admin/users/${id}/invite`],
      ['DELETE', `/api/admin/users/${id}/invite`],
      ['POST', `/api/admin/users/${id}/disable`],
      ['POST', `/api/admin/users/${id}/enable`],
      ['POST', `/api/admin/users/${id}/reset`],
      ['POST', `/api/admin/users/${id}/sessions/revoke`],
    ] as const) {
      const res = await call(m, r);
      assert.equal(res.status, 404, `${m} ${r}`);
      assert.equal((await json<{ error: string }>(res)).error, 'User not found.');
    }
    assert.equal((await call('PATCH', `/api/admin/users/${id}/role`, { role: 'editor' })).status, 404);
  }
});

test('audit view: paging, group filter, validation, actors', async () => {
  const all = await json<AuditPage>(await call('GET', '/api/admin/audit?limit=2'));
  assert.equal(all.events.length, 2);
  assert.ok(all.olderCursor);
  const older = await json<AuditPage>(await call('GET', `/api/admin/audit?limit=2&before=${all.olderCursor}`));
  assert.ok(older.events.every((e) => Number(e.id) < Number(all.olderCursor)));
  const invites = await json<AuditPage>(await call('GET', '/api/admin/audit?group=invite&limit=100'));
  assert.ok(invites.events.length > 0 && invites.events.every((e) => e.action.startsWith('user.invite')));
  assert.equal((await call('GET', '/api/admin/audit?group=nope')).status, 400);
  assert.equal((await call('GET', '/api/admin/audit?before=abc')).status, 400);
  const actors = await json<AuditActorOption[]>(await call('GET', '/api/admin/audit/actors'));
  assert.ok(actors.some((a) => a.label === 'Operator CLI') && actors.some((a) => a.label === 'Service'));
});

test('fail closed: a failing audit insert rolls the mutation back', async () => {
  const target = await createTestUser(db.sql);
  await db.sql`
    create function studio.test_block_disable() returns trigger language plpgsql as
    $$ begin if new.action = 'user.disabled' then raise exception 'audit blocked'; end if; return new; end $$`;
  await db.sql`create trigger test_block_disable before insert on studio.audit_events for each row execute function studio.test_block_disable()`;
  try {
    const res = await call('POST', `/api/admin/users/${target.user.id}/disable`);
    assert.ok(res.status >= 500, `status ${res.status}`);
    const [row] = await db.sql<{ status: string }[]>`select status from studio.users where id = ${target.user.id}`;
    assert.equal(row.status, 'active');
  } finally {
    await db.sql`drop trigger test_block_disable on studio.audit_events`;
    await db.sql`drop function studio.test_block_disable()`;
  }
});
