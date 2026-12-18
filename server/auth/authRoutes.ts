import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { LinkInspection, SessionResponse } from '../../src/types/auth';
import { getSql } from '../db/pool';
import { logSwallowedError } from '../logger';
import { recordAudit, recordAuditBestEffort } from './audit';
import { limiterClientKey } from './clientKey';
import { getPrincipal } from './context';
import { normalizeEmail } from './email';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { createLoginLimiter, UNKNOWN_ACCOUNT_PREFIX, type LoginLimiter } from './loginLimiter';
import { consumeLink, inspectLink } from './oneTimeLinks';
import { checkPasswordPolicy, hashPassword, needsRehash, PASSWORD_POLICY_MESSAGES, verifyPassword } from './passwords';
import { sessionEndedReason } from './sessionMiddleware';
import {
  clearSessionCookie,
  createSession,
  readSessionToken,
  resolveSessionToken,
  revokeSession,
  revokeUserSessions,
  setSessionCookie,
} from './sessions';
import { hashToken } from './tokens';
import { findUserByEmail, findUserById, setUserPassword, toSessionUser } from './users';

export interface AuthRouteDeps {
  oidc: () => { enabled: boolean; label: string };
  usesDefaultLogin: () => boolean;
  devLoginEmail: () => string | null;
}

const MAX_LOGIN_PASSWORD = 1024;
const loginLimiter = createLoginLimiter({ perClient: 8, perAccount: 20 });
// Link failures (invalid, used, expired) are limited per client only.
const linkLimiter = createLoginLimiter({ perClient: 30, perAccount: 0 });

export function resetAuthLimitsForTests(): void {
  loginLimiter.reset();
  linkLimiter.reset();
}

const rateLimitCopy = (secs: number) => `Too many sign-in attempts. Wait ${Math.max(1, Math.ceil(secs / 60))} minutes and try again.`;

function enforce(limiter: LoginLimiter, res: Response, clientKey: string, accountId: string | null): void {
  const verdict = limiter.check(clientKey, accountId);
  if (!verdict.blocked) return;
  res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
  throw Object.assign(new AccountError(429, 'RATE_LIMITED', rateLimitCopy(verdict.retryAfterSeconds)), {
    details: { retryAfterSeconds: verdict.retryAfterSeconds },
  });
}

function linkFailure(state: 'expired' | 'used' | 'invalid'): AccountError {
  if (state === 'used') return new AccountError(409, 'LINK_USED', ACCOUNT_MESSAGES.LINK_USED);
  if (state === 'expired') return new AccountError(410, 'LINK_EXPIRED', ACCOUNT_MESSAGES.LINK_EXPIRED);
  return new AccountError(404, 'LINK_INVALID', ACCOUNT_MESSAGES.LINK_INVALID);
}

const route =
  (handler: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };

export function registerAuthRoutes(app: Express, deps: AuthRouteDeps): void {
  app.use('/api/auth', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get(
    '/api/auth/session',
    route(async (_req, res) => {
      const principal = getPrincipal(res);
      let user = null;
      if (principal?.kind === 'user') {
        const row = await findUserById(getSql(), principal.userId);
        user = row ? await toSessionUser(getSql(), row) : null;
      }
      const body: SessionResponse = {
        authenticated: user !== null,
        user,
        oidc: deps.oidc(),
        usesDefaultLogin: deps.usesDefaultLogin(),
        devLoginEmail: deps.devLoginEmail(),
        endedReason: sessionEndedReason(res),
      };
      res.json(body);
    }),
  );

  app.post(
    '/api/auth/login',
    route(async (req, res) => {
      const sql = getSql();
      const email = normalizeEmail(req.body?.email);
      const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
      const tooLong = rawPassword.length > MAX_LOGIN_PASSWORD;
      const password = rawPassword.slice(0, MAX_LOGIN_PASSWORD);
      const clientKey = limiterClientKey(req.ip);
      const user = email ? await findUserByEmail(sql, email) : null;
      // Unknown emails get a counter too (bounded, evictable), so a known and an unknown address behave alike.
      const accountKey = user?.id ?? (email ? `${UNKNOWN_ACCOUNT_PREFIX}${hashToken(email)}` : null);
      const verdict = loginLimiter.check(clientKey, accountKey);
      // Only the per-client limit answers 429. A per-account block that answered 429 would reveal which emails have
      // accounts, so it answers exactly like a wrong password instead (WR-A02).
      if (verdict.blocked && verdict.scope === 'client') enforce(loginLimiter, res, clientKey, accountKey);
      const accountBlocked = verdict.blocked && verdict.scope === 'account';

      // Oversized input still pays one KDF run (against null) so timing matches a normal failure.
      const verified = tooLong ? (await verifyPassword(password, null), false) : await verifyPassword(password, user?.passwordHash ?? null);
      // While the account counter is tripped, the correct password still works from a client with no recent failures,
      // so a remote attacker spreading guesses across addresses cannot lock the owner out.
      const ok = verified && (!accountBlocked || loginLimiter.clientFailures(clientKey) === 0);
      if (!ok || !user) {
        loginLimiter.recordFailure(clientKey, accountKey);
        // Never record the attempted email: people paste passwords into the email field.
        await recordAuditBestEffort({
          action: 'auth.sign_in',
          outcome: 'failure',
          actor: { kind: 'anonymous' },
          target: user ? { type: 'user', id: user.id, label: user.displayName } : undefined,
          method: 'password',
          clientAddress: clientKey,
        });
        throw new AccountError(401, 'INVALID_CREDENTIALS', ACCOUNT_MESSAGES.INVALID_CREDENTIALS);
      }
      if (user.status === 'disabled') {
        await recordAuditBestEffort({
          action: 'auth.sign_in',
          outcome: 'denied',
          actor: { kind: 'anonymous' },
          target: { type: 'user', id: user.id, label: user.displayName },
          method: 'password',
          clientAddress: clientKey,
        });
        throw new AccountError(403, 'ACCOUNT_DISABLED', ACCOUNT_MESSAGES.ACCOUNT_DISABLED);
      }
      if (user.status !== 'active') {
        throw new AccountError(401, 'INVALID_CREDENTIALS', ACCOUNT_MESSAGES.INVALID_CREDENTIALS);
      }

      loginLimiter.recordSuccess(clientKey);
      // Fixation defence: whatever session the browser presented ends here.
      const presented = readSessionToken(req);
      if (presented) {
        const resolved = await resolveSessionToken(sql, presented);
        if (resolved.ok) await revokeSession(sql, resolved.session.id, 'sign_in');
      }
      const { token } = await createSession(sql, { userId: user.id, method: 'password', userAgent: req.get('user-agent') });
      setSessionCookie(res, token);

      if (user.passwordHash && needsRehash(user.passwordHash)) {
        try {
          await setUserPassword(sql, user.id, await hashPassword(password));
        } catch (err) {
          logSwallowedError(err, 'password rehash failed', { userId: user.id });
        }
      }
      await recordAuditBestEffort({
        action: 'auth.sign_in',
        outcome: 'success',
        actor: { kind: 'user', userId: user.id, displayName: user.displayName, role: user.role },
        target: { type: 'user', id: user.id, label: user.displayName },
        method: 'password',
        clientAddress: clientKey,
      });
      res.json({ user: await toSessionUser(sql, user) });
    }),
  );

  app.post(
    '/api/auth/logout',
    route(async (req, res) => {
      const principal = getPrincipal(res);
      if (principal?.kind === 'user' && principal.sessionId) {
        await revokeSession(getSql(), principal.sessionId, 'sign_out');
        await recordAuditBestEffort({
          action: 'auth.sign_out',
          outcome: 'success',
          actor: { kind: 'user', userId: principal.userId, displayName: principal.displayName, role: principal.role },
          method: 'session', // the session ends whatever way it was opened (password, link or SSO): IN-A08
          clientAddress: limiterClientKey(req.ip),
        });
      }
      clearSessionCookie(res);
      res.status(204).end();
    }),
  );

  app.post(
    '/api/auth/links/inspect',
    route(async (req, res) => {
      const clientKey = limiterClientKey(req.ip);
      enforce(linkLimiter, res, clientKey, null);
      const result = await inspectLink(getSql(), req.body?.token);
      if (result.state !== 'valid') {
        linkLimiter.recordFailure(clientKey, null);
        throw linkFailure(result.state);
      }
      const body: LinkInspection = {
        purpose: result.purpose,
        email: result.user.email,
        displayName: result.user.displayName,
        role: result.user.role,
      };
      res.json(body);
    }),
  );

  app.post(
    '/api/auth/links/accept',
    route(async (req, res) => {
      const clientKey = limiterClientKey(req.ip);
      enforce(linkLimiter, res, clientKey, null);
      const token: unknown = req.body?.token;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const inspected = await inspectLink(getSql(), token);
      if (inspected.state !== 'valid') {
        linkLimiter.recordFailure(clientKey, null);
        throw linkFailure(inspected.state);
      }
      // A policy failure must not burn the link, so it is checked before consuming.
      const policy = checkPasswordPolicy(password, inspected.user.email);
      if (policy) throw new AccountError(400, policy, PASSWORD_POLICY_MESSAGES[policy]);
      const hash = await hashPassword(password);
      const userAgent = req.get('user-agent');

      let outcome: { token: string; userId: string };
      try {
        outcome = await getSql().begin(async (tx) => {
          const { purpose, user } = await consumeLink(tx, token);
          await setUserPassword(tx, user.id, hash);
          await revokeUserSessions(tx, user.id, purpose === 'reset' ? 'reset' : 'sign_in');
          const created = await createSession(tx, { userId: user.id, method: 'link', userAgent });
          await recordAudit(tx, {
            action: purpose === 'invite' ? 'user.activated' : 'user.password_changed',
            outcome: 'success',
            actor: { kind: 'user', userId: user.id, displayName: user.displayName, role: user.role },
            target: { type: 'user', id: user.id, label: user.displayName },
            method: 'password',
            clientAddress: clientKey,
          });
          return { token: created.token, userId: user.id };
        });
      } catch (err) {
        if (err instanceof AccountError) linkLimiter.recordFailure(clientKey, null);
        throw err;
      }
      setSessionCookie(res, outcome.token);
      const updated = await findUserById(getSql(), outcome.userId);
      res.json({ user: updated ? await toSessionUser(getSql(), updated) : null });
    }),
  );
}
