import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioDirection, ProductionRun, StoryboardScene } from '../../src/types/pipeline';
import { storedTakeWords } from '../narrationClock';
import {
  captionRevision, changedNarrationScenes, jobFingerprint, masterBuild, masterInputRevision, narrationRevision, runRevisions, sceneNarrationHashes,
  sha256Canonical, shortRevision, storyboardApprovalRevision, storyboardRevision, visualRevision, voiceoverFingerprint,
  type MasterInputs, type VoiceoverSettings,
} from './revisions';

const HEX = /^[a-f0-9]{64}$/;

function scene(n: number, over: Partial<StoryboardScene> = {}): StoryboardScene {
  return {
    sceneNumber: n, startSec: (n - 1) * 5, endSec: n * 5, voiceover: `Narration ${n}`, visualAction: `Action ${n}`, kineticText: `Text ${n}`,
    audioSfx: 'whoosh', visualTemplate: 'metric-callout', hasFace: false, highlightWords: ['save'], assetPrompt: `Prompt ${n}`, ...over,
  };
}
const scenes = (): StoryboardScene[] => [scene(1), scene(2), scene(3)];
const withScene = (n: number, over: Partial<StoryboardScene>): StoryboardScene[] => scenes().map((s) => (s.sceneNumber === n ? { ...s, ...over } : s));
const audio: AudioDirection = {
  voicePersona: 'Warm', voiceName: 'Kore', musicBedDescription: 'lofi', musicBpm: 90, duckingDb: -12, targetLufs: -14,
  captionStyle: 'bold', captionYBand: '950-1250', includeBrandMark: true,
};
const vis = (over: Partial<Parameters<typeof visualRevision>[0]> = {}) =>
  visualRevision({ format: 'rapid-30s', title: 'T', audioDirection: audio, scenes: scenes(), ...over });
const vo: VoiceoverSettings = { provider: 'gemini', voice: 'Kore', style: 'calm', model: 'm1', elevenLabsVoiceId: null };

test('sha256Canonical ignores key order and is 64 hex', () => {
  assert.equal(sha256Canonical({ b: 1, a: 2 }), sha256Canonical({ a: 2, b: 1 }));
  assert.match(sha256Canonical({ a: 1 }), HEX);
  assert.notEqual(sha256Canonical({ a: 1 }), sha256Canonical({ a: 2 }));
});

test('sceneNarrationHashes normalises whitespace and sorts by scene number', () => {
  const a = sceneNarrationHashes([scene(2), scene(1, { voiceover: '  Save  now ' })]);
  const b = sceneNarrationHashes([scene(1, { voiceover: 'Save now' })]);
  assert.deepEqual(a.map((h) => h.sceneNumber), [1, 2]);
  assert.equal(a[0].hash, b[0].hash);
});

test('changedNarrationScenes reports edited, added and removed scenes', () => {
  const before = sceneNarrationHashes(scenes());
  assert.deepEqual(changedNarrationScenes(before, scenes()), []);
  const edited = scenes().map((s) => (s.sceneNumber === 2 ? { ...s, voiceover: 'new' } : s));
  assert.deepEqual(changedNarrationScenes(before, edited), [2]);
  const five = [...scenes(), scene(4), scene(5)];
  const before5 = sceneNarrationHashes(five);
  const changed = five.map((s) => (s.sceneNumber === 2 || s.sceneNumber === 5 ? { ...s, voiceover: 'x' } : s));
  assert.deepEqual(changedNarrationScenes(before5, changed), [2, 5]);
  assert.deepEqual(changedNarrationScenes(before, [...scenes(), scene(7)]), [7]);
  assert.deepEqual(changedNarrationScenes(before, scenes().filter((s) => s.sceneNumber !== 3)), [3]);
});

test('narrationRevision tracks only voiceover text', () => {
  const base = narrationRevision(scenes());
  assert.match(base, HEX);
  assert.notEqual(narrationRevision(withScene(1, { voiceover: 'changed' })), base);
  for (const over of [{ kineticText: 'k' }, { highlightWords: ['z'] }, { graphicLabels: { a: 'b' } as never }, { visualAction: 'v' }, { startSec: 9, endSec: 11 }, { revisionNote: 'n' }]) {
    assert.equal(narrationRevision(withScene(1, over)), base, JSON.stringify(over));
  }
});

test('captionRevision tracks kineticText, highlightWords, graphicLabels only', () => {
  const base = captionRevision(scenes());
  assert.notEqual(captionRevision(withScene(1, { kineticText: 'k' })), base);
  assert.notEqual(captionRevision(withScene(1, { highlightWords: ['z'] })), base);
  assert.notEqual(captionRevision(withScene(1, { graphicLabels: { a: 'b' } as never })), base);
  assert.equal(captionRevision(withScene(1, { voiceover: 'other' })), base);
  assert.equal(captionRevision(withScene(1, { startSec: 1, endSec: 2 })), base);
});

test('visualRevision changes with visual inputs but not voice or text', () => {
  const base = vis();
  const changes: Array<Partial<Parameters<typeof visualRevision>[0]>> = [
    { scenes: withScene(1, { startSec: 1 }) }, { scenes: withScene(1, { endSec: 99 }) }, { scenes: withScene(1, { visualTemplate: 'quote-card' as never }) },
    { scenes: withScene(1, { visualAction: 'v' }) }, { scenes: withScene(1, { hasFace: true }) }, { scenes: withScene(1, { assetPrompt: 'p' }) },
    { scenes: withScene(1, { audioSfx: 'boom' }) }, { format: 'crosspost-65s' }, { title: 'Other' },
    { audioDirection: { ...audio, includeBrandMark: false } }, { audioDirection: { ...audio, musicBpm: 100 } }, { audioDirection: { ...audio, duckingDb: -6 } },
  ];
  for (const c of changes) assert.notEqual(vis(c), base, JSON.stringify(c).slice(0, 80));
  for (const c of [{ scenes: withScene(1, { voiceover: 'x' }) }, { scenes: withScene(1, { kineticText: 'x' }) },
    { audioDirection: { ...audio, voiceName: 'Puck' as const } }, { audioDirection: { ...audio, voicePersona: 'Cold' } }]) {
    assert.equal(vis(c), base);
  }
  assert.match(vis({ audioDirection: undefined }), HEX);
});

test('storyboardApprovalRevision tracks structure only', () => {
  const base = storyboardApprovalRevision('rapid-30s', scenes());
  assert.equal(storyboardApprovalRevision('rapid-30s', withScene(1, { voiceover: 'x', kineticText: 'y' })), base);
  assert.notEqual(storyboardApprovalRevision('crosspost-65s', scenes()), base);
  assert.notEqual(storyboardApprovalRevision('rapid-30s', withScene(2, { endSec: 77 })), base);
  assert.notEqual(storyboardApprovalRevision('rapid-30s', withScene(2, { startSec: 77 })), base);
  assert.notEqual(storyboardApprovalRevision('rapid-30s', [...scenes(), scene(4)]), base);
});

test('storyboardRevision tracks every field except revisionNote, plus format', () => {
  const base = storyboardRevision('rapid-30s', scenes());
  assert.notEqual(storyboardRevision('rapid-30s', withScene(1, { voiceover: 'x' })), base);
  assert.notEqual(storyboardRevision('rapid-30s', withScene(1, { hasFace: true })), base);
  assert.notEqual(storyboardRevision('crosspost-65s', scenes()), base);
  assert.equal(storyboardRevision('rapid-30s', withScene(1, { revisionNote: 'n' })), base);
});

test('voiceoverFingerprint depends on narration, provider and provider-specific settings', () => {
  const base = voiceoverFingerprint(scenes(), vo);
  assert.match(base, HEX);
  assert.notEqual(voiceoverFingerprint(withScene(1, { voiceover: 'x' }), vo), base);
  assert.notEqual(voiceoverFingerprint(scenes(), { ...vo, model: 'm2' }), base);
  assert.notEqual(voiceoverFingerprint(scenes(), { ...vo, voice: 'Puck' }), base);
  assert.notEqual(voiceoverFingerprint(scenes(), { ...vo, style: 'angry' }), base);
  assert.notEqual(voiceoverFingerprint(scenes(), { ...vo, provider: 'studio' }), base);
  assert.equal(voiceoverFingerprint(withScene(1, { kineticText: 'x' }), vo), base);
  const el: VoiceoverSettings = { provider: 'elevenlabs', voice: 'a', style: 'b', model: 'e1', elevenLabsVoiceId: 'v1' };
  const elBase = voiceoverFingerprint(scenes(), el);
  assert.equal(voiceoverFingerprint(scenes(), { ...el, voice: 'z', style: 'q' }), elBase);
  assert.notEqual(voiceoverFingerprint(scenes(), { ...el, elevenLabsVoiceId: 'v2' }), elBase);
  const st: VoiceoverSettings = { provider: 'studio', voice: 'a', style: 'b', model: null, elevenLabsVoiceId: null };
  assert.equal(voiceoverFingerprint(scenes(), st), voiceoverFingerprint(scenes(), { ...st, voice: 'z', style: 'q', elevenLabsVoiceId: 'x' }));
});

test('masterInputRevision reacts to voiceover take and caption provider', () => {
  const inputs: MasterInputs = {
    storyboard: 'a'.repeat(64), captions: 'b'.repeat(64), visuals: 'c'.repeat(64), narration: 'd'.repeat(64),
    voiceover: { versionId: 1, fingerprint: 'f'.repeat(64) }, captionProvider: 'studio',
  };
  const base = masterInputRevision(inputs);
  assert.match(base, HEX);
  assert.notEqual(masterInputRevision({ ...inputs, voiceover: { versionId: 2, fingerprint: 'f'.repeat(64) } }), base);
  assert.notEqual(masterInputRevision({ ...inputs, captionProvider: 'deepgram' }), base);
  assert.notEqual(masterInputRevision({ ...inputs, voiceover: { local: { provider: 'studio' } } }), base);
  assert.equal(masterInputRevision({ ...inputs }), base);
});

test('jobFingerprint separates kind and topic and ignores key order', () => {
  const x = { a: 1, b: 2 };
  const f = jobFingerprint('render', '013', x);
  assert.match(f, HEX);
  assert.notEqual(f, jobFingerprint('tts', '013', x));
  assert.notEqual(f, jobFingerprint('render', '014', x));
  assert.equal(f, jobFingerprint('render', '013', { b: 2, a: 1 }));
});

test('runRevisions returns null without stage3 and full set with it', () => {
  const base = { topicId: 13, format: 'rapid-30s', updatedAt: 'x' } as ProductionRun;
  assert.equal(runRevisions(base, 'T'), null);
  const run = { ...base, stage3: { generatedAt: 'x', verificationStatus: 'draft', scenes: scenes(), criticFlags: [] } } as ProductionRun;
  const r = runRevisions(run, 'T');
  assert.ok(r);
  for (const k of ['storyboard', 'storyboardApproval', 'narration', 'captions', 'visuals'] as const) assert.match(r[k], HEX);
  assert.equal(r.sceneNarration.length, 3);
});

test('shortRevision returns the first 8 chars', () => {
  assert.equal(shortRevision('0123456789abcdef'), '01234567');
});

const GOLDEN_CAPTION_REVISION = '8ab7eea25c82777478d6abfb00fbc50bde721bab087ca61a75127fa4a118b227';

function runWith(captionTimings: unknown): ProductionRun {
  return {
    format: 'rapid-30s',
    stage3: { scenes: scenes() },
    stage4: captionTimings === undefined ? {} : { captionTimings },
  } as unknown as ProductionRun;
}

test('captionRevision keeps its pre-editor hash when no edited timings exist (Pitfall 1)', () => {
  assert.equal(captionRevision(scenes()), GOLDEN_CAPTION_REVISION);
  assert.equal(captionRevision(scenes(), null), GOLDEN_CAPTION_REVISION);
  assert.equal(runRevisions(runWith(undefined), 'T')?.captions, GOLDEN_CAPTION_REVISION);
  assert.equal(runRevisions(runWith({ basis: 'b', baselineSource: 'flite' }), 'T')?.captions, GOLDEN_CAPTION_REVISION);
});

test('edited caption timings change the caption revision; by/at do not', () => {
  const words = [{ text: 'a', start: 0, end: 0.4 }, { text: 'b', start: 0.4, end: 0.9 }];
  const edited = (w: typeof words, by = 'u1', at = '2026-01-01') => ({ basis: 'b', baselineSource: 'flite', edited: { basis: 'b', words: w, by, at } });
  const base = runRevisions(runWith(edited(words)), 'T')?.captions;
  assert.notEqual(base, GOLDEN_CAPTION_REVISION);
  assert.notEqual(runRevisions(runWith(edited([words[0], { ...words[1], start: 0.45 }])), 'T')?.captions, base);
  assert.equal(runRevisions(runWith(edited(words, 'u2', '2027-02-02')), 'T')?.captions, base);
});

const TAKE = { words: [{ text: 'Ice', start: 0, end: 0.4 }], timingSource: 'flite', leadTrimSec: 0.1 };

test('masterBuild decides a new master by its take and an existing one by what it recorded', () => {
  assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: null }), { clock: 'narration-1' });
  assert.deepEqual(masterBuild({ voiceoverDetails: { durationSec: 29 }, masterDetails: null }), {});
  assert.deepEqual(masterBuild({ voiceoverDetails: null, masterDetails: null }), {});
  // An existing master keeps its own clock whatever its take holds now.
  assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { passedAllHardChecks: true } }), {});
  assert.deepEqual(masterBuild({ voiceoverDetails: { durationSec: 29 }, masterDetails: { clock: 'narration-1' } }), { clock: 'narration-1' });
  assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { clock: 'something-else' } }), {});
});

test('masterBuild and storedTakeWords agree on which takes have usable words', () => {
  const word = TAKE.words[0];
  const cases: Record<string, unknown>[] = [
    TAKE, { ...TAKE, timingSource: 'provider' }, { ...TAKE, timingSource: 'transcript' }, { ...TAKE, timingSource: 'estimated' },
    { ...TAKE, words: Array.from({ length: 2000 }, () => word) }, { ...TAKE, words: Array.from({ length: 2001 }, () => word) },
    {}, { ...TAKE, words: undefined }, { ...TAKE, words: [] }, { ...TAKE, words: 'Ice' }, { ...TAKE, words: [null] }, { ...TAKE, words: [{ ...word, extra: 1 }] },
    { ...TAKE, words: [{ ...word, text: 1 }] }, { ...TAKE, words: [{ ...word, start: -1 }] }, { ...TAKE, words: [{ ...word, end: '1' }] },
    { ...TAKE, words: [{ ...word, end: Number.NaN }] }, { ...TAKE, words: [{ ...word, end: Number.POSITIVE_INFINITY }] },
    { ...TAKE, timingSource: 'guess' }, { ...TAKE, timingSource: undefined }, { ...TAKE, leadTrimSec: -1 }, { ...TAKE, leadTrimSec: undefined },
  ];
  for (const details of cases) {
    const { clock } = masterBuild({ voiceoverDetails: details, masterDetails: null });
    assert.equal(clock === 'narration-1', storedTakeWords(details) !== null, JSON.stringify(details).slice(0, 120));
  }
});

test('the engine is not hashed for canvas masters, so their revisions keep their value', () => {
  const h = (c: string) => c.repeat(64);
  const inputs: MasterInputs = {
    storyboard: h('a'), captions: h('b'), visuals: h('c'), narration: h('d'), voiceover: { versionId: 1, fingerprint: h('f') }, captionProvider: 'studio',
  };
  // Captured from the code as it was before the engine existed.
  const plain = 'adbb0b1bfd91b15eba97cb80bf3a463ef99147f7e667ba8cf5f6936f4be97deb';
  const onClock = '4dfbeddea4902602efc020c75f96c1c6e078faf3d3cafc5b6b90038a6899554e';
  const canvas = (voiceoverDetails: Record<string, unknown> | null) => masterBuild({ voiceoverDetails, masterDetails: null, engine: 'canvas' });
  assert.equal(masterInputRevision({ ...inputs, ...canvas(null) }), plain);
  assert.equal(masterInputRevision({ ...inputs, ...canvas(TAKE) }), onClock);
  assert.equal(masterInputRevision({ ...inputs, video: 9, ...canvas(TAKE) }), 'a56e442e56ca16f5fdde02e2de4eaa5b849d8d604abffa6201e87c7f667f35d1');
  assert.notEqual(masterInputRevision({ ...inputs, ...masterBuild({ voiceoverDetails: TAKE, masterDetails: null, engine: 'compositor' }) }), onClock);
});

test('masterBuild takes a new master\'s engine from the render and an existing one\'s from its details', () => {
  const both = { clock: 'narration-1', engine: 'compositor' } as const;
  const old = { clock: 'narration-1', engine: 'remotion' } as const;
  assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: null, engine: 'compositor' }), both);
  assert.deepEqual(masterBuild({ voiceoverDetails: null, masterDetails: null, engine: 'compositor' }), { engine: 'compositor' });
  for (const engine of [undefined, 'canvas', 'compositor'] as const) {
    assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { ...both }, engine }), both);
    assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { ...old }, engine }), old);
    assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { clock: 'narration-1' }, engine }), { clock: 'narration-1' });
    assert.deepEqual(masterBuild({ voiceoverDetails: TAKE, masterDetails: { engine: 'other' }, engine }), {});
  }
});
