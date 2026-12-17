import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createTestUser } from '../testSupport/authHarness';
import { buildLinkUrl, consumeLink, inspectLink, issueLink, linkTtlHours } from './oneTimeLinks';
import { hashToken } from './tokens';
import { hashPassword } from './passwords';
import { disableUser, linkOidcIdentity, setUserPassword } from './users';

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}
const issue = (db: TestDatabase, userId: string, purpose: 'invite' | 'reset' = 'invite') =>
  db.sql.begin((tx) => issueLink(tx, { userId, purpose, createdBy: null }));

const invitedUser = async (db: TestDatabase) => (await createTestUser(db.sql, { status: 'invited', password: null })).user;

test('issueLink stores only the hash and re-issuing revokes the previous link', () =>
  withDb(async (db) => {
    const user = await invitedUser(db);
    const first = await issue(db, user.id);
    assert.equal(first.token.length, 43);
    const rows = await db.sql<{ token_hash: string }[]>`select token_hash from studio.one_time_links`;
    assert.deepEqual(rows.map((r) => r.token_hash), [hashToken(first.token)]);
    const second = await issue(db, user.id);
    assert.deepEqual(await inspectLink(db.sql, first.token), { state: 'invalid' });
    assert.equal((await inspectLink(db.sql, second.token)).state, 'valid');
  }));

test('inspectLink states', () =>
  withDb(async (db) => {
    const { user } = await createTestUser(db.sql);
    await createTestUser(db.sql, { role: 'admin' });
    assert.deepEqual(await inspectLink(db.sql, 'short'), { state: 'invalid' });
    assert.deepEqual(await inspectLink(db.sql, 'A'.repeat(43)), { state: 'invalid' });
    const l = await issue(db, user.id, 'reset');
    const ok = await inspectLink(db.sql, l.token);
    assert.equal(ok.state === 'valid' && ok.purpose, 'reset');
    await db.sql`update studio.one_time_links set expires_at = now() - interval '1 minute'`;
    assert.deepEqual(await inspectLink(db.sql, l.token), { state: 'expired' });
    const l2 = await issue(db, user.id, 'reset');
    await db.sql.begin((tx) => consumeLink(tx, l2.token));
    assert.deepEqual(await inspectLink(db.sql, l2.token), { state: 'used' });
    const l3 = await issue(db, user.id, 'reset');
    await disableUser(db.sql, user.id);
    assert.deepEqual(await inspectLink(db.sql, l3.token), { state: 'invalid' });
  }));

test('consumeLink is single-use and enforces expiry', () =>
  withDb(async (db) => {
    const user = await invitedUser(db);
    const l = await issue(db, user.id);
    const out = await db.sql.begin((tx) => consumeLink(tx, l.token));
    assert.equal(out.user.id, user.id);
    await assert.rejects(db.sql.begin((tx) => consumeLink(tx, l.token)), (e: { statusCode: number; code: string }) => e.statusCode === 409 && e.code === 'LINK_USED');
    const l2 = await issue(db, user.id);
    await db.sql`update studio.one_time_links set expires_at = now() - interval '1 minute' where used_at is null`;
    await assert.rejects(db.sql.begin((tx) => consumeLink(tx, l2.token)), (e: { statusCode: number; code: string }) => e.statusCode === 410 && e.code === 'LINK_EXPIRED');
    await assert.rejects(db.sql.begin((tx) => consumeLink(tx, 'B'.repeat(43))), (e: { statusCode: number; code: string }) => e.statusCode === 404 && e.code === 'LINK_INVALID');
  }));

test('an invite link stops working once its account is active (WR-A01)', () =>
  withDb(async (db) => {
    const user = await invitedUser(db);
    const invite = await issue(db, user.id);
    assert.equal((await inspectLink(db.sql, invite.token)).state, 'valid');
    await setUserPassword(db.sql, user.id, await hashPassword('a-long-enough-passphrase'));
    assert.deepEqual(await inspectLink(db.sql, invite.token), { state: 'invalid' });
    await assert.rejects(db.sql.begin((tx) => consumeLink(tx, invite.token)), (e: { statusCode: number; code: string }) => e.statusCode === 404 && e.code === 'LINK_INVALID');
    // A reset link for the same, now active, account still works.
    const reset = await issue(db, user.id, 'reset');
    assert.equal((await inspectLink(db.sql, reset.token)).state, 'valid');
  }));

test('linking an SSO identity revokes the pending invite link (WR-A01)', () =>
  withDb(async (db) => {
    const user = await invitedUser(db);
    const invite = await issue(db, user.id);
    const linked = await linkOidcIdentity(db.sql, user.id, 'https://idp.example.test', 'sub-1');
    assert.equal(linked?.status, 'active');
    assert.deepEqual(await inspectLink(db.sql, invite.token), { state: 'invalid' });
    const [row] = await db.sql<{ revoked: boolean }[]>`select revoked_at is not null as revoked from studio.one_time_links where user_id = ${user.id}`;
    assert.equal(row.revoked, true);
  }));

test('linkTtlHours defaults and clamps; buildLinkUrl', () => {
  const saved = { i: process.env.INVITE_TTL_HOURS, r: process.env.RESET_TTL_HOURS };
  try {
    delete process.env.INVITE_TTL_HOURS;
    delete process.env.RESET_TTL_HOURS;
    assert.equal(linkTtlHours('invite'), 72);
    assert.equal(linkTtlHours('reset'), 24);
    process.env.INVITE_TTL_HOURS = '5';
    assert.equal(linkTtlHours('invite'), 5);
    process.env.INVITE_TTL_HOURS = '99999';
    assert.equal(linkTtlHours('invite'), 720);
    process.env.INVITE_TTL_HOURS = '0';
    assert.equal(linkTtlHours('invite'), 1);
    process.env.RESET_TTL_HOURS = '500';
    assert.equal(linkTtlHours('reset'), 168);
  } finally {
    if (saved.i === undefined) delete process.env.INVITE_TTL_HOURS; else process.env.INVITE_TTL_HOURS = saved.i;
    if (saved.r === undefined) delete process.env.RESET_TTL_HOURS; else process.env.RESET_TTL_HOURS = saved.r;
  }
  assert.equal(buildLinkUrl('https://studio.example.net/', 'invite', 'T'), 'https://studio.example.net/invite/T');
});
