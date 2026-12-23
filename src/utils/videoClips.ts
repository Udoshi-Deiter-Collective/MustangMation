import type { StoryboardScene } from '../types/pipeline';

/** Google Omni makes whole-second clips between these lengths. */
export const CLIP_MIN_SEC = 3;
export const CLIP_MAX_SEC = 15;
/** Google's list price for 1080p output when this was written; used for estimates only. */
export const OMNI_USD_PER_SEC = 0.104;

type Slot = Pick<StoryboardScene, 'startSec' | 'endSec'>;

/** Seconds to request for a scene (rounded up so the clip always covers it), or null when it is too long for one clip. */
export function clipSeconds(scene: Slot): number | null {
  const slot = scene.endSec - scene.startSec;
  if (!Number.isFinite(slot) || slot <= 0 || slot > CLIP_MAX_SEC + 0.001) return null;
  return Math.max(CLIP_MIN_SEC, Math.ceil(slot - 0.001));
}

export function estimateClipCostUsd(scenes: readonly Slot[]): number {
  return scenes.reduce((sum, scene) => sum + (clipSeconds(scene) ?? 0), 0) * OMNI_USD_PER_SEC;
}

export function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}
