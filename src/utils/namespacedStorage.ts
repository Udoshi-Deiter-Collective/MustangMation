import type { Role } from '../types/auth';
import { LEGACY_DRAFTS_KEY, LEGACY_PENDING_KEY, OUTBOX_KEY_PREFIX, type SyncStorage } from './syncOutbox';
import { VIEW_STORAGE_KEY } from './viewState';

export const USER_NAMESPACE_PREFIX = 'mm_user:';

const USER_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * A Storage view scoped to one user. localStorage is shared by everyone using the browser profile, so the
 * offline outbox and remembered view must never be visible across accounts.
 */
export function namespacedStorage(base: SyncStorage, userId: string): SyncStorage {
  if (!USER_ID.test(userId)) throw new Error('Invalid user id for storage namespace.');
  const prefix = `${USER_NAMESPACE_PREFIX}${userId}:`;
  const ownKeys = (): string[] => {
    const keys: string[] = [];
    for (let i = 0; i < base.length; i += 1) {
      const key = base.key(i);
      if (key !== null && key.startsWith(prefix)) keys.push(key.slice(prefix.length));
    }
    return keys;
  };
  return {
    get length() {
      return ownKeys().length;
    },
    key: (index) => ownKeys()[index] ?? null,
    getItem: (key) => base.getItem(prefix + key),
    setItem: (key, value) => base.setItem(prefix + key, value),
    removeItem: (key) => base.removeItem(prefix + key),
  };
}

/**
 * Moves pre-Phase-3 unprefixed keys into the user's namespace once. Those were written by the single admin login,
 * so only an admin inherits them. An existing namespaced key is never overwritten; the legacy value is kept beside it
 * as a stale record.
 */
export function adoptLegacyKeys(base: SyncStorage, userId: string, opts: { role: Role }): number {
  const target = namespacedStorage(base, userId);
  if (opts.role !== 'admin') return 0;
  const legacy: string[] = [];
  for (let i = 0; i < base.length; i += 1) {
    const key = base.key(i);
    if (key === null) continue;
    if (
      key.startsWith(OUTBOX_KEY_PREFIX) ||
      key === LEGACY_PENDING_KEY ||
      key === LEGACY_DRAFTS_KEY ||
      key === VIEW_STORAGE_KEY
    ) {
      legacy.push(key);
    }
  }
  const stamp = Date.now();
  let moved = 0;
  for (const key of legacy) {
    const value = base.getItem(key);
    if (value === null) continue;
    const destination = target.getItem(key) === null ? key : `${key}:legacy-${stamp}`;
    target.setItem(destination, value);
    base.removeItem(key);
    moved += 1;
  }
  return moved;
}
