import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Sql } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { AccountError } from './errors';
import { createMcpToken, listMcpTokens, resolveMcpToken, revokeMcpToken, revokeUserMcpTokens } from './mcpTokens';
import { hashToken, MCP_TOKEN_RE } from './tokens';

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
async function user(status = 'active'): Promise<string> {
  seq += 1;
  const [r] = await sql<{ id: string }[]>`
    insert into studio.users (email, display_name, role, status) values (${`m${seq}@ex.co`}, 'M', 'editor', ${status}) returning id`;
  return r.id;
}

const code = (c: string, status: number) => (e: unknown) => e instanceof AccountError && e.code === c && e.statusCode === status;

test('create stores only hash and prefix; secret shown once', async () => {
  const uid = await user();
  const { token, secret } = await createMcpToken(sql, uid, ' Claude Desktop laptop ');
  assert.equal(token.name, 'Claude Desktop laptop');
  assert.match(secret, MCP_TOKEN_RE);
  assert.equal(token.lastUsedAt, null);
  const [row] = await sql<{ token_hash: string; prefix: string }[]>`select token_hash, prefix from studio.mcp_tokens where id = ${token.id}`;
  assert.equal(row.token_hash, hashToken(secret));
  assert.equal(row.prefix, secret.slice(0, 9));
  const listed = await listMcpTokens(sql, uid);
  assert.equal(listed.length, 1);
  assert.equal(JSON.stringify(listed).includes(secret), false);
  assert.equal('token_hash' in listed[0], false);
});

test('duplicate names, blank names, reuse after revoke, cap', async () => {
  const uid = await user();
  const { token } = await createMcpToken(sql, uid, 'Laptop');
  await assert.rejects(() => createMcpToken(sql, uid, 'laptop'), (e: unknown) => {
    return code('DUPLICATE_TOKEN_NAME', 409)(e) && (e as Error).message === 'You already have a token with that name.';
  });
  // WR-C06: an invalid name has its own code, so the client never shows the duplicate-name message for it.
  for (const bad of ['   ', '', 'x'.repeat(61), 42]) {
    await assert.rejects(() => createMcpToken(sql, uid, bad), (e: unknown) => {
      return code('INVALID_TOKEN_NAME', 400)(e) && (e as Error).message === 'Give the token a name of 1 to 60 characters.';
    });
  }
  assert.equal((await createMcpToken(sql, uid, 'y'.repeat(60))).token.name.length, 60);
  assert.equal(await revokeMcpToken(sql, uid, token.id, 'user'), true);
  await createMcpToken(sql, uid, 'Laptop');
  for (let i = 0; i < 18; i += 1) await createMcpToken(sql, uid, `t${i}`);
  await assert.rejects(() => createMcpToken(sql, uid, 'one-too-many'), code('TOO_MANY_TOKENS', 409));
});

test('the 20-token cap holds under concurrent creates (IN-A06)', async () => {
  const uid = await user();
  for (let i = 0; i < 15; i += 1) await createMcpToken(sql, uid, `seed${i}`);
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => createMcpToken(sql, uid, `race${i}`)));
  const created = results.filter((r) => r.status === 'fulfilled').length;
  assert.equal(created, 5);
  for (const r of results) if (r.status === 'rejected') assert.ok(code('TOO_MANY_TOKENS', 409)(r.reason));
  const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from studio.mcp_tokens where user_id = ${uid} and revoked_at is null`;
  assert.equal(n, 20);
});

test('IDOR: another user cannot revoke; resolve works only while active', async () => {
  const owner = await user();
  const other = await user();
  const { token, secret } = await createMcpToken(sql, owner, 'a');
  assert.equal(await revokeMcpToken(sql, other, token.id, 'user'), false);
  assert.equal(await revokeMcpToken(sql, owner, 'bad-id', 'user'), false);
  const r = await resolveMcpToken(sql, secret);
  assert.equal(r?.user.id, owner);
  assert.equal(r?.tokenId, token.id);
  assert.equal(await revokeMcpToken(sql, owner, token.id, 'user'), true);
  assert.equal(await resolveMcpToken(sql, secret), null);
});

test('resolve rejects malformed, unknown, disabled and invited owners', async () => {
  assert.equal(await resolveMcpToken(sql, 'mm_short'), null);
  assert.equal(await resolveMcpToken(sql, `mm_${'A'.repeat(43)}`), null);
  const uid = await user();
  const { secret } = await createMcpToken(sql, uid, 'x');
  await sql`update studio.users set status = 'disabled' where id = ${uid}`;
  assert.equal(await resolveMcpToken(sql, secret), null);
  await sql`update studio.users set status = 'invited' where id = ${uid}`;
  assert.equal(await resolveMcpToken(sql, secret), null);
  await sql`update studio.users set status = 'active' where id = ${uid}`;
  assert.ok(await resolveMcpToken(sql, secret));
});

test('last_used_at updates at most once per 5 minutes', async () => {
  const uid = await user();
  const { token, secret } = await createMcpToken(sql, uid, 'x');
  await resolveMcpToken(sql, secret);
  const [a] = await sql<{ t: Date }[]>`select last_used_at as t from studio.mcp_tokens where id = ${token.id}`;
  assert.ok(a.t);
  await resolveMcpToken(sql, secret);
  const [b] = await sql<{ t: Date }[]>`select last_used_at as t from studio.mcp_tokens where id = ${token.id}`;
  assert.equal(b.t.getTime(), a.t.getTime());
});

test('revokeUserMcpTokens revokes all and returns count', async () => {
  const uid = await user();
  await createMcpToken(sql, uid, 'a');
  await createMcpToken(sql, uid, 'b');
  assert.equal(await revokeUserMcpTokens(sql, uid, 'admin'), 2);
  assert.equal((await listMcpTokens(sql, uid)).length, 0);
});
