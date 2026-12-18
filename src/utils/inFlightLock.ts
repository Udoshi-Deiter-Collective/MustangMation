export const VOICEOVER_IN_FLIGHT = 'A voiceover request for this topic is already on its way. Wait for it to show up below.';

export interface InFlightLock<K> {
  isHeld: (key: K) => boolean;
  /** Runs `fn` while holding `key`; a second call for the same key is refused until the first settles. */
  run: <T>(key: K, fn: () => Promise<T>, busyMessage: string) => Promise<T>;
}

/**
 * Guards a paid submission against repeat clicks while the request is still being sent (P3 WR-07). A forced new take
 * carries a fresh idempotency key, so server dedup cannot absorb a second click; this lock does.
 */
export function createInFlightLock<K>(): InFlightLock<K> {
  const held = new Set<K>();
  return {
    isHeld: (key) => held.has(key),
    async run(key, fn, busyMessage) {
      if (held.has(key)) throw new Error(busyMessage);
      held.add(key);
      try {
        return await fn();
      } finally {
        held.delete(key);
      }
    },
  };
}
