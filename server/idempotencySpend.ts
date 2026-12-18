import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Tracks whether the current idempotent request has already done irreversible, paid work (a provider call that
 * charged credits, a rendered master, a platform publish).
 *
 * Semantics (B-WR-01): before the spend, a transient failure (5xx/408/429) releases the idempotency key so a
 * same-key retry can run the work. After the spend, a failure is stored under the key like any other outcome, so a
 * same-key retry replays that failure instead of paying a second time. Routes that can still hand the paid result
 * back (TTS audio, a rendered master whose metadata row could not be written) answer 200 with a flag instead of
 * failing at all; the stored failure is the backstop for the cases that cannot.
 */
export interface SpendState {
  spent: boolean;
  /**
   * Called once, synchronously, the first time markIdempotencySpent() flips `spent`. The job runtime uses it to write
   * spent_at at once rather than on the next heartbeat, so a crash right after a paid call never reruns it (WR-03).
   */
  onSpent?: () => void;
}

const spendContext = new AsyncLocalStorage<SpendState>();

/** Runs fn (and everything it awaits) with `state` as the spend tracker for this request or tool call. */
export function runWithSpendTracking<T>(state: SpendState, fn: () => T): T {
  return spendContext.run(state, fn);
}

/** Call immediately after a paid or irreversible step succeeds. A no-op outside an idempotent request. */
export function markIdempotencySpent(): void {
  const state = spendContext.getStore();
  if (!state) return;
  const first = !state.spent;
  state.spent = true;
  if (first) state.onSpent?.();
}
