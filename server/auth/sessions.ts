import type { Request, Response } from 'express';
import type { AccountSession, AccountStatus, Role, SignInMethod } from '../../src/types/auth';
import type { Sql, TxSql } from '../db/pool';
import { logSwallowedError } from '../logger';
import { hashToken, newSessionToken, SESSION_TOKEN_RE } from './tokens';

type Db = Sql | TxSql;

export const SESSION_COOKIE = 'mm_session';
// Pre-Phase-3 in-memory session cookie: ignored, and cleared whenever a new session is set.
const LEGACY_COOKIE = 'mustangmation_session';
export const SESSION_TOUCH_MS = 5 * 60 * 1000;
export const REAUTH_WINDOW_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RevokeReason = 'sign_out' | 'user' | 'admin' | 'password_change' | 'reset' | 'disabled' | 'expired' | 'operator' | 'sign_in';

export interface SessionRow {
  id: string;
  userId: string;
  method: SignInMethod;
  device: string;
  createdAt: Date;
  lastSeenAt: Date;
  reauthAt: Date | null;
}

export interface SessionUserRow {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: AccountStatus;
  passwordHash: string | null;
  oidcSubject: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function envDays(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  const value = Number.isFinite(raw) && raw > 0 ? raw : fallback;
  return Math.min(max, Math.max(min, value));
}

export function sessionLifetimes(): { idleMs: number; absoluteMs: number } {
  const idleDays = envDays('SESSION_IDLE_DAYS', 30, 1, 365);
  const absoluteDays = Math.max(idleDays, envDays('SESSION_ABSOLUTE_DAYS', 90, 1, 730));
  return { idleMs: idleDays * DAY_MS, absoluteMs: absoluteDays * DAY_MS };
}

export function summarizeUserAgent(ua: string | undefined): string {
  if (!ua) return 'Unknown browser';
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /Firefox\/|FxiOS\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : null;
  if (!browser) return 'Unknown browser';
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux|X11/.test(ua)
            ? 'Linux'
            : null;
  return (os ? `${browser} on ${os}` : browser).slice(0, 120);
}

interface JoinedRow {
  id: string;
  user_id: string;
  method: SignInMethod;
  device: string;
  created_at: Date;
  last_seen_at: Date;
  reauth_at: Date | null;
  revoked_at: Date | null;
  u_email: string;
  u_display_name: string;
  u_role: Role;
  u_status: AccountStatus;
  u_password_hash: string | null;
  u_oidc_subject: string | null;
}

export async function createSession(
  sql: Db,
  { userId, method, userAgent }: { userId: string; method: SignInMethod; userAgent?: string },
): Promise<{ token: string; session: SessionRow }> {
  const token = newSessionToken();
  const device = summarizeUserAgent(userAgent);
  const [row] = await sql<{ id: string; created_at: Date; last_seen_at: Date }[]>`
    insert into studio.sessions (user_id, token_hash, method, device)
    values (${userId}, ${hashToken(token)}, ${method}, ${device})
    returning id, created_at, last_seen_at`;
  return {
    token,
    session: { id: row.id, userId, method, device, createdAt: row.created_at, lastSeenAt: row.last_seen_at, reauthAt: null },
  };
}

export type ResolveResult =
  | { ok: true; session: SessionRow; user: SessionUserRow }
  | { ok: false; reason: 'unknown' | 'revoked' | 'expired' | 'disabled' };

export async function resolveSessionToken(sql: Db, token: string | null): Promise<ResolveResult> {
  if (!token || !SESSION_TOKEN_RE.test(token)) return { ok: false, reason: 'unknown' };
  const [row] = await sql<JoinedRow[]>`
    select s.id, s.user_id, s.method, s.device, s.created_at, s.last_seen_at, s.reauth_at, s.revoked_at,
           u.email as u_email, u.display_name as u_display_name, u.role as u_role, u.status as u_status,
           u.password_hash as u_password_hash, u.oidc_subject as u_oidc_subject
    from studio.sessions s
    join studio.users u on u.id = s.user_id
    where s.token_hash = ${hashToken(token)}`;
  if (!row) return { ok: false, reason: 'unknown' };
  // Disabling revokes every session, so the status is checked first: only the cookie holder sees it, and the UI can
  // then say "account disabled" instead of "session ended" (WR-C08).
  if (row.u_status === 'disabled') return { ok: false, reason: 'disabled' };
  if (row.revoked_at) return { ok: false, reason: 'revoked' };
  if (row.u_status !== 'active') return { ok: false, reason: 'revoked' };

  const { idleMs, absoluteMs } = sessionLifetimes();
  const now = Date.now();
  if (now - row.last_seen_at.getTime() > idleMs || now - row.created_at.getTime() > absoluteMs) {
    await sql`update studio.sessions set revoked_at = now(), revoked_reason = 'expired' where id = ${row.id} and revoked_at is null`;
    return { ok: false, reason: 'expired' };
  }

  let lastSeenAt = row.last_seen_at;
  if (now - row.last_seen_at.getTime() > SESSION_TOUCH_MS) {
    try {
      const touched = await sql<{ last_seen_at: Date }[]>`
        update studio.sessions set last_seen_at = now()
        where id = ${row.id} and last_seen_at < now() - interval '5 minutes'
        returning last_seen_at`;
      if (touched[0]) {
        lastSeenAt = touched[0].last_seen_at;
        await sql`update studio.users set last_active_at = now() where id = ${row.user_id}`;
      }
    } catch (err) {
      logSwallowedError(err, 'session last-seen bookkeeping failed', { sessionId: row.id });
    }
  }

  return {
    ok: true,
    session: {
      id: row.id,
      userId: row.user_id,
      method: row.method,
      device: row.device,
      createdAt: row.created_at,
      lastSeenAt,
      reauthAt: row.reauth_at,
    },
    user: {
      id: row.user_id,
      email: row.u_email,
      displayName: row.u_display_name,
      role: row.u_role,
      status: row.u_status,
      passwordHash: row.u_password_hash,
      oidcSubject: row.u_oidc_subject,
    },
  };
}

/** With opts.userId the revoke is constrained to that owner; a foreign id behaves like an unknown id. */
export async function revokeSession(sql: Db, sessionId: string, reason: RevokeReason, opts: { userId?: string } = {}): Promise<boolean> {
  if (!UUID_RE.test(sessionId)) return false;
  const rows = opts.userId
    ? await sql`update studio.sessions set revoked_at = now(), revoked_reason = ${reason}
        where id = ${sessionId} and user_id = ${opts.userId} and revoked_at is null returning id`
    : await sql`update studio.sessions set revoked_at = now(), revoked_reason = ${reason}
        where id = ${sessionId} and revoked_at is null returning id`;
  return rows.length > 0;
}

export async function revokeUserSessions(
  sql: Db,
  userId: string,
  reason: RevokeReason,
  opts: { exceptSessionId?: string } = {},
): Promise<number> {
  const except = opts.exceptSessionId && UUID_RE.test(opts.exceptSessionId) ? opts.exceptSessionId : null;
  const rows = await sql`
    update studio.sessions set revoked_at = now(), revoked_reason = ${reason}
    where user_id = ${userId} and revoked_at is null and (${except}::uuid is null or id <> ${except}::uuid)
    returning id`;
  return rows.length;
}

export async function listUserSessions(sql: Db, userId: string, currentSessionId: string | null): Promise<AccountSession[]> {
  const { idleMs, absoluteMs } = sessionLifetimes();
  const rows = await sql<{ id: string; device: string; method: SignInMethod; created_at: Date; last_seen_at: Date }[]>`
    select id, device, method, created_at, last_seen_at
    from studio.sessions
    where user_id = ${userId} and revoked_at is null
      and last_seen_at > now() - make_interval(secs => ${idleMs / 1000})
      and created_at > now() - make_interval(secs => ${absoluteMs / 1000})
    order by last_seen_at desc`;
  const list = rows.map((r) => ({
    id: r.id,
    current: r.id === currentSessionId,
    device: r.device,
    method: r.method,
    createdAt: r.created_at.toISOString(),
    lastSeenAt: r.last_seen_at.toISOString(),
  }));
  return [...list.filter((s) => s.current), ...list.filter((s) => !s.current)];
}

export async function markReauthenticated(sql: Db, sessionId: string): Promise<void> {
  await sql`update studio.sessions set reauth_at = now() where id = ${sessionId} and revoked_at is null`;
}

/** One-shot: a fresh re-authentication authorises exactly one sensitive action. */
export async function consumeReauth(sql: Db, sessionId: string, withinMs = REAUTH_WINDOW_MS): Promise<boolean> {
  const rows = await sql`
    update studio.sessions set reauth_at = null
    where id = ${sessionId} and revoked_at is null and reauth_at > now() - make_interval(secs => ${withinMs / 1000})
    returning id`;
  return rows.length > 0;
}

/**
 * Deletes sessions that ended more than retainDays ago: revoked ones by revoked_at, unrevoked ones once they are past
 * the configured idle or absolute lifetime (WR-A03). A live session is never deleted, whatever SESSION_IDLE_DAYS is.
 */
export async function purgeEndedSessions(sql: Db, retainDays = 30): Promise<number> {
  const { idleMs, absoluteMs } = sessionLifetimes();
  const retainSecs = retainDays * (DAY_MS / 1000);
  const rows = await sql`
    delete from studio.sessions s
    where (s.revoked_at < now() - make_interval(secs => ${retainSecs})
        or (s.revoked_at is null and (
              s.last_seen_at < now() - make_interval(secs => ${idleMs / 1000 + retainSecs})
           or s.created_at < now() - make_interval(secs => ${absoluteMs / 1000 + retainSecs}))))
      and not exists (select 1 from studio.oidc_handshakes h where h.session_id = s.id)
    returning s.id`;
  return rows.length;
}

function cookieOptions() {
  return { httpOnly: true, sameSite: 'strict' as const, secure: process.env.STUDIO_SECURE_COOKIES === 'true', path: '/' };
}

export function setSessionCookie(res: Response, token: string): void {
  res.clearCookie(LEGACY_COOKIE, cookieOptions());
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: sessionLifetimes().absoluteMs });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

export function readSessionToken(req: Request): string | null {
  const part = req
    .get('cookie')
    ?.split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${SESSION_COOKIE}=`));
  const token = part?.slice(SESSION_COOKIE.length + 1);
  return token && SESSION_TOKEN_RE.test(token) ? token : null;
}
