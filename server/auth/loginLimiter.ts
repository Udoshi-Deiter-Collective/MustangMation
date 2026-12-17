export interface LoginLimiterOptions {
  perClient: number;
  /** 0 disables the per-account counter. */
  perAccount: number;
  windowMs?: number;
  maxTracked?: number;
  now?: () => number;
}

export interface LoginLimiter {
  check(clientKey: string, accountId: string | null): { blocked: false } | { blocked: true; retryAfterSeconds: number };
  recordFailure(clientKey: string, accountId: string | null): void;
  recordSuccess(clientKey: string): void;
  reset(): void;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_TRACKED = 10_000;

/**
 * Failure counters per client address and per real account. Callers pass an account id only for emails that
 * exist, so unknown emails never create account entries: they cannot fill memory or lock out real accounts.
 */
export function createLoginLimiter(opts: LoginLimiterOptions): LoginLimiter {
  const windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  const maxTracked = opts.maxTracked ?? DEFAULT_MAX_TRACKED;
  const now = opts.now ?? Date.now;
  const failures = new Map<string, { count: number; expires: number }>();

  const purge = (at: number) => {
    for (const [key, entry] of failures) if (entry.expires <= at) failures.delete(key);
  };

  const limits = (clientKey: string, accountId: string | null) => {
    const list = [{ key: `ip:${clientKey}`, limit: opts.perClient }];
    if (accountId && opts.perAccount > 0) list.push({ key: `account:${accountId}`, limit: opts.perAccount });
    return list;
  };

  return {
    check(clientKey, accountId) {
      const at = now();
      purge(at);
      let worst = 0;
      for (const { key, limit } of limits(clientKey, accountId)) {
        const entry = failures.get(key);
        if (entry && entry.count >= limit) worst = Math.max(worst, Math.ceil((entry.expires - at) / 1000));
      }
      return worst > 0 ? { blocked: true, retryAfterSeconds: worst } : { blocked: false };
    },
    recordFailure(clientKey, accountId) {
      const at = now();
      purge(at);
      for (const { key } of limits(clientKey, accountId)) {
        const current = failures.get(key);
        if (!current && failures.size >= maxTracked) {
          // Evict the oldest client entry, never an account counter, so a flood of addresses cannot reset one.
          for (const candidate of failures.keys()) {
            if (!candidate.startsWith('account:')) {
              failures.delete(candidate);
              break;
            }
          }
        }
        failures.set(key, { count: (current?.count ?? 0) + 1, expires: current?.expires ?? at + windowMs });
      }
    },
    recordSuccess(clientKey) {
      failures.delete(`ip:${clientKey}`);
    },
    reset() {
      failures.clear();
    },
  };
}
