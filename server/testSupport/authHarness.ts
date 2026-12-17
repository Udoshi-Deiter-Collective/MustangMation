import { randomBytes } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { AccountStatus, Role } from '../../src/types/auth';
import { hashPassword } from '../auth/passwords';
import { setPrincipal, type Principal } from '../auth/context';
import { createUser, type UserRow } from '../auth/users';
import type { Sql } from '../db/pool';

export interface TestUserOptions {
  role?: Role;
  email?: string;
  displayName?: string;
  /** Pass null to create an SSO-style user without a password hash. */
  password?: string | null;
  status?: AccountStatus;
}

export async function createTestUser(sql: Sql, opts: TestUserOptions = {}): Promise<{ user: UserRow; password: string | null }> {
  const password = opts.password === undefined ? randomBytes(12).toString('base64url') : opts.password;
  const user = await createUser(sql, {
    email: opts.email ?? `user-${randomBytes(4).toString('hex')}@example.test`,
    displayName: opts.displayName ?? 'Test User',
    role: opts.role ?? 'editor',
    status: opts.status ?? 'active',
    passwordHash: password === null ? null : await hashPassword(password),
  });
  return { user, password };
}

export function principalFor(user: UserRow, sessionId: string | null = null): Principal {
  return {
    kind: 'user',
    userId: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    sessionId,
    method: 'password',
  };
}

export function withPrincipal(principal: Principal | null): RequestHandler {
  return (_req, res, next) => {
    setPrincipal(res, principal);
    next();
  };
}
