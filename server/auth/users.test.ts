import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createTestUser } from '../testSupport/authHarness';
import { hashToken } from './tokens';
import {
  countActiveDevSeeded,
  createUser,
  disableUser,
  enableUser,
  findUserById,
  findUserByEmail,
  getPreferences,
  hasUsableAdmin,
  linkOidcIdentity,
  listUsers,
  setPreferences,
  setUserRole,
} from './users';

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

const LIST = { idleMs: 3600_000, absoluteMs: 86_400_000 };
const rejects = (p: Promise<unknown>, statusCode: number, code?: string) =>
  assert.rejects(p, (e: { statusCode?: number; code?: string }) => e.statusCode === statusCode && (code === undefined || e.code === code));

async function addInvite(db: TestDatabase, userId: string, expiresSql: 'live' | 'expired' = 'live') {
  const hash = hashToken(`${userId}-${expiresSql}-${Math.random()}`);
  await db.sql`insert into studio.one_time_links (user_id, purpose, token_hash, expires_at)
    values (${userId}, 'invite', ${hash}, now() + ${expiresSql === 'live' ? '1 hour' : '-1 hour'}::interval)`;
}

test('createUser lowercases email and rejects case-insensitive duplicates', () =>
  withDb(async (db) => {
    const a = await createUser(db.sql, { email: 'a@example.com', displayName: 'A', role: 'editor', status: 'active' });
    assert.equal(a.email, 'a@example.com');
    assert.ok(a.activatedAt);
    await rejects(createUser(db.sql, { email: 'A@Example.com', displayName: 'B', role: 'editor', status: 'active' }), 409, 'DUPLICATE_EMAIL');
    await rejects(createUser(db.sql, { email: 'nope', displayName: 'B', role: 'editor', status: 'active' }), 400);
    await rejects(createUser(db.sql, { email: 'c@example.com', displayName: '  ', role: 'editor', status: 'active' }), 400);
    assert.equal((await findUserByEmail(db.sql, 'A@EXAMPLE.com'))?.id, a.id);
    assert.equal(await findUserById(db.sql, 'not-a-uuid'), null);
    assert.equal(await findUserById(db.sql, '-'.repeat(36)), null); // IN-A02: was a 22P02 cast error
  }));

test('last active admin cannot be demoted or disabled', () =>
  withDb(async (db) => {
    const { user: a } = await createTestUser(db.sql, { role: 'admin' });
    const { user: b } = await createTestUser(db.sql, { role: 'admin' });
    await setUserRole(db.sql, b.id, 'editor');
    await rejects(setUserRole(db.sql, a.id, 'editor'), 409, 'LAST_ADMIN');
    await rejects(disableUser(db.sql, a.id), 409, 'LAST_ADMIN');
  }));

test('concurrent disables leave exactly one active admin', () =>
  withDb(async (db) => {
    const admins = [];
    for (let i = 0; i < 3; i++) admins.push((await createTestUser(db.sql, { role: 'admin' })).user);
    const results = await Promise.allSettled(admins.map((u) => disableUser(db.sql, u.id)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.equal((rejected[0].reason as { code: string }).code, 'LAST_ADMIN');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int n from studio.users where role='admin' and status='active'`;
    assert.equal(n, 1);
  }));

test('disableUser revokes sessions, tokens and pending links', () =>
  withDb(async (db) => {
    await createTestUser(db.sql, { role: 'admin' });
    const { user } = await createTestUser(db.sql);
    await db.sql`insert into studio.sessions (user_id, token_hash, method) values (${user.id}, ${hashToken('s1')}, 'password'), (${user.id}, ${hashToken('s2')}, 'password')`;
    await db.sql`insert into studio.mcp_tokens (user_id, name, prefix, token_hash) values (${user.id}, 'n', 'mm_abcdef', ${hashToken('t1')})`;
    await addInvite(db, user.id);
    const out = await disableUser(db.sql, user.id);
    assert.equal(out.user.status, 'disabled');
    assert.equal(out.sessionsRevoked, 2);
    assert.equal(out.tokensRevoked, 1);
    const [s] = await db.sql`select count(*)::int n from studio.sessions where user_id=${user.id} and revoked_at is not null and revoked_reason='disabled'`;
    assert.equal(s.n, 2);
    const [l] = await db.sql`select count(*)::int n from studio.one_time_links where user_id=${user.id} and revoked_at is null`;
    assert.equal(l.n, 0);
  }));

test('enableUser restores active or invited depending on credentials', () =>
  withDb(async (db) => {
    await createTestUser(db.sql, { role: 'admin' });
    const { user: withPw } = await createTestUser(db.sql);
    const { user: noPw } = await createTestUser(db.sql, { password: null, status: 'invited' });
    await disableUser(db.sql, withPw.id);
    await disableUser(db.sql, noPw.id);
    assert.equal((await enableUser(db.sql, withPw.id)).status, 'active');
    assert.equal((await enableUser(db.sql, noPw.id)).status, 'invited');
    const linked = await linkOidcIdentity(db.sql, noPw.id, 'https://idp', 'sub-1');
    assert.equal(linked?.status, 'active');
    assert.equal(await linkOidcIdentity(db.sql, noPw.id, 'https://idp', 'sub-2'), null);
  }));

test('listUsers derives access state, filters and escapes wildcards', () =>
  withDb(async (db) => {
    const { user: active } = await createTestUser(db.sql, { displayName: 'Active One', role: 'admin' });
    const { user: inv } = await createTestUser(db.sql, { displayName: 'Invited', password: null, status: 'invited' });
    const { user: exp } = await createTestUser(db.sql, { displayName: 'Expired', password: null, status: 'invited' });
    const { user: dis } = await createTestUser(db.sql, { displayName: '100%_done', status: 'disabled' });
    await addInvite(db, inv.id, 'live');
    await addInvite(db, exp.id, 'expired');
    const all = await listUsers(db.sql, { ...LIST, filter: 'all' });
    const state = (id: string) => all.find((u) => u.id === id)?.accessState;
    assert.equal(state(active.id), 'active');
    assert.equal(state(inv.id), 'invited');
    assert.equal(state(exp.id), 'invite_expired');
    assert.equal(state(dis.id), 'disabled');
    const invited = await listUsers(db.sql, { ...LIST, filter: 'invited' });
    assert.deepEqual(invited.map((u) => u.id).sort(), [exp.id, inv.id].sort());
    assert.equal((await listUsers(db.sql, { ...LIST, query: 'ACTIVE ONE' })).length, 1);
    assert.equal((await listUsers(db.sql, { ...LIST, query: '%' })).length, 1);
    assert.equal((await listUsers(db.sql, { ...LIST, query: '_' })).length, 1);
    assert.equal((await listUsers(db.sql, { ...LIST, query: 'x%x' })).length, 0);
  }));

test('hasUsableAdmin and countActiveDevSeeded', () =>
  withDb(async (db) => {
    assert.equal(await hasUsableAdmin(db.sql), false);
    const { user: inv } = await createTestUser(db.sql, { role: 'admin', password: null, status: 'invited' });
    await addInvite(db, inv.id, 'expired');
    assert.equal(await hasUsableAdmin(db.sql), false);
    await addInvite(db, inv.id, 'live');
    assert.equal(await hasUsableAdmin(db.sql), true);
    await db.sql`delete from studio.one_time_links`;
    await createTestUser(db.sql, { role: 'admin' });
    assert.equal(await hasUsableAdmin(db.sql), true);
    assert.equal(await countActiveDevSeeded(db.sql), 0);
    await createUser(db.sql, { email: 'dev@example.test', displayName: 'Dev', role: 'admin', status: 'active', devSeeded: true });
    assert.equal(await countActiveDevSeeded(db.sql), 1);
  }));

test('onCommit failure rolls the role change back', () =>
  withDb(async (db) => {
    await createTestUser(db.sql, { role: 'admin' });
    const { user } = await createTestUser(db.sql, { role: 'admin' });
    await assert.rejects(
      setUserRole(db.sql, user.id, 'editor', {
        onCommit: async () => {
          throw new Error('audit failed');
        },
      }),
    );
    assert.equal((await findUserById(db.sql, user.id))?.role, 'admin');
  }));

test('preferences round-trip and reject invalid shapes', () =>
  withDb(async (db) => {
    const { user } = await createTestUser(db.sql);
    assert.deepEqual(await getPreferences(db.sql, user.id), { view: { activeTopicId: null, activeStage: null } });
    await setPreferences(db.sql, user.id, { view: { activeTopicId: 13, activeStage: 4 } });
    assert.deepEqual(await getPreferences(db.sql, user.id), { view: { activeTopicId: 13, activeStage: 4 } });
    await setPreferences(db.sql, user.id, { view: { activeTopicId: null, activeStage: 'playbook' } });
    await rejects(setPreferences(db.sql, user.id, { view: { activeTopicId: -1, activeStage: 9 } }), 400);
    await rejects(setPreferences(db.sql, user.id, { view: { activeTopicId: 1, activeStage: 1 }, extra: 1 }), 400);
  }));
