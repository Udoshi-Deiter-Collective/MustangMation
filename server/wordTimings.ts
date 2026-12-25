/**
 * Word timings from the two sources that are not the local aligner (D-16): ElevenLabs' per-character alignment, and a
 * paid transcription of a finished take mapped back onto the script so captions stay verbatim. Pure.
 */
import type { CaptionWord } from '../src/types/media';
import { captionTokens, estimateWordTimings } from './captionAlign';

/**
 * Same figure as MAX_STORED_CAPTION_WORDS (captionTimings.ts, which cannot be imported here without a cycle). It also
 * bounds the edit-distance table at about 4M cells.
 */
export const MAX_TIMED_WORDS = 2000;
const BACKWARDS_TOLERANCE_SEC = 0.05;
const MIN_MATCH_RATIO = 0.6;
const MIN_WORD_SEC = 0.05;

export interface CharacterAlignment {
  characters: readonly string[];
  character_start_times_seconds: readonly number[];
  character_end_times_seconds: readonly number[];
}

const ms = (value: number): number => Math.round(value * 1000) / 1000;

/** One timed word per script token, or null when the alignment cannot be trusted to describe `text`. */
export function wordsFromCharacterAlignment(text: string, alignment: CharacterAlignment): CaptionWord[] | null {
  const tokens = captionTokens(text);
  const { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } = alignment;
  if (tokens.length === 0 || tokens.length > MAX_TIMED_WORDS || characters.length !== starts.length || characters.length !== ends.length) return null;

  const words: CaptionWord[] = [];
  let current: CaptionWord | null = null;
  let previousStart = 0;
  for (let i = 0; i < characters.length; i += 1) {
    const start = starts[i];
    const end = ends[i];
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) return null;
    if (start < previousStart - BACKWARDS_TOLERANCE_SEC || end < start - BACKWARDS_TOLERANCE_SEC) return null;
    previousStart = start;
    if (characters[i].trim() === '') {
      if (current) words.push(current);
      current = null;
    } else if (current) {
      current = { text: current.text + characters[i], start: current.start, end: ms(Math.max(current.end, end)) };
    } else {
      current = { text: characters[i], start: ms(start), end: ms(Math.max(start, end)) };
    }
  }
  if (current) words.push(current);
  return words.length === tokens.length && words.every((word, i) => word.text === tokens[i]) ? words : null;
}

const normalise = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Levenshtein over words; returns, per script token, the transcript index it matches exactly, or -1. */
function exactMatches(script: readonly string[], heard: readonly string[]): number[] {
  const same = (i: number, j: number): boolean => script[i] !== '' && script[i] === heard[j];
  const rows = Array.from({ length: script.length + 1 }, () => new Int32Array(heard.length + 1));
  for (let i = 0; i <= script.length; i += 1) rows[i][0] = i;
  for (let j = 0; j <= heard.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= script.length; i += 1) {
    for (let j = 1; j <= heard.length; j += 1) {
      rows[i][j] = Math.min(rows[i - 1][j - 1] + (same(i - 1, j - 1) ? 0 : 1), rows[i - 1][j] + 1, rows[i][j - 1] + 1);
    }
  }
  const matches = new Array<number>(script.length).fill(-1);
  let i = script.length;
  let j = heard.length;
  while (i > 0 && j > 0) {
    const equal = same(i - 1, j - 1);
    if (rows[i][j] === rows[i - 1][j - 1] + (equal ? 0 : 1)) {
      if (equal) matches[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else if (rows[i][j] === rows[i - 1][j] + 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return matches;
}

/**
 * Puts a transcript's times on the script's own words. A run the transcriber heard differently ("26,000" as
 * "twenty six thousand") shares the time of what was heard in its place, by letter count. Null when too little of the
 * script was recognised to trust any of it.
 */
export function reconcileTranscript(
  scriptTokens: readonly string[], transcriptWords: readonly CaptionWord[],
): { words: CaptionWord[]; matchRatio: number } | null {
  if (scriptTokens.length === 0 || scriptTokens.length > MAX_TIMED_WORDS || transcriptWords.length > MAX_TIMED_WORDS) return null;
  const script = scriptTokens.map(normalise);
  const matches = exactMatches(script, transcriptWords.map((word) => normalise(word.text)));
  // Punctuation-only tokens (a lone dash) are never heard, so they do not count against the recognition.
  const spoken = script.filter(Boolean).length;
  const matchRatio = spoken === 0 ? 0 : matches.filter((m) => m >= 0).length / spoken;
  if (matchRatio < MIN_MATCH_RATIO) return null;

  const words: CaptionWord[] = [];
  let i = 0;
  let nextHeard = 0;
  while (i < scriptTokens.length) {
    const match = matches[i];
    if (match >= 0) {
      words.push({ text: scriptTokens[i], start: transcriptWords[match].start, end: transcriptWords[match].end });
      nextHeard = match + 1;
      i += 1;
      continue;
    }
    let end = i;
    while (end < scriptTokens.length && matches[end] < 0) end += 1;
    const heard = transcriptWords.slice(nextHeard, end < scriptTokens.length ? matches[end] : transcriptWords.length);
    let first = i;
    let spanStart = heard.length ? heard[0].start : (words.length ? words[words.length - 1].end : 0);
    const spanEnd = heard.length
      ? heard[heard.length - 1].end
      : Math.max(spanStart, end < scriptTokens.length ? transcriptWords[matches[end]].start : spanStart);
    // Nothing was heard and there is no gap: share the word before, so no caption word is left without time.
    if (spanEnd - spanStart < MIN_WORD_SEC * (end - i) && words.length) {
      spanStart = words[words.length - 1].start;
      words.pop();
      first = i - 1;
    }
    words.push(...estimateWordTimings(scriptTokens.slice(first, end), spanStart, Math.max(spanStart, spanEnd)));
    i = end;
  }

  let floor = 0;
  return {
    matchRatio,
    words: words.map((word) => {
      const start = ms(Math.max(floor, word.start));
      floor = start;
      return { text: word.text, start, end: ms(Math.max(start, word.end)) };
    }),
  };
}
