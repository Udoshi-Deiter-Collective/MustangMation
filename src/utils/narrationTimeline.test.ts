import assert from 'node:assert/strict';
import test from 'node:test';
import { captionTokens } from '../../server/captionAlign';
import type { CaptionWord } from '../types/media';
import type { StoryboardScene, VideoFormat } from '../types/pipeline';
import {
  FORMAT_WINDOWS, FPS, MAX_NARRATION_SPEED, NARRATION_TAIL_SEC, narrationTimeline, scriptTokens, timedScenes,
  type NarrationTimeline,
} from './narrationTimeline';

const scene = (sceneNumber: number, voiceover: string, startSec: number, endSec: number): StoryboardScene => Object.freeze({
  sceneNumber, startSec, endSec, voiceover, visualAction: '', kineticText: '', audioSfx: '',
  visualTemplate: 'metric-callout', hasFace: false, highlightWords: [], assetPrompt: '',
});

/** Evenly spaced words for the scenes' script, the last one ending exactly at `lastEnd`. */
function wordsFor(scenes: readonly StoryboardScene[], lastEnd: number): readonly CaptionWord[] {
  const tokens = scenes.flatMap((s) => scriptTokens(s.voiceover));
  const step = lastEnd / tokens.length;
  return Object.freeze(tokens.map((text, i) => Object.freeze({ text, start: i * step, end: i === tokens.length - 1 ? lastEnd : (i + 1) * step })));
}

const sentence = (n: number): string => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const SCENES = Object.freeze([scene(1, sentence(10), 0, 10), scene(2, sentence(10), 10, 20), scene(3, sentence(10), 20, 30)]);

const ok = (result: ReturnType<typeof narrationTimeline>): NarrationTimeline => {
  assert.ok(!('problem' in result), 'problem' in result ? result.problem : '');
  return result;
};
const problem = (result: ReturnType<typeof narrationTimeline>): string => {
  assert.ok('problem' in result, 'expected a problem');
  return result.problem;
};

test('scriptTokens splits exactly as captionTokens does', () => {
  const samples = [
    '', '   ', 'One two three.', '  Padded   with    spaces  ', 'Line\nbreaks\tand tabs', 'Above 26,000 feet, air is cold.',
    'sprays—they\'re pure ice', '76 of 77 scientists (98.7%) agreed!', 'Non\u00a0breaking space', 'Emoji 🌍 counts as a word',
  ];
  for (const sample of samples) assert.deepEqual(scriptTokens(sample), captionTokens(sample), JSON.stringify(sample));
});

test('windows are rapid 27-32 s and cross-post 62-68 s', () => {
  assert.deepEqual(FORMAT_WINDOWS, { 'rapid-30s': { minSec: 27, maxSec: 32 }, 'crosspost-65s': { minSec: 62, maxSec: 68 } });
  assert.equal(MAX_NARRATION_SPEED, 1.15);
  assert.equal(NARRATION_TAIL_SEC, 0.3);
  assert.equal(FPS, 30);
});

test('scenes start at their first word, end where the next starts, and the last ends with the master', () => {
  const words = wordsFor(SCENES, 29);
  const timeline = ok(narrationTimeline(SCENES, words, 'rapid-30s', 'provider'));
  assert.equal(timeline.speed, 1);
  assert.equal(timeline.source, 'provider');
  assert.equal(timeline.durationSec, 879 / 30); // 29.3 s rounded up to a frame
  assert.deepEqual(timeline.scenes.map((s) => s.sceneNumber), [1, 2, 3]);
  assert.equal(timeline.scenes[0].startSec, 0);
  assert.equal(timeline.scenes[1].startSec, Math.round(words[10].start * 1000) / 1000);
  assert.equal(timeline.scenes[0].endSec, timeline.scenes[1].startSec);
  assert.equal(timeline.scenes[1].endSec, timeline.scenes[2].startSec);
  assert.equal(timeline.scenes[2].endSec, timeline.durationSec);
  assert.deepEqual(timeline.words.map((w) => w.text), words.map((w) => w.text));
});

test('a voiceover that does not match the script is reported', () => {
  const words = wordsFor(SCENES, 29);
  for (const bad of [words.slice(1), [...words, { text: 'extra', start: 29, end: 29.1 }], [], [{ ...words[0], end: Number.NaN }, ...words.slice(1)]]) {
    assert.equal(problem(narrationTimeline(SCENES, bad, 'rapid-30s', 'flite')), 'The voiceover does not match the script. Generate the voiceover again.');
  }
});

test('a take up to 15% long is tempo fitted; further over, the message says how many words to cut', () => {
  const words = wordsFor(SCENES, 35);
  const timeline = ok(narrationTimeline(SCENES, words, 'rapid-30s', 'transcript'));
  assert.equal(timeline.durationSec, 32);
  assert.ok(Math.abs(timeline.speed - 35.3 / 32) < 1e-9);
  assert.ok(Math.abs(timeline.words[29].end - 35 / timeline.speed) < 0.001);
  assert.ok(Math.abs(timeline.words[10].start - words[10].start / timeline.speed) < 0.001);

  const long = problem(narrationTimeline(SCENES, wordsFor(SCENES, 39.7), 'rapid-30s', 'flite'));
  assert.equal(long, 'The voiceover runs 40.0 seconds; this format allows up to 32. Cut about 7 words from the script.');
});

test('a short take says how many words to add', () => {
  const short = problem(narrationTimeline(SCENES, wordsFor(SCENES, 19.7), 'rapid-30s', 'flite'));
  assert.equal(short, 'The voiceover runs 20.0 seconds; this format needs at least 27. Add about 11 words to the script.');
  assert.match(problem(narrationTimeline(SCENES, wordsFor(SCENES, 23.1), 'rapid-30s', 'flite')), /Add about 5 words/);
});

test('a take up to 15% short is slowed to the shortest length the format allows', () => {
  // The free studio voice reads about 190 words a minute, so a 77-word script (the format asks for 72-85) runs 24.1 s.
  const words = wordsFor(SCENES, 23.8);
  const timeline = ok(narrationTimeline(SCENES, words, 'rapid-30s', 'flite'));
  assert.equal(timeline.durationSec, 27);
  assert.ok(Math.abs(timeline.speed - 24.1 / 27) < 1e-9);
  assert.ok(Math.abs(timeline.words[29].end - 23.8 / timeline.speed) < 0.001);
  assert.ok(Math.abs(timeline.words[10].start - words[10].start / timeline.speed) < 0.001);
});

test('every accepted length is whole frames, inside the window and never 60.0 s', () => {
  for (const format of ['rapid-30s', 'crosspost-65s'] as VideoFormat[]) {
    const { minSec, maxSec } = FORMAT_WINDOWS[format];
    for (let i = 2500; i <= 8000; i += 1) {
      const raw = i / 100;
      const result = narrationTimeline(SCENES, wordsFor(SCENES, raw - NARRATION_TAIL_SEC), format, 'estimated');
      if ('problem' in result) {
        assert.ok(raw < minSec / MAX_NARRATION_SPEED + 1e-6 || raw > maxSec * MAX_NARRATION_SPEED - 1e-6, `${format} ${raw} refused: ${result.problem}`);
        continue;
      }
      assert.ok(result.durationSec >= minSec && result.durationSec <= maxSec, `${format} ${raw} -> ${result.durationSec}`);
      assert.ok(Math.abs(result.durationSec * FPS - Math.round(result.durationSec * FPS)) < 1e-9);
      assert.ok(result.durationSec + 1e-9 >= raw / result.speed, 'never shorter than the narration and its tail');
      assert.notEqual(result.durationSec, 60);
      assert.ok(result.speed >= 1 / MAX_NARRATION_SPEED - 1e-9 && result.speed <= MAX_NARRATION_SPEED + 1e-9);
      if (raw >= minSec && raw <= maxSec) assert.equal(result.speed, 1);
    }
  }
});

test('a silent scene shares its neighbour\'s window in proportion to planned durations', () => {
  const scenes = Object.freeze([scene(1, sentence(10), 0, 6), scene(2, '', 6, 9), scene(3, sentence(20), 9, 30)]);
  const words = wordsFor(scenes, 30);
  const [a, b, c] = ok(narrationTimeline(scenes, words, 'rapid-30s', 'flite')).scenes;
  const thirdStart = words[10].start; // 10 s
  assert.equal(a.startSec, 0);
  assert.ok(Math.abs(a.endSec - (thirdStart * 6) / 9) < 0.001);
  assert.equal(b.startSec, a.endSec);
  assert.equal(b.endSec, c.startSec);
  assert.ok(Math.abs(c.startSec - thirdStart) < 0.001);
});

test('leading and trailing silent scenes keep order and a positive window', () => {
  const scenes = Object.freeze([scene(1, '', 0, 2), scene(2, sentence(30), 2, 28), scene(3, '', 28, 30)]);
  const timeline = ok(narrationTimeline(scenes, wordsFor(scenes, 29), 'rapid-30s', 'flite'));
  assert.deepEqual(timeline.scenes.map((s) => s.sceneNumber), [1, 2, 3]);
  assert.equal(timeline.scenes[0].startSec, 0);
  assert.ok(Math.abs(timeline.scenes[0].endSec - (timeline.durationSec * 2) / 30) < 0.001);
  assert.equal(timeline.scenes[2].endSec, timeline.durationSec);
  for (const s of timeline.scenes) assert.ok(s.endSec > s.startSec);
});

test('words with no measurable time still leave every scene a positive window', () => {
  const scenes = [scene(1, 'a', 0, 0), scene(2, 'b', 0, 0), scene(3, 'c', 0, 0)];
  const words = [{ text: 'a', start: 0, end: 28 }, { text: 'b', start: 28, end: 28 }, { text: 'c', start: 28, end: 28 }];
  for (const s of ok(narrationTimeline(scenes, words, 'rapid-30s', 'estimated')).scenes) assert.ok(s.endSec > s.startSec);
});

test('timedScenes copies the scenes with timeline times and leaves the inputs alone', () => {
  const timeline = ok(narrationTimeline(SCENES, wordsFor(SCENES, 29), 'rapid-30s', 'flite'));
  const timed = timedScenes(SCENES, timeline);
  assert.deepEqual(timed.map((s) => [s.startSec, s.endSec]), timeline.scenes.map((s) => [s.startSec, s.endSec]));
  assert.equal(timed[1].voiceover, SCENES[1].voiceover);
  assert.deepEqual(SCENES.map((s) => [s.startSec, s.endSec]), [[0, 10], [10, 20], [20, 30]]);
});
