/**
 * Word timings for a recorded take from its own pauses, without a paid transcription.
 *
 * A voice pauses at punctuation, so the script's phrases are matched to the pauses heard in the recording and the words
 * inside each phrase share its time in proportion to how long flite takes to say them ("2016" is far longer than its
 * four characters). When the match is not convincing nothing is returned, and the caller keeps its labelled estimate.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CaptionWord } from '../src/types/media';
import { MAX_ALIGN_TOKENS, defaultFliteRunner, parsePsdur, type FliteRunner } from './captionAlign';

const run = promisify(execFile);

export interface Pause { start: number; end: number }

const PAUSE_FILTER = 'silencedetect=n=-38dB:d=0.12';
const TOKEN_CONCURRENCY = 4;
/** A phrase spoken this many times faster or slower than the whole take means the match is wrong. */
const MAX_RATE_SPREAD = 1.7;
const MISSED_SENTENCE_COST = 0.8;
const MISSED_CLAUSE_COST = 0.08;
const UNUSED_PAUSE_COST = 0.15;

const ms = (value: number): number => Math.round(value * 1000) / 1000;
const endsSentence = (token: string): boolean => /[.!?…]["'”’)]*$/.test(token);
const endsClause = (token: string): boolean => /[,;:—–]["'”’)]*$/.test(token);

export function parsePauses(stderr: string): Pause[] {
  const starts = [...stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  return starts.flatMap((start, i) => (ends[i] > start ? [{ start: Math.max(0, start), end: ends[i] }] : []));
}

export async function measurePauses(file: string, signal?: AbortSignal): Promise<Pause[]> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', PAUSE_FILTER, '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024, signal });
  return parsePauses(stderr);
}

/** Seconds flite takes to say each word on its own. */
export async function spokenLengths(tokens: readonly string[], opts: { runFlite?: FliteRunner; signal?: AbortSignal } = {}): Promise<number[]> {
  const runFlite = opts.runFlite ?? defaultFliteRunner;
  const distinct = [...new Set(tokens)];
  const lengths = new Map<string, number>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(TOKEN_CONCURRENCY, distinct.length) }, async () => {
    while (next < distinct.length) {
      const token = distinct[next++];
      let previous = 0;
      let total = 0;
      for (const { phone, end } of parsePsdur(await runFlite(token, opts.signal))) {
        if (phone !== 'pau') total += end - previous;
        previous = end;
      }
      lengths.set(token, Math.max(0.05, total));
    }
  }));
  return tokens.map((token) => lengths.get(token) ?? 0.05);
}

interface Anchor { cost: number; from: number; pauseFrom: number }

/** Null when the pauses do not fit the punctuation. `lengths` holds each token's relative spoken length. */
export function alignToPauses(tokens: readonly string[], lengths: readonly number[], pauses: readonly Pause[], voiced: { start: number; end: number }): CaptionWord[] | null {
  const inner = pauses.filter((p) => p.start > voiced.start + 0.05 && p.end < voiced.end - 0.05);
  const breaks = tokens.flatMap((t, i) => (i < tokens.length - 1 && (endsSentence(t) || endsClause(t)) ? [i] : []));
  if (tokens.length === 0 || inner.length === 0 || breaks.length === 0) return null;

  const before = [0];
  for (const length of lengths) before.push(before[before.length - 1] + length);
  const quiet = [0];
  for (const p of inner) quiet.push(quiet[quiet.length - 1] + p.end - p.start);
  const speech = voiced.end - voiced.start - quiet[inner.length];
  const rate = speech / before[tokens.length];
  if (!(rate > 0)) return null;

  // Node (b, p): the break after token breaks[b] is heard as pause p. The last row and column are the end of the take.
  const B = breaks.length;
  const P = inner.length;
  const tokenAfter = (b: number): number => (b < 0 ? 0 : b === B ? tokens.length : breaks[b] + 1);
  const resumes = (p: number): number => (p < 0 ? voiced.start : inner[p].end);
  const stops = (p: number): number => (p === P ? voiced.end : inner[p].start);
  const spoken = (from: number, to: number): number => stops(to) - resumes(from) - (quiet[to] - quiet[from + 1]);
  const missed = (from: number, to: number): number => breaks.slice(from + 1, to)
    .reduce((sum, i) => sum + (endsSentence(tokens[i]) ? MISSED_SENTENCE_COST : MISSED_CLAUSE_COST), 0);
  const step = (b0: number, p0: number, b: number, p: number): number => {
    const expected = (before[tokenAfter(b)] - before[tokenAfter(b0)]) * rate;
    return (spoken(p0, p) - expected) ** 2 / (expected + 0.2) + missed(b0, b) + (p - p0 - 1) * UNUSED_PAUSE_COST;
  };
  const best = new Map<string, Anchor>();
  const solve = (b: number, p: number): Anchor => {
    let found: Anchor = { cost: step(-1, -1, b, p), from: -1, pauseFrom: -1 };
    for (let b0 = 0; b0 < b; b0 += 1) {
      for (let p0 = 0; p0 < p; p0 += 1) {
        const cost = best.get(`${b0}:${p0}`)!.cost + step(b0, p0, b, p);
        if (cost < found.cost) found = { cost, from: b0, pauseFrom: p0 };
      }
    }
    return found;
  };
  for (let b = 0; b < B; b += 1) for (let p = 0; p < P; p += 1) best.set(`${b}:${p}`, solve(b, p));

  const phrases: { from: number; to: number; start: number; end: number; spoken: number }[] = [];
  let [b, p, node] = [B, P, solve(B, P)];
  for (;;) {
    phrases.unshift({ from: tokenAfter(node.from), to: tokenAfter(b), start: resumes(node.pauseFrom), end: stops(p), spoken: spoken(node.pauseFrom, p) });
    if (node.from < 0) break;
    [b, p] = [node.from, node.pauseFrom];
    node = best.get(`${b}:${p}`)!;
  }
  const heard = new Set(phrases.map((phrase) => phrase.to - 1));
  if (breaks.some((i) => endsSentence(tokens[i]) && !heard.has(i))) return null;
  const spread = (phrase: (typeof phrases)[number]): number => phrase.spoken / ((before[phrase.to] - before[phrase.from]) * rate);
  if (phrases.some((phrase) => !(spread(phrase) <= MAX_RATE_SPREAD && spread(phrase) >= 1 / MAX_RATE_SPREAD))) return null;

  return phrases.flatMap(({ from, to, start, end }) => {
    const share = (end - start) / (before[to] - before[from]);
    return tokens.slice(from, to).map((text, i) => ({
      text, start: ms(start + (before[from + i] - before[from]) * share), end: ms(start + (before[from + i + 1] - before[from]) * share),
    }));
  });
}

/** Null when this take cannot be timed from its pauses. */
export async function timeFromPauses(file: string, tokens: readonly string[], voiced: { start: number; end: number }, opts: { signal?: AbortSignal } = {}): Promise<CaptionWord[] | null> {
  if (tokens.length === 0 || tokens.length > MAX_ALIGN_TOKENS) return null;
  const [pauses, lengths] = await Promise.all([measurePauses(file, opts.signal), spokenLengths(tokens, opts)]);
  return alignToPauses(tokens, lengths, pauses, voiced);
}
