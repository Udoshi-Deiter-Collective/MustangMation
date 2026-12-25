import assert from 'node:assert/strict';
import test from 'node:test';
import { alignToPauses, parsePauses, spokenLengths } from './pauseAlign';

const tokens = 'Ice is cold. In 2016, 76 experts agreed. Look up.'.split(' ');
//               Ice  is   cold. In   2016, 76   experts agreed. Look up.
const lengths = [0.3, 0.2, 0.5, 0.2, 1.2, 0.9, 0.6, 0.5, 0.3, 0.3];
const voiced = { start: 0.1, end: 6.6 };
const pauses = [{ start: 1.1, end: 1.6 }, { start: 3, end: 3.3 }, { start: 5.3, end: 6 }];
const startOf = (words: { text: string; start: number }[], text: string): number => words.find((w) => w.text === text)!.start;

test('each phrase starts where the voice resumes after its pause', () => {
  const words = alignToPauses(tokens, lengths, pauses, voiced)!;
  assert.deepEqual(words.map((w) => w.text), tokens);
  assert.deepEqual([startOf(words, 'Ice'), startOf(words, 'In'), startOf(words, '76'), startOf(words, 'Look')], [0.1, 1.6, 3.3, 6]);
  assert.equal(words.find((w) => w.text === 'cold.')!.end, 1.1);
  assert.equal(words.at(-1)!.end, 6.6);
  words.forEach((w, i) => assert.ok(w.end > w.start && (i === 0 || w.start >= words[i - 1].end - 1e-9), w.text));
});

test('a breath in the middle of a phrase and a comma read without a pause are both tolerated', () => {
  const breath = alignToPauses(tokens, lengths, [...pauses.slice(0, 2), { start: 4.2, end: 4.35 }, pauses[2]], { ...voiced })!;
  assert.equal(startOf(breath, 'Look'), 6);
  const run = alignToPauses(tokens, lengths, [pauses[0], pauses[2]], voiced)!;
  assert.deepEqual([startOf(run, 'In'), startOf(run, 'Look')], [1.6, 6]);
});

test('nothing is returned when the pauses do not fit the punctuation', () => {
  assert.equal(alignToPauses(tokens, lengths, [], voiced), null, 'no pause was heard');
  assert.equal(alignToPauses(tokens, lengths, [pauses[0]], voiced), null, 'a sentence end was not heard');
  assert.equal(alignToPauses(tokens, lengths, [{ start: 0.3, end: 0.5 }, { start: 0.7, end: 0.9 }], voiced), null, 'a phrase would be rushed');
  assert.equal(alignToPauses(['Ice', 'melts'], [1, 1], pauses, voiced), null, 'no punctuation');
  assert.equal(alignToPauses([], [], pauses, voiced), null);
});

test('pauses are read from FFmpeg, and an unfinished one is dropped', () => {
  const log = '[silencedetect] silence_start: -0.01\n silence_end: 0.4 | silence_duration: 0.41\n silence_start: 2.5\n silence_end: 3 |\n silence_start: 9';
  assert.deepEqual(parsePauses(log), [{ start: 0, end: 0.4 }, { start: 2.5, end: 3 }]);
});

test('a word counts for as long as flite speaks it, without the silence around it, and is spoken once', async () => {
  const asked: string[] = [];
  const runFlite = async (text: string) => { asked.push(text); return 'pau:0.2 ay:0.5 s:0.7 pau:1.0'; };
  const [a, b] = await spokenLengths(['ice', 'ice'], { runFlite });
  assert.ok(Math.abs(a - 0.5) < 1e-9 && a === b);
  assert.deepEqual(asked, ['ice']);
});
