import { StudioApiError } from './apiError';
import { newIdempotencyKey } from './studioRequest';

/**
 * Idempotency keys for publishing, shared by every component that can publish the same video (Stage 5, the
 * Catalogue) and kept in sessionStorage so a remount or navigation reuses them. A key is kept while the outcome of
 * its publish is unknown or still running, so a retry replays or waits for the original instead of posting twice.
 */

export const PUBLISH_ATTEMPTS_STORAGE_KEY = 'mustangmation_studio_publish_attempts_v1';

export type AttemptStore = Pick<Storage, 'getItem' | 'setItem'>;

const memory = new Map<string, string>();
const memoryStore: AttemptStore = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
};

function defaultStore(): AttemptStore {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // Storage blocked (privacy settings): fall back to this page's memory.
  }
  return memoryStore;
}

function readAll(store: AttemptStore): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(store.getItem(PUBLISH_ATTEMPTS_STORAGE_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

function writeAll(store: AttemptStore, attempts: Record<string, string>): void {
  try {
    store.setItem(PUBLISH_ATTEMPTS_STORAGE_KEY, JSON.stringify(attempts));
  } catch {
    // Quota or privacy mode: the in-memory copy below still covers this page.
  }
}

/** One logical publish: the same video of the same topic to the same set of platforms, through the same endpoint. */
export function publishAttemptId(scope: 'all' | 'single', topicId: number, platforms: readonly string[], filename: string): string {
  return `${scope}:${topicId}:${[...platforms].sort().join(',')}:${filename}`;
}

export function publishAttemptKey(attempt: string, store: AttemptStore = defaultStore()): string {
  const attempts = readAll(store);
  const existing = attempts[attempt] ?? (store === memoryStore ? undefined : memory.get(attempt));
  if (existing) return existing;
  const created = newIdempotencyKey();
  memory.set(attempt, created);
  writeAll(store, { ...attempts, [attempt]: created });
  return created;
}

/**
 * True only when the server definitively refused the publish, so trying again is a new attempt. Unknown outcomes
 * (network errors, timeouts, 5xx) and a publish still running or already finished under this key keep the key.
 */
export function isDefinitivePublishFailure(err: unknown): boolean {
  if (!(err instanceof StudioApiError)) return false;
  if (err.status === 409) {
    return err.code !== 'IDEMPOTENCY_IN_PROGRESS' && err.code !== 'IDEMPOTENCY_RESULT_UNAVAILABLE' && err.code !== 'IDEMPOTENCY_KEY_REUSED';
  }
  if (err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500) return false;
  return err.status >= 400;
}

/** Forgets the key after success or a definitive refusal; keeps it otherwise. */
export function settlePublishAttempt(attempt: string, err?: unknown, store: AttemptStore = defaultStore()): void {
  if (err !== undefined && !isDefinitivePublishFailure(err)) return;
  memory.delete(attempt);
  const attempts = readAll(store);
  if (!(attempt in attempts)) return;
  const rest = Object.fromEntries(Object.entries(attempts).filter(([id]) => id !== attempt));
  writeAll(store, rest);
}

/** Explains a kept key to the editor (the default error text would suggest simply trying again). */
export function publishPendingMessage(err: unknown): string | null {
  if (!(err instanceof StudioApiError)) return null;
  if (err.code === 'IDEMPOTENCY_IN_PROGRESS') {
    return 'This publish is still running on the server. Wait a few minutes, then try again; it will not be posted twice.';
  }
  if (err.code === 'IDEMPOTENCY_KEY_REUSED') {
    return 'This video was already sent to these platforms from this tab with different details. Check the publish receipts before trying again.';
  }
  return null;
}
