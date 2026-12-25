import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaptionWord } from '../types/media';
import {
  PAGE_MAX_WORDS, PAGE_MIN_WORDS, PAGER_WEIGHTS,
  displayWords, isClauseEnd, isSentenceEnd, paginate, type CaptionPage,
} from './captionPager';
import { PAGER_FIXTURES, TOPIC_016_LINE, estimatedWords } from './captionPagerFixtures';

const timed = (text: string) => estimatedWords(text, text.split(/\s+/).length * 0.38);
const texts = (words: readonly CaptionWord[]) => words.map((word) => word.text);
const pageStrings = (pages: readonly CaptionPage[]) => pages.map((page) => texts(page.words).join(' '));

/** Seeded so a failure can be reproduced. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomScripts(count: number): string[] {
  const vocabulary = PAGER_FIXTURES.flatMap((fixture) => fixture.text.split(/\s+/));
  const random = seededRandom(20261225);
  const pick = () => vocabulary[Math.floor(random() * vocabulary.length)];
  return Array.from({ length: count }, (_, index) => {
    // Every other script is made of very short sentences, where the sentence rules bite.
    const stopChance = index % 2 ? 0.45 : 0.08;
    return Array.from({ length: 1 + Math.floor(random() * 90) }, () => (
      random() < stopChance ? `${pick().replace(/[.!?…]+$/, '')}.` : pick()
    )).join(' ');
  });
}

function assertPageRules(text: string) {
  const words = displayWords(timed(text));
  const pages = paginate(timed(text));
  assert.deepEqual(pages.flatMap((page) => texts(page.words)), texts(words), text);

  const startsSentence = words.map((_, i) => i === 0 || isSentenceEnd(words[i - 1].text));
  const endsSentence = words.map((word, i) => i === words.length - 1 || isSentenceEnd(word.text));
  let index = 0;
  pages.forEach((page, p) => {
    const first = index;
    const last = index + page.words.length - 1;
    index = last + 1;
    const isLast = p === pages.length - 1;
    assert.ok(page.words.length >= 1 && page.words.length <= PAGE_MAX_WORDS, text);
    if (!isLast) {
      assert.ok(page.words.length >= PAGE_MIN_WORDS || page.relaxed, `short page ${p} of: ${text}`);
      assert.ok(!(startsSentence[last] && !endsSentence[last]), `page ${p} ends on a first word: ${text}`);
    }
    assert.ok(!(endsSentence[first] && !startsSentence[first]), `page ${p} starts on a last word: ${text}`);
  });
}

test('displayWords splits a glued em dash and shares the time by letter count', () => {
  const [a, b] = displayWords([{ text: 'sprays—they’re', start: 1, end: 2.1 }]);
  assert.deepEqual([a.text, b.text], ['sprays—', 'they’re']);
  assert.equal(a.start, 1);
  assert.equal(a.end, b.start);
  assert.equal(b.end, 2.1);
  assert.ok(Math.abs(a.end - (1 + 1.1 / 2)) < 1e-9);
});

test('displayWords never splits numbers, hyphens, abbreviations or number ranges', () => {
  const tokens = ['26,000', '2.5%', '$1,200', '9-to-5', 'U.S.', '8–10', '$5—$10', '—', 'wait—'];
  const words = tokens.map((text, i) => ({ text, start: i, end: i + 1 }));
  assert.deepEqual(texts(displayWords(words)), tokens);
});

test('displayWords keeps times monotonic inside the source span and leaves the input alone', () => {
  const input = Object.freeze([Object.freeze({ text: 'one—two—three', start: 3, end: 4 })]);
  const out = displayWords(input);
  assert.deepEqual(texts(out), ['one—', 'two—', 'three']);
  out.forEach((word, i) => {
    assert.ok(word.start >= 3 && word.end <= 4 && word.end >= word.start);
    if (i) assert.equal(word.start, out[i - 1].end);
  });
});

test('sentence and clause boundaries', () => {
  for (const text of ['ice.', 'now!', 'why?', 'more…', 'more...', 'seafloor."', 'done.)', 'right?”', '2016.']) {
    assert.ok(isSentenceEnd(text), text);
  }
  for (const text of ['U.S.', 'Dr.', 'vs.', 'e.g.', 'J.', '(U.S.', '5.25', '2.5%', 'feet,', 'word']) {
    assert.ok(!isSentenceEnd(text), text);
  }
  for (const text of ['feet,', 'this:', 'so;', 'sprays—', 'then–', 'survey,”']) assert.ok(isClauseEnd(text), text);
  for (const text of ['ice.', 'word', '9-to-5']) assert.ok(!isClauseEnd(text), text);
});

test('the Topic 016 line makes nine pages of 5 to 7 words', () => {
  const pages = paginate(estimatedWords(TOPIC_016_LINE, 19.5));
  assert.deepEqual(pages.map((page) => page.words.length), [6, 7, 6, 5, 7, 6, 5, 6, 5]);
  assert.equal(pages[0].words.at(-1)?.text, 'sprays—');
  assert.ok(pages.every((page) => !page.relaxed));
});

test('short sentences stay with their neighbours', () => {
  assert.deepEqual(pageStrings(paginate(timed('That is it.'))), ['That is it.']);
  assert.deepEqual(pageStrings(paginate(timed('Stop. Look at your shadow.'))), ['Stop. Look at your shadow.']);
  const [first] = paginate(timed('Stop. Look at your shadow on the wall behind you right now.'));
  assert.deepEqual(texts(first.words).slice(0, 2), ['Stop.', 'Look']);
});

test('no page breaks at an abbreviation or a decimal', () => {
  const pages = pageStrings(paginate(timed('The U.S. snowfall hit 5.25 inches')));
  assert.equal(pages.join(' '), 'The U.S. snowfall hit 5.25 inches');
  assert.ok(pages.every((page) => !/(U\.S\.|5\.25)$/.test(page)), pages.join(' | '));
});

test('a long pause decides between otherwise equal breaks', () => {
  const first = 'one two three four five';
  const words = timed(`${first} six seven eight nine ten eleven`);
  const paused = words.map((word, i) => (i < 6 ? word : { ...word, start: word.start + 1.2, end: word.end + 1.2 }));
  assert.equal(paginate(paused)[0].words.length, 6);
  const sentences = timed('The first part ends right here. Then the second part starts over.');
  const gapped = sentences.map((word, i) => (i < 6 ? word : { ...word, start: word.start + 1.2, end: word.end + 1.2 }));
  assert.deepEqual(pageStrings(paginate(gapped)), ['The first part ends right here.', 'Then the second part starts over.']);
});

test('empty input gives no pages', () => {
  assert.deepEqual(paginate([]), []);
});

test('page rules hold on every fixture and on 200 seeded random scripts', () => {
  assert.ok(PAGER_FIXTURES.length >= 6);
  for (const { text } of PAGER_FIXTURES) assertPageRules(text);
  for (const text of randomScripts(200)) assertPageRules(text);
});

test('weights are frozen and a 2,000-word script pages quickly', () => {
  assert.ok(Object.isFrozen(PAGER_WEIGHTS));
  const words = timed(Array.from({ length: 2000 }, (_, i) => (i % 11 === 10 ? 'stop.' : 'word')).join(' '));
  const started = performance.now();
  paginate(words);
  assert.ok(performance.now() - started < 200);
});
