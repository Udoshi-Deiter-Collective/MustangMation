import type { CaptionWord } from '../types/media';
import type { CaptionTimingsView } from '../types/pipeline';
import { displayWords, paginate, splitLines } from './captionPager';

/** Mirrors the server rule in 05-13 (tolerance for rounding) plus the stricter UI-SPEC overlap wording. */
const EPSILON = 0.0001;
const OVERLAP_TOLERANCE = 0.01;
const END_SLACK_SEC = 0.5;

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function nudgeWord(words: readonly CaptionWord[], index: number, delta: number): CaptionWord[] {
  return words.map((word, i) => {
    if (i !== index) return word;
    const applied = Math.max(delta, -word.start);
    return { ...word, start: round2(word.start + applied), end: round2(word.end + applied) };
  });
}

export function setWordTime(
  words: readonly CaptionWord[],
  index: number,
  field: 'start' | 'end',
  value: number,
): CaptionWord[] {
  return words.map((word, i) => (i === index ? { ...word, [field]: round2(value) } : word));
}

export function resetWord(
  words: readonly CaptionWord[],
  baseline: readonly CaptionWord[],
  index: number,
): CaptionWord[] {
  const base = baseline[index];
  if (!base) return [...words];
  return words.map((word, i) => (i === index ? { ...base } : word));
}

/** First error per word index; an empty map means the timings can be saved. */
export function validateTimings(words: readonly CaptionWord[], durationSec: number): Record<number, string> {
  const errors: Record<number, string> = {};
  words.forEach((word, i) => {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start >= word.end - EPSILON) {
      errors[i] = 'Start must come before end.';
      return;
    }
    const prev = words[i - 1];
    if (prev && (word.start < prev.start - EPSILON || word.start < prev.end - OVERLAP_TOLERANCE - EPSILON)) {
      errors[i] = 'This word overlaps the previous word.';
      return;
    }
    if (word.start < -EPSILON || word.end > durationSec + END_SLACK_SEC + EPSILON) {
      errors[i] = `Times must stay within the voiceover length (${durationSec.toFixed(1)} s).`;
    }
  });
  return errors;
}

export interface CaptionGroup {
  /** 1-based caption number. */
  caption: number;
  words: { index: number; word: CaptionWord }[];
  /** Word indexes per line. The break is estimated from letter counts; the renderer measures the real font. */
  lines: number[][];
}

/** Average advance of a bold caption letter over the caption band's width (840 px at 60 px type). */
const ESTIMATED_LETTER_SHARE = 32 / 840;

/**
 * Groups words into the pages the viewer sees. The pager shows a token glued by a dash as separate words, but the
 * editor times the token as one, so it is listed once, where it begins.
 */
export function groupByCaptionLine(words: readonly CaptionWord[]): CaptionGroup[] {
  // One entry per displayed word: the index of the token it starts, or null for the rest of a split token.
  const tokenAt = words.flatMap((word, index) => displayWords([word]).map((_, piece) => (piece === 0 ? index : null)));
  const indexesIn = (from: number, to: number) => tokenAt.slice(from, to).filter((index): index is number => index !== null);
  let from = 0;
  return paginate(words).map((page, i) => {
    const start = from;
    from += page.words.length;
    const { lines } = splitLines(page.words, (text) => text.length * ESTIMATED_LETTER_SHARE, 1);
    const middle = lines.length < 2 ? from : start + lines[0].split(' ').length;
    return {
      caption: i + 1,
      words: indexesIn(start, from).map((index) => ({ index, word: words[index] })),
      lines: [indexesIn(start, middle), indexesIn(middle, from)].filter((line) => line.length > 0),
    };
  });
}

export function isDirty(draft: readonly CaptionWord[], saved: readonly CaptionWord[]): boolean {
  if (draft.length !== saved.length) return true;
  return draft.some(
    (word, i) => Math.abs(word.start - saved[i].start) >= 0.005 || Math.abs(word.end - saved[i].end) >= 0.005,
  );
}

export function sourceLabel(view: Pick<CaptionTimingsView, 'source' | 'baselineSource' | 'provider'>): string {
  const source = view.source === 'editor' ? view.baselineSource : view.source;
  if (source === 'flite') return 'Local alignment';
  if (source === 'estimated') return 'Estimated';
  if (view.provider === 'deepgram') return 'Deepgram';
  if (view.provider === 'elevenlabs') return 'ElevenLabs';
  return 'Provider';
}
