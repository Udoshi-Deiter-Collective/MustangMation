import type { McpTokenCreated, McpTokenSummary, Role } from '../../src/types/auth';
import { isUniqueViolation } from '../db/errors';
import type { Sql, TxSql } from '../db/pool';
import { logSwallowedError } from '../logger';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { hashToken, MCP_TOKEN_RE, newMcpToken, safeEqualHex } from './tokens';

type Db = Sql | TxSql;

const MAX_ACTIVE_TOKENS = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  created_at: Date;
  last_used_at: Date | null;
}

const toSummary = (r: TokenRow): McpTokenSummary => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
});

export const MAX_TOKEN_NAME_LENGTH = 60;

/**
 * The cap is counted under a lock on the owner's row, inside a transaction (or a savepoint when the caller already
 * holds one), so concurrent creates cannot exceed it (IN-A06).
 */
export async function createMcpToken(sql: Db, userId: string, rawName: unknown): Promise<McpTokenCreated> {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length < 1 || name.length > MAX_TOKEN_NAME_LENGTH) {
    throw new AccountError(400, 'INVALID_TOKEN_NAME', ACCOUNT_MESSAGES.INVALID_TOKEN_NAME);
  }
  const created = await (sql as Sql).begin(async (tx) => {
    await tx`select id from studio.users where id = ${userId} for update`;
    const [{ n }] = await tx<{ n: number }[]>`
      select count(*)::int as n from studio.mcp_tokens where user_id = ${userId} and revoked_at is null`;
    if (n >= MAX_ACTIVE_TOKENS) {
      throw new AccountError(409, 'TOO_MANY_TOKENS', 'You have too many active tokens. Revoke one you no longer use first.');
    }
    const { secret, prefix } = newMcpToken();
    try {
      const [row] = await tx<TokenRow[]>`
        insert into studio.mcp_tokens (user_id, name, prefix, token_hash)
        values (${userId}, ${name}, ${prefix}, ${hashToken(secret)})
        returning id, name, prefix, created_at, last_used_at`;
      return { token: toSummary(row), secret };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AccountError(409, 'DUPLICATE_TOKEN_NAME', ACCOUNT_MESSAGES.DUPLICATE_TOKEN_NAME);
      throw err;
    }
  });
  return created as McpTokenCreated;
}

export async function listMcpTokens(sql: Db, userId: string): Promise<McpTokenSummary[]> {
  const rows = await sql<TokenRow[]>`
    select id, name, prefix, created_at, last_used_at from studio.mcp_tokens
    where user_id = ${userId} and revoked_at is null order by created_at desc`;
  return rows.map(toSummary);
}

/** Constrained to the owner: another user's id behaves exactly like an unknown id. */
export async function revokeMcpToken(
  sql: Db,
  userId: string,
  tokenId: string,
  reason: 'user' | 'admin' | 'operator',
): Promise<boolean> {
  if (!UUID_RE.test(tokenId)) return false;
  const rows = await sql`
    update studio.mcp_tokens set revoked_at = now(), revoked_reason = ${reason}
    where id = ${tokenId} and user_id = ${userId} and revoked_at is null returning id`;
  return rows.length > 0;
}

export async function revokeUserMcpTokens(sql: Db, userId: string, reason: 'user' | 'admin' | 'disabled' | 'operator'): Promise<number> {
  const rows = await sql`
    update studio.mcp_tokens set revoked_at = now(), revoked_reason = ${reason}
    where user_id = ${userId} and revoked_at is null returning id`;
  return rows.length;
}

export async function resolveMcpToken(
  sql: Db,
  secret: string,
): Promise<{ tokenId: string; user: { id: string; email: string; displayName: string; role: Role } } | null> {
  if (!MCP_TOKEN_RE.test(secret)) return null;
  const digest = hashToken(secret);
  const [row] = await sql<
    { id: string; token_hash: string; last_used_at: Date | null; user_id: string; email: string; display_name: string; role: Role }[]
  >`
    select t.id, t.token_hash, t.last_used_at, u.id as user_id, u.email, u.display_name, u.role
    from studio.mcp_tokens t
    join studio.users u on u.id = t.user_id
    where t.token_hash = ${digest} and t.revoked_at is null and u.status = 'active'`;
  if (!row || !safeEqualHex(row.token_hash, digest)) return null;

  try {
    await sql`
      update studio.mcp_tokens set last_used_at = now()
      where id = ${row.id} and (last_used_at is null or last_used_at < now() - interval '5 minutes')`;
  } catch (err) {
    logSwallowedError(err, 'mcp token last-used bookkeeping failed', { tokenId: row.id });
  }
  return { tokenId: row.id, user: { id: row.user_id, email: row.email, displayName: row.display_name, role: row.role } };
}
