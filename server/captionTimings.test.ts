import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryboardScene, CaptionTimings } from '../src/types/pipeline';
import type { NarrationTimeline } from '../src/utils/narrationTimeline';
import type { AlignmentResult } from './captionAlign';
import {
  baselineCacheKey, captionBasis, carriedCaptionTimings, computeCaptionBaseline, effectiveCaptionWords, renderCaptionBasis, takeReproducible,
  timelineBaseline, timelineCaptionBasis,
} from './captionTimings';
import { sceneSpeed } from './headlessAudio';

function scene(n: number, over: Partial<StoryboardScene> = {}): StoryboardScene {
  return {
    sceneNumber: n, startSec: (n - 1) * 5, endSec: n * 5, voiceover: `Find rainbows ${n}`, visualAction: 'a', kineticText: 'k',
    audioSfx: 's', visualTemplate: 'metric-callout', hasFace: false, highlightWords: [], assetPrompt: 'p', ...over,
  };
}
const scenes = [scene(1), scene(2)];
const flite = async (text: string): Promise<AlignmentResult> => {
  const tokens = text.split(/\s+/);
  return { source: 'flite', costRatio: 0, words: tokens.map((t, i) => ({ text: t, start: i * 0.5, end: i * 0.5 + 0.5 })) };
};
const noFlite = async (): Promise<null> => null;
const basisOf = (over: Partial<Parameters<typeof captionBasis>[0]> = {}) =>
  captionBasis({ scenes, voiceover: null, ttsProvider: null, captionsRoute: 'studio', ...over });

test('sceneSpeed is 1 when speech fits and overshoots by 2% otherwise', () => {
  assert.equal(sceneSpeed(4, 5), 1);
  assert.equal(sceneSpeed(5, 5), 1);
  assert.ok(Math.abs(sceneSpeed(6, 5) - 1.224) < 1e-9);
});

test('captionBasis tracks narration, timing, take and route but not kineticText or visuals', () => {
  const base = basisOf();
  assert.match(base, /^[a-f0-9]{64}$/);
  assert.notEqual(basisOf({ scenes: [scene(1, { voiceover: 'other' }), scene(2)] }), base);
  assert.notEqual(basisOf({ scenes: [scene(1, { endSec: 6 }), scene(2)] }), base);
  assert.notEqual(basisOf({ scenes: [scene(1, { startSec: 0.5 }), scene(2)] }), base);
  assert.notEqual(basisOf({ voiceover: { id: 3, fingerprint: 'f' } }), base);
  assert.notEqual(basisOf({ captionsRoute: 'deepgram' }), base);
  assert.equal(basisOf({ scenes: [scene(1, { kineticText: 'zzz', visualAction: 'v' }), scene(2)] }), base);
});

const baselineInput = (over: Partial<Parameters<typeof computeCaptionBaseline>[0]> = {}) => ({
  scenes, placement: null, voiceoverPath: null, voiceoverIsStudio: true, captionsRoute: 'studio', stored: undefined,
  basis: basisOf(), align: flite, ...over,
});

test('per-scene studio narration is flite-aligned at scene start divided by speed', async () => {
  const result = await computeCaptionBaseline(baselineInput({
    placement: { kind: 'per-scene', scenes: [{ sceneNumber: 1, startSec: 0, speechSec: 1.5, speed: 1 }, { sceneNumber: 2, startSec: 5, speechSec: 6, speed: 1.2 }] },
  }));
  assert.ok(result.available);
  assert.equal(result.source, 'flite');
  assert.equal(result.words[0].start, 0);
  assert.equal(result.words[3].start, 5);
  assert.equal(result.words[4].start, 5.417); // 0.5 / 1.2 after scene 2 start
});

test('saved studio voiceover shifts by lead trim and speed', async () => {
  const result = await computeCaptionBaseline(baselineInput({
    voiceoverPath: 'x.wav', placement: { kind: 'saved', leadTrimSec: 0.2, speed: 1, voicedStartSec: 0.1, voicedEndSec: 4 },
  }));
  assert.ok(result.available);
  assert.equal(result.source, 'flite');
  assert.equal(result.words[0].start, 0);
  assert.equal(result.words[1].start, 0.3);
});

test('saved paid voiceover with studio captions is estimated over the voiced span', async () => {
  const result = await computeCaptionBaseline(baselineInput({
    voiceoverPath: 'x.wav', voiceoverIsStudio: false, placement: { kind: 'saved', leadTrimSec: 0.2, speed: 1, voicedStartSec: 0.5, voicedEndSec: 8.5 },
  }));
  assert.ok(result.available);
  assert.equal(result.source, 'estimated');
  assert.equal(result.words[0].start, 0.5);
  assert.equal(result.words[result.words.length - 1].end, 8.5);
});

test('an aligner that returns null falls back to estimated timings', async () => {
  const result = await computeCaptionBaseline(baselineInput({
    align: noFlite, placement: { kind: 'per-scene', scenes: [{ sceneNumber: 1, startSec: 0, speechSec: 3, speed: 1 }, { sceneNumber: 2, startSec: 5, speechSec: 3, speed: 1 }] },
  }));
  assert.ok(result.available);
  assert.equal(result.source, 'estimated');
  assert.equal(result.words[0].start, 0);
  assert.equal(result.words[2].end, 3);
  assert.equal(result.words[3].start, 5);
});

test('provider routes reuse a current stored baseline and otherwise report provider_pending', async () => {
  const basis = basisOf({ captionsRoute: 'deepgram' });
  const words = [{ text: 'a', start: 0, end: 1 }];
  const stored: CaptionTimings = { basis, baselineSource: 'provider', provider: 'deepgram', baseline: words };
  const hit = await computeCaptionBaseline(baselineInput({ captionsRoute: 'deepgram', basis, stored }));
  assert.deepEqual(hit, { available: true, words, source: 'provider', provider: 'deepgram' });
  const stale = await computeCaptionBaseline(baselineInput({ captionsRoute: 'deepgram', basis, stored: { ...stored, basis: 'old' } }));
  assert.deepEqual(stale, { available: false, reason: 'provider_pending' });
  assert.deepEqual(await computeCaptionBaseline(baselineInput({ captionsRoute: 'deepgram', basis })), { available: false, reason: 'provider_pending' });
});

test('empty storyboards and silent scenes are unavailable', async () => {
  assert.deepEqual(await computeCaptionBaseline(baselineInput({ scenes: [] })), { available: false, reason: 'no_storyboard' });
  assert.deepEqual(await computeCaptionBaseline(baselineInput({ scenes: [scene(1, { voiceover: ' ' })] })), { available: false, reason: 'no_narration' });
});

test('effectiveCaptionWords uses edits only for the current basis and word count', () => {
  const baseline = { available: true as const, source: 'flite' as const, words: [{ text: 'a', start: 0, end: 1 }, { text: 'b', start: 1, end: 2 }] };
  const edited = [{ text: 'a', start: 0.1, end: 1 }, { text: 'b', start: 1, end: 2 }];
  const timings = (basis: string, words = edited): CaptionTimings => ({ basis: 'b', baselineSource: 'flite', edited: { basis, words, by: 'u', at: 't' } });
  assert.equal(effectiveCaptionWords(timings('b'), 'b', baseline), edited);
  assert.equal(effectiveCaptionWords(timings('old'), 'b', baseline), baseline.words);
  assert.equal(effectiveCaptionWords(timings('b', edited.slice(0, 1)), 'b', baseline), baseline.words);
  assert.equal(effectiveCaptionWords(undefined, 'b', baseline), baseline.words);
  assert.equal(effectiveCaptionWords(timings('b'), 'b', { available: false, reason: 'provider_pending' }), undefined);
});

test('timing edits apply only to a reproducible take (saved voiceover or the free studio voice)', () => {
  assert.equal(takeReproducible({ hasSavedVoiceover: true, voiceRoute: 'elevenlabs' }), true);
  assert.equal(takeReproducible({ hasSavedVoiceover: false, voiceRoute: 'studio' }), true);
  assert.equal(takeReproducible({ hasSavedVoiceover: false, voiceRoute: 'elevenlabs' }), false);

  const baseline = { available: true as const, source: 'provider' as const, words: [{ text: 'a', start: 0, end: 1 }] };
  const edited = [{ text: 'a', start: 0.2, end: 1 }];
  const timings: CaptionTimings = { basis: 'b', baselineSource: 'provider', edited: { basis: 'b', words: edited, by: 'u', at: 't' } };
  // Take N+1 of a generated paid voiceover shares the basis of take N, but its words are new: edits are dropped.
  assert.equal(effectiveCaptionWords(timings, 'b', baseline, { reproducible: false }), baseline.words);
  assert.equal(effectiveCaptionWords(timings, 'b', baseline, { reproducible: true }), edited);

  const rendered: CaptionTimings = { basis: 'b', baselineSource: 'provider', provider: 'deepgram', baseline: baseline.words };
  assert.deepEqual(carriedCaptionTimings(rendered, timings, false), rendered);
  assert.deepEqual(carriedCaptionTimings(rendered, timings, true), { ...rendered, edited: timings.edited });
});

test('the timing cache key changes when a render stores a new provider transcript', () => {
  const stored = (words: Array<{ text: string; start: number; end: number }>): CaptionTimings =>
    ({ basis: 'b', baselineSource: 'provider', provider: 'deepgram', baseline: words });
  const first = baselineCacheKey('ws|13|b', stored([{ text: 'a', start: 0, end: 1 }]));
  assert.equal(first, baselineCacheKey('ws|13|b', stored([{ text: 'a', start: 0, end: 1 }])));
  assert.notEqual(first, baselineCacheKey('ws|13|b', stored([{ text: 'a', start: 0.1, end: 1 }])));
  assert.notEqual(first, baselineCacheKey('ws|13|b', undefined));
});

test('the basis of a render without stored take words keeps its earlier value', () => {
  const plain = [1, 2].map((n) => ({ ...scene(n), voiceover: `Find rainbows ${n}` }));
  // Captured from the code as it was before the narration clock.
  assert.equal(
    renderCaptionBasis({ scenes: plain, voiceover: { id: 3, fingerprint: 'f'.repeat(64), provider: 'gemini' }, routing: { voiceover: 'gemini', captions: 'studio' } }),
    'bf869d63e41dea6dc61693f081bfc57e3faa00de266fff4748bde7a6e45c0758',
  );
  assert.equal(
    renderCaptionBasis({ scenes: plain, voiceover: null, routing: { voiceover: 'studio', captions: 'deepgram' } }),
    '767c0301407d4a67e8786731a6191df392f479c2c965fe1e1429f57b3323eb0b',
  );
});

test('the timeline basis follows the take and the narration, never the planned scene times', () => {
  const voiceover = { id: 3, fingerprint: 'f'.repeat(64) };
  const basis = timelineCaptionBasis({ scenes, voiceover });
  assert.match(basis, /^[a-f0-9]{64}$/);
  assert.equal(timelineCaptionBasis({ scenes: scenes.map((s) => ({ ...s, startSec: s.startSec * 2, endSec: s.endSec * 2, kineticText: 'x' })), voiceover }), basis);
  assert.notEqual(timelineCaptionBasis({ scenes: [scene(1, { voiceover: 'other' }), scene(2)], voiceover }), basis);
  assert.notEqual(timelineCaptionBasis({ scenes, voiceover: { ...voiceover, id: 4 } }), basis);
  assert.notEqual(timelineCaptionBasis({ scenes, voiceover: { ...voiceover, fingerprint: null } }), basis);
});

test('timing edits survive a re-render of the same take and are dropped for a new take or an older basis', () => {
  const words = [{ text: 'a', start: 0, end: 1 }];
  const edited = [{ text: 'a', start: 0.2, end: 1 }];
  const baseline = timelineBaseline({ words, source: 'flite' } as NarrationTimeline);
  const basis = timelineCaptionBasis({ scenes, voiceover: { id: 3, fingerprint: 'f' } });
  const savedUnder = (value: string): CaptionTimings => ({ basis: value, baselineSource: 'flite', edited: { basis: value, words: edited, by: 'u', at: 't' } });
  assert.equal(effectiveCaptionWords(savedUnder(basis), basis, baseline), edited);
  assert.equal(effectiveCaptionWords(savedUnder(basis), timelineCaptionBasis({ scenes, voiceover: { id: 4, fingerprint: 'f' } }), baseline), words);
  const older = renderCaptionBasis({ scenes, voiceover: { id: 3, fingerprint: 'f', provider: 'studio' }, routing: { voiceover: 'studio', captions: 'studio' } });
  assert.equal(effectiveCaptionWords(savedUnder(older), basis, baseline), words);
});

test('a timeline names where its caption words came from', () => {
  const words = [{ text: 'a', start: 0, end: 1 }];
  const of = (source: NarrationTimeline['source']) => timelineBaseline({ words, source } as NarrationTimeline);
  assert.deepEqual(of('provider'), { available: true, words, source: 'provider' });
  assert.equal(of('transcript').source, 'provider');
  assert.equal(of('flite').source, 'flite');
  assert.equal(of('estimated').source, 'estimated');
});
