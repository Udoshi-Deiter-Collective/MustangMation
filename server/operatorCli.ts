import postgres from 'postgres';
import type { Role } from '../src/types/auth';
import { recordAudit } from './auth/audit';
import { ACCOUNT_MESSAGES, AccountError } from './auth/errors';
import { buildLinkUrl, issueLink } from './auth/oneTimeLinks';
import { revokeUserSessions, sessionLifetimes } from './auth/sessions';
import { createUser, disableUser, findUserByEmail, listUsers, type UserRow } from './auth/users';
import { normalizeEmail } from './auth/email';
import { USERS_LOCK } from './db/locks';
import type { Sql } from './db/pool';

const OPERATOR = { kind: 'operator' } as const;

/** Same inline privileged URL as db:migrate (D-06); callers run assertSchemaCurrent(sql) first. */
export function openOperatorSql(): Sql {
  const url = process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('Set DATABASE_MIGRATION_URL (or DATABASE_URL) to run operator commands.');
  return postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-operator' } });
}

export function resolveLinkOrigin(flag?: string): string {
  const raw = flag?.trim() || process.env.STUDIO_ORIGIN?.trim() || `http://localhost:${process.env.PORT?.trim() || 3000}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid origin "${raw}". Use a full URL such as https://studio.example.net.`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error(`Invalid origin "${raw}". Use an http(s) URL without a path.`);
  }
  return url.origin;
}

export interface OperatorLink {
  url: string;
  expiresAt: Date;
}

export async function operatorCreateUser(
  sql: Sql,
  input: { email: string; name: string; role: Role; origin: string },
): Promise<{ user: UserRow; link: OperatorLink }> {
  return sql.begin(async (tx) => {
    const user = await createUser(tx, { email: input.email, displayName: input.name, role: input.role, status: 'invited', createdBy: null });
    const link = await issueLink(tx, { userId: user.id, purpose: 'invite', createdBy: null });
    await recordAudit(tx, {
      action: 'user.invited',
      outcome: 'success',
      actor: OPERATOR,
      method: 'cli',
      target: { type: 'user', id: user.id, label: user.email },
      details: { command: 'create', role: input.role },
    });
    return { user, link: { url: buildLinkUrl(input.origin, 'invite', link.token), expiresAt: link.expiresAt } };
  }) as Promise<{ user: UserRow; link: OperatorLink }>;
}

export async function operatorResetUser(
  sql: Sql,
  input: { email: string; origin: string; promoteAdmin?: boolean },
): Promise<{ user: UserRow; link: OperatorLink; purpose: 'invite' | 'reset' }> {
  const email = normalizeEmail(input.email);
  const promote = input.promoteAdmin === true;
  const result = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${USERS_LOCK})`;
    const found = email ? await findUserByEmail(tx, email) : null;
    if (!found) throw Object.assign(new Error('No account with that email.'), { statusCode: 404 });
    const rows = await tx<{ id: string; status: 'invited' | 'active' | 'disabled' }[]>`
      update studio.users set updated_at = now(),
        role = ${promote ? 'admin' : found.role},
        disabled_at = null,
        status = case when status = 'disabled' or status = 'invited'
          then (case when password_hash is not null or oidc_subject is not null then 'active' else 'invited' end)
          else status end
      where id = ${found.id} returning id, status`;
    const purpose: 'invite' | 'reset' = rows[0].status === 'invited' ? 'invite' : 'reset';
    await revokeUserSessions(tx, found.id, 'operator');
    const link = await issueLink(tx, { userId: found.id, purpose, createdBy: null });
    await recordAudit(tx, {
      action: 'operator.recovery',
      outcome: 'success',
      actor: OPERATOR,
      method: 'cli',
      target: { type: 'user', id: found.id, label: found.email },
      details: { command: 'reset', promoted: promote },
    });
    const user = (await findUserByEmail(tx, found.email)) as UserRow;
    return { user, purpose, link: { url: buildLinkUrl(input.origin, purpose, link.token), expiresAt: link.expiresAt } };
  });
  return result as { user: UserRow; link: OperatorLink; purpose: 'invite' | 'reset' };
}

export async function operatorDisableUser(sql: Sql, emailInput: string): Promise<UserRow> {
  const user = await findUserByEmail(sql, emailInput);
  if (!user) throw Object.assign(new Error('No account with that email.'), { statusCode: 404 });
  const res = await disableUser(sql, user.id, {
    operator: true,
    onCommit: (tx, updated) =>
      recordAudit(tx, {
        action: 'user.disabled',
        outcome: 'success',
        actor: OPERATOR,
        method: 'cli',
        target: { type: 'user', id: updated.id, label: updated.email },
        details: { command: 'disable' },
      }),
  });
  return res.user;
}

export interface OperatorUserRow {
  email: string;
  displayName: string;
  role: Role;
  accessState: string;
  lastActiveAt: Date | null;
}

export async function operatorListUsers(sql: Sql): Promise<OperatorUserRow[]> {
  const rows = await listUsers(sql, { filter: 'all', ...sessionLifetimes() });
  return rows.map((r) => ({
    email: r.email,
    displayName: r.displayName,
    role: r.role,
    accessState: r.accessState,
    lastActiveAt: r.lastActiveAt,
  }));
}

export { ACCOUNT_MESSAGES, AccountError };
