/**
 * The one server reader of a voiceover take's timeline. Takes plain values (a version row's details), so routes,
 * handlers and tests share it.
 */
import { z } from 'zod';
import type { CaptionWord } from '../src/types/media';
import type { StoryboardScene, VideoFormat } from '../src/types/pipeline';
import { narrationTimeline, type NarrationTimeline, type TimingSource } from '../src/utils/narrationTimeline';
import { placeOnMaster } from './captionAlign';
import { MAX_STORED_CAPTION_WORDS } from './captionTimings';

export interface TakeWords {
  /** Raw-take seconds: the lead silence is still in them. */
  words: CaptionWord[];
  timingSource: TimingSource;
  leadTrimSec: number;
}

const takeWordsSchema = z.object({
  words: z.array(z.object({ text: z.string(), start: z.number().nonnegative(), end: z.number().nonnegative() })).min(1).max(MAX_STORED_CAPTION_WORDS),
  timingSource: z.enum(['provider', 'transcript', 'flite', 'pauses', 'estimated']),
  leadTrimSec: z.number().nonnegative(),
});

/** Null for a take made before word timings were stored, or whose details are malformed. */
export function storedTakeWords(details: Record<string, unknown>): TakeWords | null {
  const parsed = takeWordsSchema.safeParse(details);
  return parsed.success ? parsed.data : null;
}

export function timelineForTake(
  scenes: readonly StoryboardScene[], format: VideoFormat, details: Record<string, unknown>,
): NarrationTimeline | { problem: string } | null {
  const take = storedTakeWords(details);
  if (!take) return null;
  const words = placeOnMaster(take.words, { offsetSec: 0, speed: 1, leadTrimSec: take.leadTrimSec });
  return narrationTimeline(scenes, words, format, take.timingSource);
}
