import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CaptionWord } from '../src/types/media';

const run = promisify(execFile);

export interface Phone { phone: string; end: number }
export interface AlignmentResult { words: CaptionWord[]; source: 'flite' | 'estimated'; costRatio: number | null }

/** Above this edit-cost / phone-count ratio the phone alignment is not trusted and timings are estimated. */
export const ALIGN_MAX_COST_RATIO = 0.15;
/**
 * Bounds on the alignment work. The edit-distance table is (phones + 1)^2 cells, so above MAX_ALIGN_PHONES (about
 * 36 MB of Int32 rows) the words are estimated over the voiced span instead. A 68 s narration is about 700 phones.
 * Above MAX_ALIGN_TOKENS words only the sentence is synthesized; the per-token flite runs are skipped.
 */
export const MAX_ALIGN_PHONES = 3000;
export const MAX_ALIGN_TOKENS = 750;
const TOKEN_CONCURRENCY = 4;
const FLITE_TIMEOUT_MS = 15000;
const FLITE_MAX_BUFFER = 2 * 1024 * 1024;

const ms = (value: number): number => Math.round(value * 1000) / 1000;

/** Parses `flite -psdur` output (`phone:endSec` pairs) in order; includes `pau`. */
export function parsePsdur(stdout: string): Phone[] {
  const phones: Phone[] = [];
  for (const match of stdout.matchAll(/([a-z]+):(\d+(?:\.\d+)?)/gi)) {
    phones.push({ phone: match[1].toLowerCase(), end: Number(match[2]) });
  }
  return phones;
}

/** Same tokenisation as the renderer's caption words. */
export function captionTokens(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

interface TimedPhone { phone: string; start: number; end: number }

/** Drops pau but keeps each remaining phone's start = the previous phone's end (pau included). */
function voicedPhones(phones: Phone[]): TimedPhone[] {
  const out: TimedPhone[] = [];
  let previousEnd = 0;
  for (const p of phones) {
    if (p.phone !== 'pau') out.push({ phone: p.phone, start: previousEnd, end: p.end });
    previousEnd = p.end;
  }
  return out;
}

/** Levenshtein over phone symbols; returns, per token phone, the matched sentence phone index (or -1) and the cost. */
function editAlign(tokenSeq: string[], sentenceSeq: string[]): { mapping: number[]; cost: number } {
  const n = tokenSeq.length;
  const m = sentenceSeq.length;
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = 0; i <= n; i += 1) dp[i][0] = i;
  for (let j = 0; j <= m; j += 1) dp[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const sub = dp[i - 1][j - 1] + (tokenSeq[i - 1] === sentenceSeq[j - 1] ? 0 : 1);
      dp[i][j] = Math.min(sub, dp[i - 1][j] + 1, dp[i][j - 1] + 1);
    }
  }
  const mapping = new Array<number>(n).fill(-1);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const same = tokenSeq[i - 1] === sentenceSeq[j - 1];
    if (dp[i][j] === dp[i - 1][j - 1] + (same ? 0 : 1)) {
      mapping[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else if (dp[i][j] === dp[i - 1][j] + 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return { mapping, cost: dp[n][m] };
}

/**
 * Maps caption tokens onto the sentence phone timeline. A token starts at its first matched phone's start and
 * ends at its last matched phone's end; tokens without any matched phone share the gap between their neighbours.
 */
export function alignTokensToPhones(tokens: string[], tokenPhones: string[][], sentence: Phone[]): { words: CaptionWord[]; costRatio: number } {
  const voiced = voicedPhones(sentence);
  const flat: string[] = [];
  const owner: number[] = [];
  tokens.forEach((_, t) => {
    for (const phone of (tokenPhones[t] ?? []).filter((p) => p !== 'pau')) {
      flat.push(phone);
      owner.push(t);
    }
  });
  const { mapping, cost } = editAlign(flat, voiced.map((p) => p.phone));
  const first = new Array<number>(tokens.length).fill(-1);
  const last = new Array<number>(tokens.length).fill(-1);
  mapping.forEach((sentenceIdx, k) => {
    if (sentenceIdx < 0) return;
    const t = owner[k];
    if (first[t] < 0 || sentenceIdx < first[t]) first[t] = sentenceIdx;
    if (sentenceIdx > last[t]) last[t] = sentenceIdx;
  });

  const spans: Array<{ start: number; end: number } | null> = tokens.map((_, t) => (
    first[t] >= 0 ? { start: voiced[first[t]].start, end: voiced[last[t]].end } : null
  ));
  const timelineStart = voiced[0]?.start ?? 0;
  const timelineEnd = voiced[voiced.length - 1]?.end ?? 0;
  const words: CaptionWord[] = [];
  let t = 0;
  while (t < tokens.length) {
    const span = spans[t];
    if (span) {
      words.push({ text: tokens[t], start: ms(span.start), end: ms(Math.max(span.start, span.end)) });
      t += 1;
      continue;
    }
    let run = t;
    while (run < tokens.length && !spans[run]) run += 1;
    const gapStart = words.length ? words[words.length - 1].end : timelineStart;
    const next = spans[run];
    const gapEnd = next ? Math.max(gapStart, next.start) : Math.max(gapStart, timelineEnd);
    const filled = estimateWordTimings(tokens.slice(t, run), gapStart, gapEnd);
    words.push(...filled);
    t = run;
  }
  const costRatio = voiced.length === 0 ? (flat.length === 0 ? 0 : 1) : cost / voiced.length;
  return { words, costRatio: Math.round(costRatio * 10000) / 10000 };
}

/** Splits spanStart..spanEnd across tokens by alphanumeric length; contiguous; the last end is exactly spanEnd. */
export function estimateWordTimings(tokens: string[], spanStart: number, spanEnd: number): CaptionWord[] {
  if (tokens.length === 0) return [];
  const weights = tokens.map((token) => Math.max(1, token.replace(/[^a-z0-9]/gi, '').length));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const span = Math.max(0, spanEnd - spanStart);
  const words: CaptionWord[] = [];
  let acc = 0;
  let cursor = ms(spanStart);
  tokens.forEach((text, i) => {
    acc += weights[i];
    const end = i === tokens.length - 1 ? ms(spanEnd) : ms(spanStart + (span * acc) / total);
    const safeEnd = Math.max(cursor, end);
    words.push({ text, start: cursor, end: safeEnd });
    cursor = safeEnd;
  });
  return words;
}

/** Words spread over the sentence's voiced span, labelled estimated. */
function estimateOverVoiced(tokens: string[], sentence: Phone[], costRatio: number | null): AlignmentResult {
  const voiced = voicedPhones(sentence);
  const start = voiced[0]?.start ?? 0;
  const end = voiced[voiced.length - 1]?.end ?? 0;
  return { words: estimateWordTimings(tokens, start, end), source: 'estimated', costRatio };
}

/** Phone alignment with an honest estimated fallback when the edit cost is too high or the work is too large. */
export function alignWithPhones(tokens: string[], tokenPhones: string[][], sentence: Phone[]): AlignmentResult {
  const tokenPhoneCount = tokenPhones.reduce((sum, phones) => sum + phones.filter((p) => p !== 'pau').length, 0);
  if (tokenPhoneCount > MAX_ALIGN_PHONES || voicedPhones(sentence).length > MAX_ALIGN_PHONES) {
    return estimateOverVoiced(tokens, sentence, null);
  }
  const aligned = alignTokensToPhones(tokens, tokenPhones, sentence);
  if (aligned.costRatio <= ALIGN_MAX_COST_RATIO) {
    return { words: aligned.words, source: 'flite', costRatio: aligned.costRatio };
  }
  return estimateOverVoiced(tokens, sentence, aligned.costRatio);
}

/**
 * Maps times on a narration clip to master time: trim the lead, then divide by atempo speed and add the scene offset.
 * Words that end before the trim are clamped to the clip start.
 */
export function placeOnMaster(words: CaptionWord[], at: { offsetSec: number; speed: number; leadTrimSec: number }): CaptionWord[] {
  const speed = at.speed > 0 ? at.speed : 1;
  const place = (t: number) => ms(at.offsetSec + Math.max(0, t - at.leadTrimSec) / speed);
  return words.map((word) => ({ text: word.text, start: place(word.start), end: place(word.end) }));
}

export type FliteRunner = (text: string, signal?: AbortSignal) => Promise<string>;

/** Above this the narration is not passed to flite at all and the caller falls back to estimated timings. */
const FLITE_MAX_TEXT_BYTES = 64 * 1024;

/**
 * Phone timings for `text` spoken as ONE utterance, which is how the renderer's `flite=textfile=` filter synthesizes
 * it (flite_text_to_wave). `flite -f` would split the text into utterances at sentence and colon breaks, each with
 * its own lead and tail pause and its own clock starting at 0, so its timeline would not match the mixed audio.
 * The text is a single argv element after `-t` (flite consumes it verbatim, even if it starts with "-"); execFile
 * takes an argument array and there is no shell.
 */
export const defaultFliteRunner: FliteRunner = async (text, signal) => {
  const trimmed = text.trim();
  if (Buffer.byteLength(trimmed) > FLITE_MAX_TEXT_BYTES) throw new Error('narration too long to align');
  const { stdout } = await run('flite', ['-voice', 'slt', '-t', trimmed, '-psdur', '-o', 'none'],
    { timeout: FLITE_TIMEOUT_MS, maxBuffer: FLITE_MAX_BUFFER, signal });
  return stdout;
};

let availability: Promise<boolean> | null = null;

/** True when the flite binary can be executed (Debian's 2.2-5 exits 1 on --version, so only a spawn failure counts). */
export function fliteAvailable(): Promise<boolean> {
  availability ??= run('flite', ['--version'], { timeout: 5000 }).then(
    () => true,
    (error: unknown) => typeof (error as { code?: unknown }).code !== 'string' || (error as { code: string }).code !== 'ENOENT',
  );
  return availability;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Forced alignment against flite's own phoneme timings. Returns null when flite is unavailable or fails, so the
 * caller can fall back to estimateWordTimings (no crash, no paid call).
 */
export async function alignWithFlite(text: string, opts: { runFlite?: FliteRunner; signal?: AbortSignal } = {}): Promise<AlignmentResult | null> {
  const tokens = captionTokens(text);
  if (tokens.length === 0) return { words: [], source: 'flite', costRatio: 0 };
  const runFlite = opts.runFlite ?? defaultFliteRunner;
  try {
    const sentence = parsePsdur(await runFlite(tokens.join(' '), opts.signal));
    if (tokens.length > MAX_ALIGN_TOKENS) return estimateOverVoiced(tokens, sentence, null);
    const distinct = [...new Set(tokens)];
    const phonesByToken = new Map<string, string[]>();
    await mapPool(distinct, TOKEN_CONCURRENCY, async (token) => {
      const phones = parsePsdur(await runFlite(token, opts.signal)).map((p) => p.phone).filter((p) => p !== 'pau');
      phonesByToken.set(token, phones);
    });
    return alignWithPhones(tokens, tokens.map((t) => phonesByToken.get(t) ?? []), sentence);
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    return null;
  }
}
