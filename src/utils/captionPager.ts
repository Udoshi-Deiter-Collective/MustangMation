/**
 * Pages timed script words into burned-in captions. Pure, with relative imports only, so the
 * server, the canvas renderer, the Player and the Remotion bundle share one set of rules.
 */
import type { CaptionWord } from '../types/media';

export interface CaptionPage { words: CaptionWord[]; relaxed: boolean }

export const PAGE_MIN_WORDS = 5;
export const PAGE_MAX_WORDS = 7;
export const PAGE_MAX_LINES = 2;
export const PAGE_HOLD_SEC = 0.6;
export const PAGE_PAUSE_SEC = 0.7;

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
});

const DASH_RUN = /[—–]+/g;
const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '}', '»']);
const ABBREVIATIONS = new Set(['dr.', 'mr.', 'mrs.', 'ms.', 'prof.', 'sr.', 'jr.', 'st.', 'mt.', 'vs.', 'approx.']);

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
