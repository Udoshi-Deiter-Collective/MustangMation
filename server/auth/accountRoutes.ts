import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { getSql } from '../db/pool';
import { recordAudit, principalToActor } from './audit';
import { limiterClientKey } from './clientKey';
import { requireUserPrincipal } from './context';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { createMcpToken, listMcpTokens, revokeMcpToken } from './mcpTokens';
import { revokePendingLinks } from './oneTimeLinks';
import { checkPasswordPolicy, hashPassword, PASSWORD_POLICY_MESSAGES, verifyPassword } from './passwords';
import { listUserSessions, revokeSession, revokeUserSessions, clearSessionCookie } from './sessions';
import { findUserById, getPreferences, setPreferences, setUserPassword, toSessionUser } from './users';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WRONG_PASSWORD_LIMIT = 8;
const WRONG_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const MAX_LIMITER_ENTRIES = 10_000;

// Private per-user failure counter: keeps this module independent of the sign-in limiter (03-07).
const failures = new Map<string, { count: number; expires: number }>();

export function resetAccountLimitsForTests(): void {
  failures.clear();
}

function isThrottled(userId: string): boolean {
  const entry = failures.get(userId);
  if (!entry) return false;
  if (entry.expires <= Date.now()) {
    failures.delete(userId);
    return false;
  }
  return entry.count >= WRONG_PASSWORD_LIMIT;
}

function countFailure(userId: string): void {
  const now = Date.now();
  const entry = failures.get(userId);
  if (entry && entry.expires > now) {
    entry.count += 1;
    return;
  }
  failures.delete(userId);
  if (failures.size >= MAX_LIMITER_ENTRIES) {
    const oldest = failures.keys().next().value;
    if (oldest !== undefined) failures.delete(oldest);
  }
  failures.set(userId, { count: 1, expires: now + WRONG_PASSWORD_WINDOW_MS });
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

const notFound = (message: string) => Object.assign(new Error(message), { statusCode: 404 });
const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

const passwordBody = z.object({ currentPassword: z.string().max(1024), newPassword: z.string().max(1024) }).strict();
const tokenBody = z.object({ name: z.string().max(200) }).strict();

export function registerAccountRoutes(app: Express): void {
  app.get(
    '/api/account',
    wrap(async (_req, res) => {
      const principal = requireUserPrincipal(res);
      const sql = getSql();
      const user = await findUserById(sql, principal.userId);
      if (!user) throw notFound('User not found.');
      res.json({ user: await toSessionUser(sql, user), preferences: await getPreferences(sql, user.id) });
    }),
  );

  app.post(
    '/api/account/password',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      const body = passwordBody.safeParse(req.body);
      if (!body.success) throw badRequest('Enter your current and new password.');
      const sql = getSql();
      const user = await findUserById(sql, principal.userId);
      if (!user) throw notFound('User not found.');
      if (user.passwordHash === null) {
        throw Object.assign(new Error("Your account signs in with Authentik, so there's no studio password to change."), {
          statusCode: 409,
        });
      }
      if (isThrottled(user.id)) {
        throw Object.assign(new Error('Too many attempts. Wait a few minutes and try again.'), { statusCode: 429, code: 'RATE_LIMITED' });
      }
      if (!(await verifyPassword(body.data.currentPassword, user.passwordHash))) {
        countFailure(user.id);
        throw new AccountError(400, 'WRONG_CURRENT_PASSWORD', ACCOUNT_MESSAGES.WRONG_CURRENT_PASSWORD);
      }
      const violation = checkPasswordPolicy(body.data.newPassword, user.email);
      if (violation) throw new AccountError(400, violation, PASSWORD_POLICY_MESSAGES[violation]);
      const hash = await hashPassword(body.data.newPassword);
      const revokedSessions = await sql.begin(async (tx) => {
        await setUserPassword(tx, user.id, hash);
        // An outstanding admin-issued reset link must not undo the password the owner just chose (WR-A01).
        await revokePendingLinks(tx, user.id);
        const n = await revokeUserSessions(tx, user.id, 'password_change', { exceptSessionId: principal.sessionId ?? undefined });
        await recordAudit(tx, {
          action: 'user.password_changed',
          outcome: 'success',
          actor: principalToActor(principal),
          target: { type: 'user', id: user.id, label: user.displayName },
          method: 'password',
          clientAddress: limiterClientKey(req.ip),
          details: { revokedSessions: n },
        });
        return n;
      });
      failures.delete(user.id);
      res.json({ revokedSessions });
    }),
  );

  app.get(
    '/api/account/sessions',
    wrap(async (_req, res) => {
      const principal = requireUserPrincipal(res);
      res.json(await listUserSessions(getSql(), principal.userId, principal.sessionId));
    }),
  );

  app.post(
    '/api/account/sessions/revoke-others',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      const revoked = await getSql().begin(async (tx) => {
        const n = await revokeUserSessions(tx, principal.userId, 'user', { exceptSessionId: principal.sessionId ?? undefined });
        await recordAudit(tx, {
          action: 'session.revoked',
          outcome: 'success',
          actor: principalToActor(principal),
          target: { type: 'user', id: principal.userId, label: principal.displayName },
          method: 'session',
          clientAddress: limiterClientKey(req.ip),
          details: { scope: 'others', count: n },
        });
        return n;
      });
      res.json({ revoked });
    }),
  );

  app.delete(
    '/api/account/sessions/:sessionId',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      const sessionId = String(req.params.sessionId);
      const missing = () => notFound('Session not found.');
      if (!UUID_RE.test(sessionId)) throw missing();
      await getSql().begin(async (tx) => {
        // Owner-constrained: a foreign id is indistinguishable from an unknown one (SEC-04).
        if (!(await revokeSession(tx, sessionId, 'user', { userId: principal.userId }))) throw missing();
        await recordAudit(tx, {
          action: 'session.revoked',
          outcome: 'success',
          actor: principalToActor(principal),
          target: { type: 'session', id: sessionId },
          method: 'session',
          clientAddress: limiterClientKey(req.ip),
          details: { scope: 'own' },
        });
      });
      if (sessionId === principal.sessionId) clearSessionCookie(res);
      res.status(204).end();
    }),
  );

  app.get(
    '/api/account/tokens',
    wrap(async (_req, res) => {
      const principal = requireUserPrincipal(res);
      res.json(await listMcpTokens(getSql(), principal.userId));
    }),
  );

  app.post(
    '/api/account/tokens',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      const body = tokenBody.safeParse(req.body);
      if (!body.success) throw new AccountError(400, 'INVALID_TOKEN_NAME', ACCOUNT_MESSAGES.INVALID_TOKEN_NAME);
      const created = await getSql().begin(async (tx) => {
        const result = await createMcpToken(tx, principal.userId, body.data.name);
        await recordAudit(tx, {
          action: 'token.created',
          outcome: 'success',
          actor: principalToActor(principal),
          target: { type: 'mcp_token', id: result.token.id, label: result.token.name },
          method: 'session',
          clientAddress: limiterClientKey(req.ip),
        });
        return result;
      });
      res.set('Cache-Control', 'no-store');
      res.status(201).json(created);
    }),
  );

  app.delete(
    '/api/account/tokens/:tokenId',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      const tokenId = String(req.params.tokenId);
      const missing = () => notFound('Token not found.');
      if (!UUID_RE.test(tokenId)) throw missing();
      await getSql().begin(async (tx) => {
        const tokens = await listMcpTokens(tx, principal.userId);
        const token = tokens.find((t) => t.id === tokenId);
        if (!token || !(await revokeMcpToken(tx, principal.userId, tokenId, 'user'))) throw missing();
        await recordAudit(tx, {
          action: 'token.revoked',
          outcome: 'success',
          actor: principalToActor(principal),
          target: { type: 'mcp_token', id: tokenId, label: token.name },
          method: 'session',
          clientAddress: limiterClientKey(req.ip),
        });
      });
      res.status(204).end();
    }),
  );

  app.put(
    '/api/account/preferences',
    wrap(async (req, res) => {
      const principal = requireUserPrincipal(res);
      res.json(await setPreferences(getSql(), principal.userId, req.body));
    }),
  );
}
