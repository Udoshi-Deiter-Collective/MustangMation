import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { toStorageError } from '../db/errors';
import { getSql } from '../db/pool';
import { getPrincipal, roleAllows, setPrincipal, type RequiredRole } from './context';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { canonicalApiPath } from './routePolicy';
import { clearSessionCookie, readSessionToken, resolveSessionToken } from './sessions';

type EndedCode = 'SESSION_ENDED' | 'ACCOUNT_DISABLED';

interface AuthLocals {
  sessionEnded?: EndedCode;
  authError?: Error;
}

const locals = (res: Response): AuthLocals => res.locals as AuthLocals;

/** Why a presented cookie stopped working on this request, or null. */
export function sessionEndedReason(res: Response): EndedCode | null {
  return locals(res).sessionEnded ?? null;
}

export const EXPECTED_USER_HEADER = 'X-Studio-User';
// Requests that establish a new identity: the tab's previous expectation does not apply to them.
const IDENTITY_CHANGING = new Set(['/api/auth/login', '/api/auth/links/accept']);

/**
 * WR-C01: a tab sends the id of the user it believes it is. When another tab has since signed in as someone else, the
 * shared cookie now belongs to that user, so the request is refused rather than carried out under the wrong identity.
 * The session itself is left alone: it is the other tab's valid session.
 */
function expectedUserMismatch(req: Request, actualUserId: string): boolean {
  const expected = req.get(EXPECTED_USER_HEADER)?.trim();
  if (!expected || expected === actualUserId) return false;
  return !IDENTITY_CHANGING.has(canonicalApiPath(req.baseUrl + req.path));
}

/** Resolves the session cookie against the database on every request; rejects only an expected-user mismatch. */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  let userChanged = false;
  try {
    const token = readSessionToken(req);
    if (!token) {
      setPrincipal(res, null);
      next();
      return;
    }
    const result = await resolveSessionToken(getSql(), token);
    if (result.ok && expectedUserMismatch(req, result.user.id)) {
      userChanged = true;
      setPrincipal(res, null);
    } else if (result.ok) {
      setPrincipal(res, {
        kind: 'user',
        userId: result.user.id,
        email: result.user.email,
        displayName: result.user.displayName,
        role: result.user.role,
        sessionId: result.session.id,
        method: 'session',
      });
    } else {
      locals(res).sessionEnded = result.reason === 'disabled' ? 'ACCOUNT_DISABLED' : 'SESSION_ENDED';
      clearSessionCookie(res);
      setPrincipal(res, null);
    }
  } catch (err) {
    // Storage outage must not take down public routes (health, session); protected routes surface it.
    locals(res).authError = toStorageError(err);
    setPrincipal(res, null);
  }
  if (userChanged) {
    next(new AccountError(401, 'SESSION_USER_CHANGED', ACCOUNT_MESSAGES.SESSION_USER_CHANGED));
    return;
  }
  next();
}

const FAILURE_MESSAGES: Record<EndedCode | 'SIGN_IN_REQUIRED', string> = {
  SESSION_ENDED: ACCOUNT_MESSAGES.SESSION_ENDED,
  ACCOUNT_DISABLED: ACCOUNT_MESSAGES.ACCOUNT_DISABLED,
  SIGN_IN_REQUIRED: 'Sign in to continue.',
};

/** The error to raise when a protected route finds no principal. */
export function authFailure(res: Response): Error {
  const stored = locals(res).authError;
  if (stored) return stored;
  const code = locals(res).sessionEnded ?? 'SIGN_IN_REQUIRED';
  return new AccountError(401, code, FAILURE_MESSAGES[code]);
}

export function requireRole(required: RequiredRole): RequestHandler {
  return (_req, res, next) => {
    const principal = getPrincipal(res);
    if (!principal) {
      next(authFailure(res));
      return;
    }
    if (!roleAllows(principal.role, required)) {
      next(new AccountError(403, 'FORBIDDEN', ACCOUNT_MESSAGES.FORBIDDEN));
      return;
    }
    next();
  };
}
