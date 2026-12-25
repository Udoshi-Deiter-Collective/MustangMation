import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractGrounding } from './groundingMap';
import {
  attachGroundedCitations,
  normaliseEditorCitations,
  parseCriticClaimFlags,
  parsePackageClaimFlags,
} from './claimSources';
import { claimFlagKey } from '../src/utils/claimLint';
import type { PublishingPackage, StoryboardScene } from '../src/types/pipeline';

const fixture: unknown = JSON.parse(
  readFileSync(new URL('./testSupport/fixtures/grounding/interaction-json.json', import.meta.url), 'utf8'),
);
const grounding = extractGrounding(fixture);
const TODAY = '2026-12-18';
const script = () => ({
  topicKeyword: 'Cloud cover',
  researchStats: [
    { value: '7,000', label: 'Height of clouds', citations: [{ url: 'https://evil.example' }], url: 'https://evil.example' },
    { value: '12%', label: 'share' },
    { value: '2x', label: 'doubling' },
  ],
});
const resolveTo = async (url: string) => `https://real.example/${url.split('/').pop()}`;
const opts = { resolveRedirect: resolveTo, today: TODAY, provider: 'gemini', now: () => '2026-12-18T00:00:00.000Z' };

test('grounded citations attach to overlapping stats with resolved urls', async () => {
  const out = await attachGroundedCitations(script(), grounding, opts);
  assert.equal(out.grounding.status, 'grounded');
  const withCites = out.researchStats.filter((s) => s.citations?.length);
  assert.ok(withCites.length >= 1);
  const first = out.researchStats[0];
  assert.ok(first.citations && first.citations.length >= 1);
  for (const c of first.citations ?? []) {
    assert.equal(c.origin, 'grounding');
    assert.equal(c.dateKind, 'accessed');
    assert.equal(c.date, TODAY);
    assert.ok(c.url.startsWith('https://real.example/'));
    assert.ok(c.resolvedFrom?.includes('grounding-api-redirect'));
  }
  assert.equal((first as Record<string, unknown>).url, undefined, 'model-written url stripped');
  assert.ok(first.citations?.every((c) => c.url !== 'https://evil.example'));
  assert.ok(out.grounding.sources.length >= 1);
});

test('no annotations -> no_sources; null -> not_available', async () => {
  const none = await attachGroundedCitations(script(), { rawText: '{}', annotations: [] }, opts);
  assert.equal(none.grounding.status, 'no_sources');
  assert.ok(none.researchStats.every((s) => !s.citations));
  const na = await attachGroundedCitations(script(), null, opts);
  assert.equal(na.grounding.status, 'not_available');
  assert.ok(na.researchStats.every((s) => !s.citations && !('url' in s)));
});

test('annotations overlapping no stat leave stats unsourced but pool populated', async () => {
  const shifted = {
    rawText: grounding.rawText,
    annotations: grounding.annotations.map((a) => ({ ...a, start: 0, end: 2 })),
  };
  const out = await attachGroundedCitations(script(), shifted, opts);
  assert.equal(out.grounding.status, 'grounded');
  assert.ok(out.researchStats.every((s) => !s.citations));
  assert.ok(out.grounding.sources.length > 0);
});

test('rejecting or non-http resolver keeps the original url', async () => {
  for (const resolveRedirect of [async () => { throw new Error('boom'); }, async () => 'javascript:alert(1)']) {
    const out = await attachGroundedCitations(script(), grounding, { ...opts, resolveRedirect });
    const cite = out.researchStats[0].citations?.[0];
    assert.ok(cite);
    assert.ok(cite.url.includes('grounding-api-redirect'));
    assert.equal(cite.resolvedFrom, undefined);
  }
});

test('resolution work is capped at 20 urls', async () => {
  const annotations = Array.from({ length: 30 }, (_, i) => ({ url: `https://v.example/r/${i}`, title: `t${i}`, start: 0, end: 5 }));
  let calls = 0;
  await attachGroundedCitations(script(), { rawText: grounding.rawText, annotations }, {
    ...opts,
    resolveRedirect: async (u) => { calls += 1; return u; },
  });
  assert.ok(calls <= 20);
});

test('citations failing the schema are dropped', async () => {
  const long = `https://a.example/${'x'.repeat(2100)}`;
  const out = await attachGroundedCitations(script(), {
    rawText: grounding.rawText,
    annotations: [
      { url: long, title: 'long', start: 0, end: 5 },
      { url: 'https://ok.example/a', title: '   ', start: 0, end: 5 },
    ],
  }, { ...opts, resolveRedirect: async (u) => u });
  assert.ok(out.researchStats.every((s) => !s.citations));
});

const scenes = [{
  sceneNumber: 3, startSec: 0, endSec: 5, voiceover: 'This reveals exactly 7.2 years of growth', visualAction: '', kineticText: 'Always win',
  audioSfx: '', visualTemplate: 't', hasFace: false, highlightWords: [], assetPrompt: '', graphicLabels: { a: 'Guaranteed 5%' },
}] as unknown as StoryboardScene[];

test('critic claim flags keep only verbatim quotes at valid locations', () => {
  const flags = parseCriticClaimFlags([
    { sceneNumber: 3, field: 'voiceover', quote: 'exactly 7.2 years', issue: 'precise', suggestion: 'about 7 years' },
    { sceneNumber: 3, field: 'labels', quote: 'Guaranteed 5%', issue: 'x' },
    { sceneNumber: 3, field: 'voiceover', quote: 'not there', issue: 'x' },
    { sceneNumber: 3, field: 'bogus', quote: 'Always win', issue: 'x' },
    { sceneNumber: 9, field: 'voiceover', quote: 'exactly', issue: 'x' },
    'junk',
  ], scenes);
  assert.equal(flags.length, 2);
  assert.equal(flags[0].source, 'critic');
  assert.deepEqual(flags[0].location, { kind: 'scene', ref: 'scene:3:voiceover' });
  assert.equal(flags[0].key, claimFlagKey('critic', flags[0].location, 'exactly 7.2 years'));
  assert.deepEqual(flags[1].location, { kind: 'label', ref: 'scene:3:labels' });
  assert.deepEqual(parseCriticClaimFlags('nope', scenes), []);
});

test('critic quotes over 200 chars are dropped and flags are capped at 20', () => {
  const longScene = [{ ...scenes[0], voiceover: 'a'.repeat(300) }] as StoryboardScene[];
  assert.equal(parseCriticClaimFlags([{ sceneNumber: 3, field: 'voiceover', quote: 'a'.repeat(250), issue: '' }], longScene).length, 0);
  const many = [{ ...scenes[0], voiceover: Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ') }] as StoryboardScene[];
  const raw = Array.from({ length: 40 }, (_, i) => ({ sceneNumber: 3, field: 'voiceover', quote: `word${i}`, issue: '' }));
  assert.equal(parseCriticClaimFlags(raw, many).length, 20);
});

test('package claim flags validate field and quote', () => {
  const pkg = {
    tiktok: { caption: 'c', pinnedComment: 'p' },
    youtubeShorts: { title: 't', description: 'It reveals exactly how many years', relatedVideoLink: '' },
    instagramReels: { caption: 'i', coverFrameSpec: '' },
    facebookReels: { caption: 'f', fastTrackSlotDay: 1 },
  } as PublishingPackage;
  const flags = parsePackageClaimFlags([
    { field: 'youtubeShorts.description', quote: 'reveals exactly how many years', issue: 'x' },
    { field: 'youtubeShorts.description', quote: 'missing', issue: 'x' },
    { field: 'nope.field', quote: 'c', issue: 'x' },
  ], pkg);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].source, 'package');
  assert.deepEqual(flags[0].location, { kind: 'package', ref: 'youtubeShorts.description' });
});

test('a Stage 5 flag on the related-video line is kept, since it is posted in the YouTube description (WR-02)', () => {
  const pkg = {
    tiktok: { caption: 'c', pinnedComment: 'p' },
    youtubeShorts: { title: 't', description: 'd', relatedVideoLink: 'Guaranteed 10% growth' },
    instagramReels: { caption: 'i', coverFrameSpec: '' },
    facebookReels: { caption: 'f', fastTrackSlotDay: 1 },
  } as PublishingPackage;
  const flags = parsePackageClaimFlags([{ field: 'youtubeShorts.relatedVideoLink', quote: 'Guaranteed 10%', issue: 'x' }], pkg);
  assert.deepEqual(flags.map((f) => f.location), [{ kind: 'package', ref: 'youtubeShorts.relatedVideoLink' }]);
});

test('editor citations are forced to editor origin with attribution', () => {
  const { stats, dropped } = normaliseEditorCitations([
    { value: '1', label: 'a', citations: [
      { url: 'https://example.org/r', title: 'Report', origin: 'grounding' },
      { url: 'javascript:alert(1)', title: 'bad' },
      { url: 'https://example.org/p', title: ' ', date: '2024-01-01', dateKind: 'published' },
      { url: 'https://example.org/q', title: 'Pub', date: '2024-01-01', dateKind: 'published', resolvedFrom: 'https://x.example' },
    ] },
    { value: '2', label: 'b' },
  ], { byLabel: 'Ana', today: TODAY });
  const first = (stats as { citations?: Record<string, unknown>[] }[])[0].citations ?? [];
  assert.equal(dropped, 2);
  assert.equal(first.length, 2);
  assert.deepEqual([first[0].origin, first[0].addedByLabel, first[0].date, first[0].dateKind], ['editor', 'Ana', TODAY, 'accessed']);
  assert.equal(first[1].dateKind, 'published');
  assert.equal(first[1].resolvedFrom, undefined);
});

test('editor citations keep at most 10 per stat', () => {
  const citations = Array.from({ length: 14 }, (_, i) => ({ url: `https://e.example/${i}`, title: `t${i}` }));
  const { stats, dropped } = normaliseEditorCitations([{ value: '1', label: 'a', citations }], { byLabel: 'Ana', today: TODAY });
  assert.equal((stats as { citations: unknown[] }[])[0].citations.length, 10);
  assert.equal(dropped, 4);
});
