import { z } from 'zod';
import type { AccessState, AccountPreferences, AccountStatus, Role, SessionUser, UserSummary } from '../../src/types/auth';
import { accountWorkspaceId } from '../db/accountWorkspaces';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import { isUniqueViolation, toStorageError } from '../db/errors';
import { USERS_LOCK } from '../db/locks';
import type { Sql, TxSql } from '../db/pool';
import { normalizeEmail } from './email';
import { ACCOUNT_MESSAGES, AccountError } from './errors';

export interface UserRow {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: AccountStatus;
  passwordHash: string | null;
  oidcIssuer: string | null;
  oidcSubject: string | null;
  devSeeded: boolean;
  preferences: Record<string, unknown>;
  createdAt: Date;
  activatedAt: Date | null;
  disabledAt: Date | null;
  lastActiveAt: Date | null;
}

interface DbUser {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  status: AccountStatus;
  password_hash: string | null;
  oidc_issuer: string | null;
  oidc_subject: string | null;
  dev_seeded: boolean;
  preferences: Record<string, unknown>;
  created_at: Date;
  activated_at: Date | null;
  disabled_at: Date | null;
  last_active_at: Date | null;
}

function mapUser(row: DbUser): UserRow {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    passwordHash: row.password_hash,
    oidcIssuer: row.oidc_issuer,
    oidcSubject: row.oidc_subject,
    devSeeded: row.dev_seeded,
    preferences: row.preferences ?? {},
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    disabledAt: row.disabled_at,
    lastActiveAt: row.last_active_at,
  };
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MutationOpts {
  /** Runs inside the transaction just before commit so the caller can write its audit row atomically (fail closed). */
  onCommit?: (tx: TxSql, user: UserRow) => Promise<void>;
}

export interface CreateUserInput {
  email: string;
  displayName: string;
  role: Role;
  status: AccountStatus;
  passwordHash?: string | null;
  devSeeded?: boolean;
  createdBy?: string | null;
}

/** Works with a plain connection or a transaction. */
export async function createUser(sql: Sql | TxSql, input: CreateUserInput): Promise<UserRow> {
  const email = normalizeEmail(input.email);
  if (!email) throw badRequest('Enter a valid email address.');
  const displayName = (input.displayName ?? '').trim();
  if (displayName.length < 1 || displayName.length > 80) throw badRequest('Enter a name of 1 to 80 characters.');
  const q = sql as Sql;
  try {
    const rows = await q<DbUser[]>`
      insert into studio.users (email, display_name, role, status, password_hash, dev_seeded, created_by, activated_at)
      values (${email}, ${displayName}, ${input.role}, ${input.status}, ${input.passwordHash ?? null},
        ${input.devSeeded ?? false}, ${input.createdBy ?? null}, ${input.status === 'active' ? q`now()` : null})
      returning *`;
    return mapUser(rows[0]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AccountError(409, 'DUPLICATE_EMAIL', ACCOUNT_MESSAGES.DUPLICATE_EMAIL);
    throw toStorageError(err);
  }
}

export async function findUserByEmail(sql: Sql | TxSql, email: string): Promise<UserRow | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const rows = await (sql as Sql)<DbUser[]>`select * from studio.users where email = ${normalized}`;
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function findUserById(sql: Sql | TxSql, id: string): Promise<UserRow | null> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const rows = await (sql as Sql)<DbUser[]>`select * from studio.users where id = ${id}`;
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function findUserByOidc(sql: Sql | TxSql, issuer: string, subject: string): Promise<UserRow | null> {
  const rows = await (sql as Sql)<DbUser[]>`
    select * from studio.users where oidc_issuer = ${issuer} and oidc_subject = ${subject}`;
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function setUserPassword(sql: Sql | TxSql, userId: string, passwordHash: string): Promise<void> {
  await (sql as Sql)`
    update studio.users set password_hash = ${passwordHash}, updated_at = now(),
      activated_at = case when status = 'invited' then coalesce(activated_at, now()) else activated_at end,
      status = case when status = 'invited' then 'active' else status end
    where id = ${userId}`;
}

async function lockAndLoad(tx: TxSql, userId: string): Promise<UserRow> {
  await tx`select pg_advisory_xact_lock(${USERS_LOCK})`;
  const rows = await tx<DbUser[]>`select * from studio.users where id = ${userId} for update`;
  if (!rows[0]) throw Object.assign(new Error('That account was not found.'), { statusCode: 404 });
  return mapUser(rows[0]);
}

async function assertNotLastAdmin(tx: TxSql, target: UserRow, opts: { operator?: boolean } = {}): Promise<void> {
  if (target.role !== 'admin' || target.status !== 'active') return;
  // The operator CLI may also count an invited admin with a live link as the replacement: that is the only way out
  // when the sole active admin is a dev-seeded account that production refuses to boot with (WR-A04).
  const replaced = opts.operator ? await hasUsableAdmin(tx, { excludeUserId: target.id }) : (await countActiveAdmins(tx)) > 1;
  if (!replaced) throw new AccountError(409, 'LAST_ADMIN', ACCOUNT_MESSAGES.LAST_ADMIN);
}

/** Opens its own transaction: pass a pool connection, not a transaction. */
export async function setUserRole(sql: Sql, userId: string, role: Role, opts: MutationOpts = {}): Promise<UserRow> {
  try {
    return await sql.begin(async (tx) => {
      const target = await lockAndLoad(tx, userId);
      if (role === 'editor') await assertNotLastAdmin(tx, target);
      const rows = await tx<DbUser[]>`update studio.users set role = ${role}, updated_at = now() where id = ${userId} returning *`;
      const updated = mapUser(rows[0]);
      await opts.onCommit?.(tx, updated);
      return updated;
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/** Opens its own transaction. Revokes sessions, MCP tokens and pending links atomically (AUTH-04). Accounts are never deleted. */
export async function disableUser(
  sql: Sql,
  userId: string,
  opts: MutationOpts & { operator?: boolean } = {},
): Promise<{ user: UserRow; sessionsRevoked: number; tokensRevoked: number }> {
  try {
    return await sql.begin(async (tx) => {
      const target = await lockAndLoad(tx, userId);
      await assertNotLastAdmin(tx, target, { operator: opts.operator });
      const rows = await tx<DbUser[]>`
        update studio.users set status = 'disabled', disabled_at = now(), updated_at = now() where id = ${userId} returning *`;
      const sessions = await tx`
        update studio.sessions set revoked_at = now(), revoked_reason = 'disabled' where user_id = ${userId} and revoked_at is null`;
      const tokens = await tx`
        update studio.mcp_tokens set revoked_at = now(), revoked_reason = 'disabled' where user_id = ${userId} and revoked_at is null`;
      await tx`
        update studio.one_time_links set revoked_at = now() where user_id = ${userId} and used_at is null and revoked_at is null`;
      const user = mapUser(rows[0]);
      await opts.onCommit?.(tx, user);
      return { user, sessionsRevoked: sessions.count, tokensRevoked: tokens.count };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/** Opens its own transaction. */
export async function enableUser(sql: Sql, userId: string, opts: MutationOpts = {}): Promise<UserRow> {
  try {
    return await sql.begin(async (tx) => {
      await lockAndLoad(tx, userId);
      const rows = await tx<DbUser[]>`
        update studio.users set updated_at = now(), disabled_at = null,
          status = case when password_hash is not null or oidc_subject is not null then 'active' else 'invited' end
        where id = ${userId} returning *`;
      const user = mapUser(rows[0]);
      await opts.onCommit?.(tx, user);
      return user;
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/**
 * First matching Authentik sign-in activates an invited account (D-07). Null when already linked or disabled.
 * Pending invite/reset links are revoked in the same statement: once SSO owns the account, a copied invite URL
 * must not be able to set a password on it (WR-A01).
 */
export async function linkOidcIdentity(sql: Sql | TxSql, userId: string, issuer: string, subject: string): Promise<UserRow | null> {
  const rows = await (sql as Sql)<DbUser[]>`
    with linked as (
      update studio.users set oidc_issuer = ${issuer}, oidc_subject = ${subject},
        activated_at = coalesce(activated_at, now()),
        status = case when status = 'invited' then 'active' else status end,
        updated_at = now()
      where id = ${userId} and oidc_subject is null and status <> 'disabled' returning *
    ), revoked as (
      update studio.one_time_links set revoked_at = now()
      where user_id in (select id from linked) and used_at is null and revoked_at is null
      returning id
    )
    select * from linked`;
  return rows[0] ? mapUser(rows[0]) : null;
}

export type UserFilter = 'all' | 'active' | 'invited' | 'disabled';

export interface UserSummaryRow extends UserRow {
  activeSessions: number;
  inviteExpiresAt: Date | null;
  accessState: AccessState;
}

export async function listUsers(
  sql: Sql | TxSql,
  opts: { query?: string; filter?: UserFilter; idleMs: number; absoluteMs: number },
): Promise<UserSummaryRow[]> {
  const q = sql as Sql;
  const idleSecs = opts.idleMs / 1000;
  const absSecs = opts.absoluteMs / 1000;
  const term = (opts.query ?? '').trim();
  const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await q<(DbUser & { active_sessions: number; invite_expires_at: Date | null; has_live_invite: boolean })[]>`
    select u.*,
      (select count(*)::int from studio.sessions s where s.user_id = u.id and s.revoked_at is null
        and s.last_seen_at > now() - make_interval(secs => ${idleSecs})
        and s.created_at > now() - make_interval(secs => ${absSecs})) as active_sessions,
      (select max(l.expires_at) from studio.one_time_links l where l.user_id = u.id and l.purpose = 'invite'
        and l.used_at is null and l.revoked_at is null) as invite_expires_at,
      exists (select 1 from studio.one_time_links l where l.user_id = u.id and l.purpose = 'invite'
        and l.used_at is null and l.revoked_at is null and l.expires_at > now()) as has_live_invite
    from studio.users u
    where (${term === '' ? true : q`(u.display_name ilike ${pattern} escape '\\' or u.email ilike ${pattern} escape '\\')`})
      and (${
        opts.filter === 'active' ? q`u.status = 'active'`
        : opts.filter === 'invited' ? q`u.status = 'invited'`
        : opts.filter === 'disabled' ? q`u.status = 'disabled'`
        : true
      })
    order by u.display_name, u.email
    limit 500`;
  return rows.map((row) => ({
    ...mapUser(row),
    activeSessions: row.active_sessions,
    inviteExpiresAt: row.invite_expires_at,
    accessState:
      row.status === 'disabled' ? 'disabled' : row.status === 'active' ? 'active' : row.has_live_invite ? 'invited' : 'invite_expired',
  }));
}

export async function countActiveAdmins(sql: Sql | TxSql): Promise<number> {
  const rows = await (sql as Sql)<{ n: number }[]>`
    select count(*)::int as n from studio.users where role = 'admin' and status = 'active'`;
  return rows[0].n;
}

/** True when someone can still sign in as admin: an active admin, or an invited admin with a live invite. */
export async function hasUsableAdmin(sql: Sql | TxSql, opts: { excludeUserId?: string } = {}): Promise<boolean> {
  const exclude = opts.excludeUserId ?? null;
  const rows = await (sql as Sql)<{ ok: boolean }[]>`
    select exists (
      select 1 from studio.users u where u.role = 'admin' and (${exclude}::uuid is null or u.id <> ${exclude}::uuid) and (
        u.status = 'active' or (u.status = 'invited' and exists (
          select 1 from studio.one_time_links l where l.user_id = u.id and l.purpose = 'invite'
            and l.used_at is null and l.revoked_at is null and l.expires_at > now()))
      )) as ok`;
  return rows[0].ok;
}

export async function countActiveDevSeeded(sql: Sql | TxSql): Promise<number> {
  const rows = await (sql as Sql)<{ n: number }[]>`
    select count(*)::int as n from studio.users where dev_seeded and status = 'active'`;
  return rows[0].n;
}

const DEFAULT_PREFERENCES: AccountPreferences = { view: { activeTopicId: null, activeStage: null } };

const preferencesSchema = z
  .object({
    view: z
      .object({
        activeTopicId: z.number().int().min(0).nullable(),
        activeStage: z.union([z.literal('home'), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal('calendar'), z.literal('catalogue'), z.literal('analytics'), z.literal('playbook')]).nullable(),
      })
      .strict(),
  })
  .strict();

export async function getPreferences(sql: Sql | TxSql, userId: string): Promise<AccountPreferences> {
  const rows = await (sql as Sql)<{ preferences: unknown }[]>`select preferences from studio.users where id = ${userId}`;
  const parsed = preferencesSchema.safeParse(rows[0]?.preferences);
  return parsed.success ? (parsed.data as AccountPreferences) : DEFAULT_PREFERENCES;
}

export async function setPreferences(sql: Sql | TxSql, userId: string, prefs: unknown): Promise<AccountPreferences> {
  const parsed = preferencesSchema.safeParse(prefs);
  if (!parsed.success) throw badRequest('Those preferences are not valid.');
  const q = sql as Sql;
  await q`update studio.users set preferences = ${q.json(parsed.data)}, updated_at = now() where id = ${userId}`;
  return parsed.data as AccountPreferences;
}

export async function toSessionUser(sql: Sql, row: UserRow): Promise<SessionUser> {
  const workspaceId = await accountWorkspaceId(sql, { userId: row.id, displayName: row.displayName });
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    legacyWorkspace: workspaceId === LEGACY_WORKSPACE_ID,
    signInMethods: { password: row.passwordHash !== null, oidc: row.oidcSubject !== null },
  };
}

export function toUserSummary(row: UserSummaryRow): UserSummary {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    status: row.status,
    accessState: row.accessState,
    inviteExpiresAt: row.inviteExpiresAt ? row.inviteExpiresAt.toISOString() : null,
    lastActiveAt: row.lastActiveAt ? row.lastActiveAt.toISOString() : null,
    activeSessions: row.activeSessions,
    signInMethods: { password: row.passwordHash !== null, oidc: row.oidcSubject !== null },
    createdAt: row.createdAt.toISOString(),
  };
}
