import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ALIGN_MAX_COST_RATIO, MAX_ALIGN_PHONES, MAX_ALIGN_TOKENS, alignTokensToPhones, alignWithFlite, alignWithPhones, captionTokens, estimateWordTimings,
  parsePsdur, placeOnMaster, type FliteRunner,
} from './captionAlign';

const fixture = (name: string) => readFileSync(new URL(`./testSupport/fixtures/flite/${name}`, import.meta.url), 'utf8');
const SENTENCE_TEXT = 'Bird flocks of 1,200 at 6% grow fast';
const TOKENS = captionTokens(SENTENCE_TEXT);
const tokenPhones = () => TOKENS.map((_, i) => parsePsdur(fixture(`token-${i + 1}.txt`)).map((p) => p.phone).filter((p) => p !== 'pau'));

test('parsePsdur returns ordered phones starting with pau', () => {
  const phones = parsePsdur(fixture('sentence.txt'));
  assert.equal(phones[0].phone, 'pau');
  for (let i = 1; i < phones.length; i += 1) assert.ok(phones[i].end > phones[i - 1].end);
  assert.ok(Math.abs(phones[phones.length - 1].end - 3.935) < 0.01);
});

test('captionTokens matches the renderer split rule', () => {
  assert.deepEqual(captionTokens('  Stop   growing 6% '), ['Stop', 'growing', '6%']);
  assert.deepEqual(captionTokens('   '), []);
});

test('alignTokensToPhones maps numbers and symbols through edit distance', () => {
  const { words, costRatio } = alignTokensToPhones(TOKENS, tokenPhones(), parsePsdur(fixture('sentence.txt')));
  assert.equal(words.length, TOKENS.length);
  assert.ok(costRatio < 0.15, `cost ${costRatio}`);
  words.forEach((w, i) => {
    assert.equal(w.text, TOKENS[i]);
    assert.ok(w.start <= w.end);
    if (i > 0) assert.ok(w.start >= words[i - 1].end - 0.001);
  });
  const count = words[3];
  assert.ok(count.end - count.start > 0.4);
  assert.ok(count.start >= 1.1 && count.end <= 3.0, `${count.start}-${count.end}`);
});

test('alignWithPhones falls back to estimated when phones do not match', () => {
  const garbage = TOKENS.map(() => ['zz']);
  const result = alignWithPhones(TOKENS, garbage, parsePsdur(fixture('sentence.txt')));
  assert.equal(result.source, 'estimated');
  assert.ok((result.costRatio ?? 0) > ALIGN_MAX_COST_RATIO);
  assert.equal(result.words.length, TOKENS.length);
});

test('estimateWordTimings splits by alphanumeric length', () => {
  const words = estimateWordTimings(['a', 'bigger', 'word'], 1, 2);
  assert.deepEqual(words.map((w) => w.start), [1, 1.091, 1.636]);
  assert.deepEqual(words.map((w) => w.end), [1.091, 1.636, 2]);
});

test('placeOnMaster applies offset, speed and lead trim', () => {
  const sped = placeOnMaster([{ text: 'x', start: 1, end: 2 }], { offsetSec: 10, speed: 1.25, leadTrimSec: 0 });
  assert.deepEqual(sped, [{ text: 'x', start: 10.8, end: 11.6 }]);
  const trimmed = placeOnMaster(
    [{ text: 'a', start: 0.8, end: 1.0 }, { text: 'early', start: 0.1, end: 0.4 }],
    { offsetSec: 0, speed: 1, leadTrimSec: 0.5 },
  );
  assert.deepEqual(trimmed, [{ text: 'a', start: 0.3, end: 0.5 }, { text: 'early', start: 0, end: 0 }]);
});

function fixtureRunner(calls: string[]): FliteRunner {
  return async (text) => {
    calls.push(text);
    if (text === SENTENCE_TEXT) return fixture('sentence.txt');
    const idx = TOKENS.indexOf(text);
    if (idx < 0) throw new Error(`unexpected ${text}`);
    return fixture(`token-${idx + 1}.txt`);
  };
}

test('alignWithFlite aligns with an injected runner', async () => {
  const calls: string[] = [];
  const result = await alignWithFlite(SENTENCE_TEXT, { runFlite: fixtureRunner(calls) });
  assert.equal(result?.source, 'flite');
  assert.equal(result?.words.length, TOKENS.length);
});

test('alignWithFlite runs each distinct token once with bounded concurrency', async () => {
  let inFlight = 0;
  let peak = 0;
  const calls: string[] = [];
  const base = fixtureRunner(calls);
  const runner: FliteRunner = async (text) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      return text.includes(' ') ? fixture('sentence.txt') : await base(text);
    } finally {
      inFlight -= 1;
    }
  };
  await alignWithFlite('flocks flocks flocks of of at at at grow grow', { runFlite: runner });
  assert.ok(peak <= 4, `peak ${peak}`);
  const tokenCalls: string[] = [];
  const counting: FliteRunner = async (text) => { tokenCalls.push(text); return fixture('sentence.txt'); };
  await alignWithFlite('up up up up', { runFlite: counting });
  assert.deepEqual(tokenCalls.filter((t) => t === 'up'), ['up']);
});

test('alignWithFlite returns null when flite is missing and skips flite for empty text', async () => {
  const missing: FliteRunner = async () => { throw Object.assign(new Error('flite ENOENT'), { code: 'ENOENT' }); };
  assert.equal(await alignWithFlite(SENTENCE_TEXT, { runFlite: missing }), null);
  const never: FliteRunner = async () => { throw new Error('must not run'); };
  assert.deepEqual(await alignWithFlite('   ', { runFlite: never }), { words: [], source: 'flite', costRatio: 0 });
});

test('an alignment too large for the bounded DP is estimated instead of allocating phones squared', () => {
  const count = MAX_ALIGN_PHONES + 1;
  const tokens = Array.from({ length: count }, (_, i) => `w${i}`);
  const sentence: Array<{ phone: string; end: number }> = [{ phone: 'pau', end: 0.2 }];
  for (let i = 0; i < count; i++) sentence.push({ phone: 'aa', end: 0.2 + (i + 1) * 0.05 });
  const started = Date.now();
  const result = alignWithPhones(tokens, tokens.map(() => ['aa']), sentence);
  assert.ok(Date.now() - started < 2000, 'no quadratic table was built');
  assert.equal(result.source, 'estimated');
  assert.equal(result.costRatio, null);
  assert.equal(result.words.length, count);
  assert.equal(result.words[0].start, 0.2);
  assert.equal(result.words[count - 1].end, Math.round((0.2 + count * 0.05) * 1000) / 1000);
});

test('a narration with too many words skips the per-token flite runs', async () => {
  const tokens = Array.from({ length: MAX_ALIGN_TOKENS + 1 }, (_, i) => `w${i}`);
  let calls = 0;
  const runFlite = async () => { calls += 1; return 'pau:0.2 aa:0.5 aa:9.0 pau:9.2'; };
  const result = await alignWithFlite(tokens.join(' '), { runFlite });
  assert.equal(calls, 1, 'only the sentence timeline is read');
  assert.equal(result?.source, 'estimated');
  assert.equal(result?.words.length, tokens.length);
  assert.equal(result?.words[0].start, 0.2);
  assert.equal(result?.words[tokens.length - 1].end, 9);
});
