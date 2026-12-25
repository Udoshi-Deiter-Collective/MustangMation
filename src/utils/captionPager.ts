/**
 * Pages timed script words into burned-in captions. Pure, with relative imports only, so the
 * server, the canvas renderer, the Player and the Remotion bundle share one set of rules.
 */
import type { CaptionWord } from '../types/media';

export interface CaptionPage { words: CaptionWord[]; relaxed: boolean }
/** `overflow`: a lone word is wider than the band even at the smallest size, so it must shrink further. */
export interface PagedCaption extends CaptionPage { lines: string[]; startSec: number; endSec: number; overflow: boolean }
/** Width in px of a line at the design size. */
export type MeasureText = (text: string) => number;
export interface LineSplit { lines: string[]; widest: number; overflow: boolean }

export const PAGE_MIN_WORDS = 5;
export const PAGE_MAX_WORDS = 7;
export const PAGE_MAX_LINES = 2;
export const PAGE_HOLD_SEC = 0.6;
export const PAGE_PAUSE_SEC = 0.7;
/** Smallest caption size over the design size: 40 px of 60 px. */
export const PAGE_MIN_SCALE = 40 / 60;

export const PAGER_WEIGHTS = Object.freeze({
  /** Per word under PAGE_MIN_WORDS, on the final page and on any other page. */
  missingWordFinal: 6,
  missingWord: 40,
  endsSentence: 0,
  endsClause: 2,
  endsMidClause: 7,
  buriedSentenceEnd: 3,
  pauseInside: 5,
  oneWordPage: 30,
  /** Line-break preferences, as shares of the band width added to the difference of the two lines. */
  breakAfterPunctuation: -0.25,
  lineEndsOnFunctionWord: 0.25,
});

const DASH_RUN = /[—–]+/g;
const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '}', '»']);
const ABBREVIATIONS = new Set(['dr.', 'mr.', 'mrs.', 'ms.', 'prof.', 'sr.', 'jr.', 'st.', 'mt.', 'vs.', 'approx.']);

const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'to', 'and', 'or', 'for', 'with', 'at', 'by', 'is']);

const letterCount = (text: string) => Math.max(1, text.replace(/[^\p{L}\p{N}]/gu, '').length);
const hasContent = (text: string) => /[\p{L}\p{N}]/u.test(text);

function splitAtDashes(token: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const run of token.matchAll(DASH_RUN)) {
    const after = run.index + run[0].length;
    const left = token.slice(from, run.index);
    const right = token.slice(after);
    // A dash between figures is a range ("8–10", "$5—$10"), not a break between words.
    const numberRange = /[\d%]$/.test(left) && /^\p{Sc}?\d/u.test(right);
    if (numberRange || !hasContent(left) || !hasContent(right)) continue;
    pieces.push(token.slice(from, after));
    from = after;
  }
  return [...pieces, token.slice(from)];
}

/** Splits tokens glued by a dash, sharing each token's time between the parts by letter count. */
export function displayWords(words: readonly CaptionWord[]): CaptionWord[] {
  return words.flatMap((word) => {
    const pieces = splitAtDashes(word.text);
    if (pieces.length === 1) return [{ ...word }];
    const weights = pieces.map(letterCount);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const boundary = (count: number) => word.start
      + (word.end - word.start) * weights.slice(0, count).reduce((sum, weight) => sum + weight, 0) / total;
    return pieces.map((text, i) => ({
      text,
      start: boundary(i),
      end: i === pieces.length - 1 ? word.end : boundary(i + 1),
    }));
  });
}

// A loop, not `[...]*$`: an end-anchored repeat backtracks quadratically on a long run of marks.
function stripClosers(text: string): string {
  let end = text.length;
  while (end > 0 && CLOSERS.has(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

export function isSentenceEnd(text: string): boolean {
  const core = stripClosers(text);
  if (!/[.!?…]$/.test(core)) return false;
  const bare = core.replace(/^[^\p{L}\p{N}]+/u, '');
  return !(/^(?:\p{L}\.){2,}$/u.test(bare) || /^\p{Lu}\.$/u.test(bare) || ABBREVIATIONS.has(bare.toLowerCase()));
}

export function isClauseEnd(text: string): boolean {
  return /[,;:—–]$/.test(stripClosers(text));
}

interface Script {
  words: readonly CaptionWord[];
  starts: boolean[];
  ends: boolean[];
}

function toScript(words: readonly CaptionWord[]): Script {
  const sentenceEnds = words.map((word) => isSentenceEnd(word.text));
  return {
    words,
    starts: words.map((_, i) => i === 0 || sentenceEnds[i - 1]),
    ends: sentenceEnds.map((end, i) => end || i === words.length - 1),
  };
}

/**
 * A break before word `cut` must not leave a sentence's first word ending a page, nor its last
 * word starting one. Both only bite on sentences of two or more words.
 */
function mayBreak({ words, starts, ends }: Script, cut: number): boolean {
  if (cut <= 0 || cut >= words.length) return true;
  return !(starts[cut - 1] && !ends[cut - 1]) && !(ends[cut] && !starts[cut]);
}

function pageCost({ words, ends }: Script, from: number, to: number): number {
  const length = to - from;
  const isFinal = to === words.length;
  let cost = Math.max(0, PAGE_MIN_WORDS - length)
    * (isFinal ? PAGER_WEIGHTS.missingWordFinal : PAGER_WEIGHTS.missingWord);
  if (length === 1) cost += PAGER_WEIGHTS.oneWordPage;
  if (ends[to - 1]) cost += PAGER_WEIGHTS.endsSentence;
  else cost += isClauseEnd(words[to - 1].text) ? PAGER_WEIGHTS.endsClause : PAGER_WEIGHTS.endsMidClause;
  for (let i = from; i < to - 1; i += 1) {
    if (ends[i]) cost += PAGER_WEIGHTS.buriedSentenceEnd;
    if (words[i + 1].start - words[i].end > PAGE_PAUSE_SEC) cost += PAGER_WEIGHTS.pauseInside;
  }
  return cost;
}

/** Cheapest page boundaries over words [from, to): dynamic programming, O(n x PAGE_MAX_WORDS). */
function cheapestPages(
  script: Script,
  from: number,
  to: number,
  allowed: (start: number, end: number) => boolean,
): [number, number][] | null {
  const cost = new Array<number>(to - from + 1).fill(Infinity);
  const previous = new Array<number>(to - from + 1).fill(-1);
  cost[0] = 0;
  for (let end = from + 1; end <= to; end += 1) {
    // Shortest last page first, so that a tie leaves the longer page earlier.
    for (let start = end - 1; start >= Math.max(from, end - PAGE_MAX_WORDS); start -= 1) {
      if (cost[start - from] === Infinity || !allowed(start, end)) continue;
      const total = cost[start - from] + pageCost(script, start, end);
      if (total < cost[end - from]) {
        cost[end - from] = total;
        previous[end - from] = start;
      }
    }
  }
  if (cost[to - from] === Infinity) return null;
  const pages: [number, number][] = [];
  for (let end = to; end > from; end = previous[end - from]) pages.unshift([previous[end - from], end]);
  return pages;
}

export function paginate(words: readonly CaptionWord[]): CaptionPage[] {
  const script = toScript(displayWords(words));
  const count = script.words.length;
  // Sentence rules forbid at most two neighbouring breaks, so a 5-to-7 word page can always
  // be cut and the minimum never has to be relaxed here.
  const pages = cheapestPages(script, 0, count, (start, end) => (
    mayBreak(script, end) && (end === count || end - start >= PAGE_MIN_WORDS)
  ));
  return (pages ?? []).map(([start, end]) => ({ words: script.words.slice(start, end), relaxed: false }));
}

function lineBreakScore(head: readonly string[], widths: readonly number[], maxWidth: number): number {
  const last = head[head.length - 1];
  const difference = Math.abs(widths[0] - widths[1]);
  if (isSentenceEnd(last) || isClauseEnd(last)) return difference + PAGER_WEIGHTS.breakAfterPunctuation * maxWidth;
  const bare = last.toLowerCase().replace(/[^\p{L}]/gu, '');
  return FUNCTION_WORDS.has(bare) ? difference + PAGER_WEIGHTS.lineEndsOnFunctionWord * maxWidth : difference;
}

/** Chooses the line break for one page; the caller only picks a font size for the chosen lines. */
export function splitLines(page: readonly CaptionWord[], measure: MeasureText, maxWidth: number): LineSplit {
  const tokens = page.map((word) => word.text);
  const whole = tokens.join(' ');
  const wholeWidth = measure(whole);
  const oneLine: LineSplit = { lines: [whole], widest: wholeWidth, overflow: wholeWidth > maxWidth };
  if (tokens.length < 2 || (tokens.length <= 3 && !oneLine.overflow)) return oneLine;

  const candidates = tokens.slice(1).map((_, i) => {
    const head = tokens.slice(0, i + 1);
    const tail = tokens.slice(i + 1);
    const lines = [head.join(' '), tail.join(' ')];
    const widths = lines.map(measure);
    const widest = Math.max(...widths);
    return {
      split: { lines, widest, overflow: widest > maxWidth },
      loneWord: tokens.length >= 4 && (head.length < 2 || tail.length < 2),
      score: lineBreakScore(head, widths, maxWidth),
    };
  });
  // Fitting the band comes first, then no one-word line, then the look of the break.
  const [best] = [...candidates].sort((a, b) => (
    Number(a.split.overflow) - Number(b.split.overflow)
    || Number(a.loneWord) - Number(b.loneWord)
    || a.score - b.score
  ));
  return best.split;
}

/** A page stays up until the next one starts, for at most PAGE_HOLD_SEC after its last word. */
export function pageTimes(pages: readonly CaptionPage[], durationSec: number): { startSec: number; endSec: number }[] {
  const starts = pages.map((page) => Math.min(page.words[0].start, durationSec));
  return pages.map((page, i) => {
    const startSec = starts[i];
    const held = page.words[page.words.length - 1].end + PAGE_HOLD_SEC;
    const next = i + 1 < starts.length ? starts[i + 1] : durationSec;
    return { startSec, endSec: Math.max(startSec, Math.min(held, next, durationSec)) };
  });
}

/**
 * Pages again any page that cannot fit even at the smallest size. Width is a hard limit, so the
 * five-word minimum gives way first, and the sentence rules only if nothing else fits.
 */
function fitToWidth(words: readonly CaptionWord[], measure: MeasureText, maxWidth: number, minScale: number): CaptionPage[] {
  const script = toScript(words);
  const fits = (start: number, end: number) => (
    end - start === 1 || splitLines(words.slice(start, end), measure, maxWidth).widest * minScale <= maxWidth
  );
  let from = 0;
  return paginate(words).flatMap((page) => {
    const start = from;
    const end = start + page.words.length;
    from = end;
    if (splitLines(page.words, measure, maxWidth).widest * minScale <= maxWidth) return [page];
    const smaller = cheapestPages(script, start, end, (a, b) => fits(a, b) && (b === end || mayBreak(script, b)))
      ?? cheapestPages(script, start, end, fits)
      ?? [];
    return smaller.map(([a, b]) => ({ words: words.slice(a, b), relaxed: true }));
  });
}

export function pageCaptions(
  words: readonly CaptionWord[],
  opts: { measure: MeasureText; maxWidth: number; durationSec: number; minScale?: number },
): PagedCaption[] {
  const { measure, maxWidth, durationSec, minScale = PAGE_MIN_SCALE } = opts;
  const pages = fitToWidth(displayWords(words), measure, maxWidth, minScale);
  const times = pageTimes(pages, durationSec);
  return pages.map((page, i) => {
    const { lines, widest } = splitLines(page.words, measure, maxWidth);
    return { ...page, ...times[i], lines, overflow: widest * minScale > maxWidth };
  });
}

/** The page whose [startSec, endSec) holds the time; both renderers ask once per frame. */
export function captionPageAt(pages: readonly PagedCaption[], timeSec: number): PagedCaption | null {
  let low = 0;
  let high = pages.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (pages[middle].startSec <= timeSec) low = middle + 1;
    else high = middle - 1;
  }
  return high >= 0 && timeSec < pages[high].endSec ? pages[high] : null;
}
