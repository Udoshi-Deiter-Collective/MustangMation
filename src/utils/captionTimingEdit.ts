import type { CaptionWord } from '../types/media';
import type { CaptionTimingsView } from '../types/pipeline';
import { CAPTION_CHUNK_SIZE } from './canvasRenderer';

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
  /** Word indexes per rendered line (<= 5 words one line, else two balanced lines). */
  lines: number[][];
}

export function groupByCaptionLine(words: readonly CaptionWord[]): CaptionGroup[] {
  const groups: CaptionGroup[] = [];
  for (let start = 0; start < words.length; start += CAPTION_CHUNK_SIZE) {
    const chunk = words.slice(start, start + CAPTION_CHUNK_SIZE).map((word, offset) => ({ index: start + offset, word }));
    const mid = Math.ceil(chunk.length / 2);
    const indexes = chunk.map((entry) => entry.index);
    groups.push({
      caption: groups.length + 1,
      words: chunk,
      lines: chunk.length <= 5 ? [indexes] : [indexes.slice(0, mid), indexes.slice(mid)],
    });
  }
  return groups;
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
