import type { Politeness } from './announce';

export const BLANK_MS = 50;
export const HOLD_MS = 250;
export const CLEAR_AFTER_MS = 7000;
const MAX_QUEUED = 20;

export interface QueueScheduler {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface AnnouncementQueue {
  push(politeness: Politeness, message: string): void;
  dispose(): void;
}

/**
 * Serialises announcements per politeness so two distinct messages arriving together are both spoken.
 * Each message is shown after a blank step (so an identical later message is re-read), held for HOLD_MS,
 * then the next one is released. Timers rather than animation frames keep it working in background tabs.
 */
export function createAnnouncementQueue(
  show: (politeness: Politeness, text: string) => void,
  scheduler: QueueScheduler,
): AnnouncementQueue {
  const queues: Record<Politeness, string[]> = { polite: [], assertive: [] };
  const busy: Record<Politeness, boolean> = { polite: false, assertive: false };
  const clearTimers: Record<Politeness, unknown> = { polite: undefined, assertive: undefined };
  const live = new Set<unknown>();
  let disposed = false;

  const timer = (fn: () => void, ms: number): unknown => {
    const handle = scheduler.setTimer(() => {
      live.delete(handle);
      if (!disposed) fn();
    }, ms);
    live.add(handle);
    return handle;
  };

  const pump = (p: Politeness): void => {
    const next = queues[p].shift();
    if (next === undefined) {
      busy[p] = false;
      clearTimers[p] = timer(() => show(p, ''), CLEAR_AFTER_MS);
      return;
    }
    busy[p] = true;
    if (clearTimers[p] !== undefined) {
      scheduler.clearTimer(clearTimers[p]);
      live.delete(clearTimers[p]);
      clearTimers[p] = undefined;
    }
    show(p, '');
    timer(() => {
      show(p, next);
      timer(() => pump(p), HOLD_MS);
    }, BLANK_MS);
  };

  return {
    push(politeness, message) {
      if (disposed) return;
      const q = queues[politeness];
      q.push(message);
      if (q.length > MAX_QUEUED) q.shift();
      if (!busy[politeness]) pump(politeness);
    },
    dispose() {
      disposed = true;
      for (const handle of live) scheduler.clearTimer(handle);
      live.clear();
    },
  };
}
