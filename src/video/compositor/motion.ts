/** Timing shared by everything that moves. All of it depends on the frame number only. */

/** A critically damped settle, one value per frame; the shape earlier masters were made with. */
const SETTLE = [0, 0.20996, 0.5079, 0.72391, 0.854, 0.92567, 0.96315, 0.98209, 0.99142, 0.99594, 1] as const;

export function settle(framesSince: number): number {
  return SETTLE[Math.min(SETTLE.length - 1, Math.max(0, Math.floor(framesSince)))]!;
}

/** Where `value` lies between two points, from 0 to 1. */
export function progress(value: number, from: number, to: number): number {
  return Math.min(1, Math.max(0, (value - from) / (to - from)));
}

export function visibleAt<T extends { showFromSec: number; hideAtSec: number }>(items: readonly T[], timeSec: number): T[] {
  return items.filter((item) => timeSec >= item.showFromSec && timeSec < item.hideAtSec);
}
