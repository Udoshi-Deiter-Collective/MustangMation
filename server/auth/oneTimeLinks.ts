import type { LinkPurpose } from '../../src/types/auth';
import type { Sql, TxSql } from '../db/pool';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { LINK_TOKEN_RE, hashToken, newLinkToken } from './tokens';
import type { UserRow } from './users';
import { findUserById } from './users';

const TTL = {
  invite: { env: 'INVITE_TTL_HOURS', fallback: 72, max: 720 },
  reset: { env: 'RESET_TTL_HOURS', fallback: 24, max: 168 },
} as const;

export function linkTtlHours(purpose: LinkPurpose): number {
  const cfg = TTL[purpose];
  const raw = process.env[cfg.env]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? Math.min(cfg.max, Math.max(1, Math.floor(value))) : cfg.fallback;
}

export function buildLinkUrl(origin: string, purpose: LinkPurpose, token: string): string {
  return `${origin.replace(/\/+$/, '')}/${purpose}/${token}`;
}

export async function revokePendingLinks(sql: Sql | TxSql, userId: string): Promise<number> {
  const res = await (sql as Sql)`
    update studio.one_time_links set revoked_at = now() where user_id = ${userId} and used_at is null and revoked_at is null`;
  return res.count;
}

/** Re-issuing revokes the previous pending link. The plaintext token is returned once; only its hash is stored. */
export async function issueLink(
  tx: TxSql,
  input: { userId: string; purpose: LinkPurpose; createdBy: string | null },
): Promise<{ id: string; token: string; expiresAt: Date }> {
  await revokePendingLinks(tx, input.userId);
  const token = newLinkToken();
  const hours = linkTtlHours(input.purpose);
  const rows = await tx<{ id: string; expires_at: Date }[]>`
    insert into studio.one_time_links (user_id, purpose, token_hash, created_by, expires_at)
    values (${input.userId}, ${input.purpose}, ${hashToken(token)}, ${input.createdBy}, now() + make_interval(hours => ${hours}))
    returning id, expires_at`;
  return { id: rows[0].id, token, expiresAt: rows[0].expires_at };
}

interface LinkRow {
  id: string;
  user_id: string;
  purpose: LinkPurpose;
  used_at: Date | null;
  revoked_at: Date | null;
  expired: boolean;
}

export type LinkInspection =
  | { state: 'valid'; linkId: string; purpose: LinkPurpose; user: UserRow }
  | { state: 'expired' | 'used' | 'invalid' };

async function load(sql: Sql, token: unknown, lock: boolean): Promise<LinkRow | null> {
  if (typeof token !== 'string' || !LINK_TOKEN_RE.test(token)) return null;
  const hash = hashToken(token);
  const rows = lock
    ? await sql<LinkRow[]>`select id, user_id, purpose, used_at, revoked_at, expires_at <= now() as expired
        from studio.one_time_links where token_hash = ${hash} for update`
    : await sql<LinkRow[]>`select id, user_id, purpose, used_at, revoked_at, expires_at <= now() as expired
        from studio.one_time_links where token_hash = ${hash}`;
  return rows[0] ?? null;
}

/** Disabled accounts take no link; an invite only ever activates an account that is still invited (WR-A01). */
function usableFor(purpose: LinkPurpose, user: UserRow | null): user is UserRow {
  if (!user || user.status === 'disabled') return false;
  return purpose !== 'invite' || user.status === 'invited';
}

export async function inspectLink(sql: Sql | TxSql, token: unknown): Promise<LinkInspection> {
  const link = await load(sql as Sql, token, false);
  if (!link || link.revoked_at) return { state: 'invalid' };
  if (link.used_at) return { state: 'used' };
  if (link.expired) return { state: 'expired' };
  const user = await findUserById(sql, link.user_id);
  if (!usableFor(link.purpose, user)) return { state: 'invalid' };
  return { state: 'valid', linkId: link.id, purpose: link.purpose, user };
}

/** Single use: the row is locked, validated and marked used in the caller's transaction. */
export async function consumeLink(tx: TxSql, token: unknown): Promise<{ linkId: string; purpose: LinkPurpose; user: UserRow }> {
  const link = await load(tx as unknown as Sql, token, true);
  if (!link || link.revoked_at) throw new AccountError(404, 'LINK_INVALID', ACCOUNT_MESSAGES.LINK_INVALID);
  if (link.used_at) throw new AccountError(409, 'LINK_USED', ACCOUNT_MESSAGES.LINK_USED);
  if (link.expired) throw new AccountError(410, 'LINK_EXPIRED', ACCOUNT_MESSAGES.LINK_EXPIRED);
  const user = await findUserById(tx, link.user_id);
  if (!usableFor(link.purpose, user)) throw new AccountError(404, 'LINK_INVALID', ACCOUNT_MESSAGES.LINK_INVALID);
  await tx`update studio.one_time_links set used_at = now() where id = ${link.id}`;
  return { linkId: link.id, purpose: link.purpose, user };
}
