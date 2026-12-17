import type { Sql } from '../db/pool';
import { getLogger } from '../logger';
import { normalizeEmail } from './email';
import { hashPassword, verifyPassword } from './passwords';
import { countActiveAdmins, createUser } from './users';

const DEFAULT_EMAIL = 'admin@localhost';
const DEFAULT_PASSWORD = 'admin';

export interface DevLoginInfo {
  usesDefaultLogin: boolean;
  email: string | null;
}

let info: DevLoginInfo = { usesDefaultLogin: false, email: null };

async function inspect(sql: Sql): Promise<void> {
  const rows = await sql<{ email: string; password_hash: string | null }[]>`
    select email, password_hash from studio.users
    where dev_seeded and role = 'admin' and status = 'active' order by created_at limit 1`;
  const row = rows[0];
  info = row
    ? { usesDefaultLogin: await verifyPassword(DEFAULT_PASSWORD, row.password_hash), email: row.email }
    : { usesDefaultLogin: false, email: null };
}

/** Development only: seeds a labelled local admin when no admin exists (D-05). */
export async function seedDevAdmin(sql: Sql): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('seedDevAdmin must never run in production.');
  if ((await countActiveAdmins(sql)) === 0) {
    const envUser = process.env.STUDIO_ADMIN_USERNAME?.trim();
    const envPassword = process.env.STUDIO_ADMIN_PASSWORD;
    let email = DEFAULT_EMAIL;
    let password = DEFAULT_PASSWORD;
    if (envUser && envPassword) {
      const normalized = normalizeEmail(envUser);
      if (normalized && normalized.includes('@')) {
        email = normalized;
        password = envPassword;
      } else {
        getLogger().warn('STUDIO_ADMIN_USERNAME is not an email address; seeding admin@localhost instead.');
      }
    }
    // Bypasses the 12-character policy on purpose: local-only convenience; production refuses dev-seeded accounts.
    await createUser(sql, {
      email,
      displayName: 'Local dev admin',
      role: 'admin',
      status: 'active',
      passwordHash: await hashPassword(password),
      devSeeded: true,
    });
  }
  await inspect(sql);
}

export function devLoginInfo(): DevLoginInfo {
  return process.env.NODE_ENV === 'production' ? { usesDefaultLogin: false, email: null } : { ...info };
}
