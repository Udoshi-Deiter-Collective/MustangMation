export interface LoginLimiterOptions {
  perClient: number;
  /** 0 disables the per-account counter. */
  perAccount: number;
  windowMs?: number;
  maxTracked?: number;
  now?: () => number;
}

export type LimitVerdict = { blocked: false } | { blocked: true; retryAfterSeconds: number; scope: 'client' | 'account' };

export interface LoginLimiter {
  /**
   * accountId is a real account id, or an `unknown:<digest>` key for an email with no account. Unknown keys count
   * like real ones (so the two cases behave alike) but are evictable, so a flood of made-up emails cannot pin memory.
   */
  check(clientKey: string, accountId: string | null): LimitVerdict;
  recordFailure(clientKey: string, accountId: string | null): void;
  /** Takes one failure off the client counter; never touches account counters. */
  recordSuccess(clientKey: string): void;
  clientFailures(clientKey: string): number;
  reset(): void;
}

export const UNKNOWN_ACCOUNT_PREFIX = 'unknown:';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_TRACKED = 10_000;

/**
 * Failure counters per client address and per account. Real account counters are never evicted; counters for
 * unknown emails are, so they cannot fill memory, and they can never lock out a real account.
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
    if (accountId && opts.perAccount > 0) {
      const key = accountId.startsWith(UNKNOWN_ACCOUNT_PREFIX) ? accountId : `account:${accountId}`;
      list.push({ key, limit: opts.perAccount });
    }
    return list;
  };

  return {
    check(clientKey, accountId) {
      const at = now();
      purge(at);
      let worst = 0;
      let scope: 'client' | 'account' = 'account';
      for (const { key, limit } of limits(clientKey, accountId)) {
        const entry = failures.get(key);
        if (entry && entry.count >= limit) {
          worst = Math.max(worst, Math.ceil((entry.expires - at) / 1000));
          if (key.startsWith('ip:')) scope = 'client';
        }
      }
      return worst > 0 ? { blocked: true, retryAfterSeconds: worst, scope } : { blocked: false };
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
      // A success takes one failure off rather than wiping the slate: alternating one valid sign-in with guesses at
      // other accounts would otherwise reset the per-client limit indefinitely (IN-A05).
      const key = `ip:${clientKey}`;
      const current = failures.get(key);
      if (!current) return;
      if (current.count <= 1) failures.delete(key);
      else failures.set(key, { count: current.count - 1, expires: current.expires });
    },
    clientFailures(clientKey) {
      purge(now());
      return failures.get(`ip:${clientKey}`)?.count ?? 0;
    },
    reset() {
      failures.clear();
    },
  };
}
