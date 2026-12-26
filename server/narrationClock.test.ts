import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryboardScene } from '../src/types/pipeline';
import { captionTokens } from './captionAlign';
import { storedTakeWords, timelineForTake } from './narrationClock';
import { storyboardApprovalRevision } from './provenance/revisions';

const scene = (sceneNumber: number, voiceover: string, startSec: number, endSec: number): StoryboardScene => ({
  sceneNumber, startSec, endSec, voiceover, visualAction: '', kineticText: '', audioSfx: '',
  visualTemplate: 'metric-callout', hasFace: false, highlightWords: [], assetPrompt: '',
});
const SCENES = [
  scene(1, 'Above 26,000 feet the air is cold enough to freeze exhaust.', 0, 15),
  scene(2, 'The ocean covers most of the planet, and most of it is unmapped.', 15, 30),
];
const TOKENS = SCENES.flatMap((s) => captionTokens(s.voiceover));
const LEAD = 0.4;
const details = {
  words: TOKENS.map((text, i) => ({ text, start: LEAD + i * 1.2, end: LEAD + (i + 1) * 1.2 })),
  timingSource: 'provider', leadTrimSec: LEAD, durationSec: 30,
};

test('stored words are read back only when complete and well formed', () => {
  assert.deepEqual(storedTakeWords(details), { words: details.words, timingSource: 'provider', leadTrimSec: LEAD });
  const bad: Record<string, unknown>[] = [
    {},
    { durationSec: 30, voice: 'Kore' },
    { ...details, words: undefined },
    { ...details, words: [] },
    { ...details, words: [{ text: 'a', start: 'soon', end: 1 }] },
    { ...details, words: Array.from({ length: 2001 }, () => details.words[0]) },
    { ...details, timingSource: 'guess' },
    { ...details, leadTrimSec: -1 },
  ];
  for (const value of bad) {
    assert.equal(storedTakeWords(value), null);
    assert.equal(timelineForTake(SCENES, 'rapid-30s', value), null);
  }
});

test('the timeline drops the lead silence and leaves the approved storyboard as it was', () => {
  const before = storyboardApprovalRevision('rapid-30s', SCENES);
  const timeline = timelineForTake(SCENES, 'rapid-30s', details);
  assert.ok(timeline && !('problem' in timeline));
  assert.equal(timeline.words[0].start, 0);
  assert.ok(Math.abs(timeline.words[1].start - 1.2) < 0.001);
  assert.equal(timeline.source, 'provider');
  assert.equal(timeline.scenes[1].startSec, timeline.words[captionTokens(SCENES[0].voiceover).length].start);
  assert.equal(storyboardApprovalRevision('rapid-30s', SCENES), before);
});

test('a take this format cannot use reports the problem', () => {
  const result = timelineForTake(SCENES, 'crosspost-65s', details);
  assert.ok(result && 'problem' in result);
  assert.match(result.problem, /needs at least 62/);
});
