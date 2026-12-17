import type { Response } from 'express';
import type { AuditMethod, Role } from '../../src/types/auth';
import { setContextPrincipal } from '../requestContext';
import { AccountError } from './errors';

export type Principal =
  | { kind: 'user'; userId: string; email: string; displayName: string; role: Role; sessionId: string | null; method: AuditMethod }
  | { kind: 'service'; userId: null; email: null; displayName: 'Service'; role: 'editor'; sessionId: null; method: 'service' };

export const SERVICE_PRINCIPAL: Principal = Object.freeze({
  kind: 'service',
  userId: null,
  email: null,
  displayName: 'Service',
  role: 'editor',
  sessionId: null,
  method: 'service',
}) as Principal;

export type RequiredRole = 'editor' | 'admin';

/** admin includes editor. */
export function roleAllows(role: Role, required: RequiredRole): boolean {
  return required === 'editor' ? role === 'editor' || role === 'admin' : role === 'admin';
}

export function setPrincipal(res: Response, principal: Principal | null): void {
  res.locals.principal = principal;
  setContextPrincipal(
    principal ? { userId: principal.userId, displayName: principal.displayName, role: principal.role } : null,
  );
}

export function getPrincipal(res: Response): Principal | null {
  const p = res.locals.principal as Principal | undefined;
  return p ?? null;
}

/** Throws a 401 SIGN_IN_REQUIRED error for handlers that need a signed-in user. */
export function requireUserPrincipal(res: Response): Extract<Principal, { kind: 'user' }> {
  const p = getPrincipal(res);
  if (!p || p.kind !== 'user') throw new AccountError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
  return p;
}
