import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTENT_PILLARS, createInitialTopics } from '../data/topics';
import {
  DEFAULT_BAN_LIST,
  INITIAL_AB_HYPOTHESES,
  INITIAL_LEARNED_HOOKS,
  INITIAL_LEARNED_TEMPLATES,
  INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../data/sampleRun';
import { parseWorkspacePayload } from './workspaceSchema';

type Json = Record<string, unknown>;

function payload(mutate?: (run: Json) => void): unknown {
  const run = structuredClone(SAMPLE_RUN_TOPIC_13) as unknown as Json;
  mutate?.(run);
  return {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS.map((p) => ({ ...p })),
    runs: { 13: run },
    activeTopicId: 13,
    activeStage: 1,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  };
}

const goodCitation = {
  url: 'https://example.org/report', title: 'Example Report', date: '2026-12-18', dateKind: 'accessed', origin: 'grounding',
};

function withCitations(citations: unknown[]) {
  return payload((run) => {
    const stage2 = run.stage2 as { researchStats: Json[] };
    stage2.researchStats[0] = { ...stage2.researchStats[0], citations };
  });
}

const hex64 = 'a'.repeat(64);

function withStage(stage: 'stage3' | 'stage4' | 'stage5', patch: Json) {
  return payload((run) => {
    run[stage] = { ...((run[stage] as Json | undefined) ?? {}), ...patch };
  });
}

test('an old workspace without Phase 5 fields still parses', () => {
  assert.equal(parseWorkspacePayload(payload()).ok, true);
});

test('a valid citation parses and unknown citation keys are kept', () => {
  const checked = parseWorkspacePayload(withCitations([{ ...goodCitation, extra: 'kept' }]));
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  const stat = checked.workspace.runs[13].stage2?.researchStats[0] as unknown as { citations: Json[] };
  assert.equal(stat.citations[0].extra, 'kept');
});

test('unsafe or out-of-bounds citations are rejected', () => {
  const bad: Json[] = [
    { ...goodCitation, url: 'javascript:alert(1)' },
    { ...goodCitation, url: 'data:text/html,x' },
    { ...goodCitation, url: 'ftp://x.org' },
    { ...goodCitation, url: `https://${'a'.repeat(2050)}` },
    { ...goodCitation, title: '' },
    { ...goodCitation, title: 'x'.repeat(201) },
    { ...goodCitation, date: '18/12/2026' },
    { ...goodCitation, dateKind: 'today' },
    { ...goodCitation, origin: 'model' },
  ];
  for (const citation of bad) {
    assert.equal(parseWorkspacePayload(withCitations([citation])).ok, false, JSON.stringify(citation).slice(0, 80));
  }
  assert.equal(parseWorkspacePayload(withCitations(Array.from({ length: 11 }, () => goodCitation))).ok, false);
});

test('claim flags are validated and bounded', () => {
  const flag = {
    key: 'a1b2c3d4e5f60718', source: 'critic', location: { kind: 'scene', ref: 'scene:3:voiceover' },
    quote: 'exactly 7.2 years', issue: 'Too precise',
  };
  assert.equal(parseWorkspacePayload(withStage('stage3', { claimFlags: [flag] })).ok, true);
  assert.equal(parseWorkspacePayload(withStage('stage3', { claimFlags: [{ ...flag, quote: 'q'.repeat(201) }] })).ok, false);
  assert.equal(parseWorkspacePayload(withStage('stage3', { claimFlags: Array.from({ length: 51 }, () => flag) })).ok, false);
  assert.equal(parseWorkspacePayload(withStage('stage5', { claimFlags: [flag] })).ok, true);
});

test('caption timings are validated and bounded', () => {
  const word = { text: 'Stop', start: 0.2, end: 0.5 };
  const good = {
    basis: hex64, baselineSource: 'flite',
    edited: { basis: hex64, words: [word], by: 'Ana', at: '2026-12-18T10:00:00Z' },
  };
  assert.equal(parseWorkspacePayload(withStage('stage4', { captionTimings: good })).ok, true);
  const negative = { ...good, edited: { ...good.edited, words: [{ ...word, start: -1 }] } };
  assert.equal(parseWorkspacePayload(withStage('stage4', { captionTimings: negative })).ok, false);
  const many = { ...good, baseline: Array.from({ length: 2001 }, () => word) };
  assert.equal(parseWorkspacePayload(withStage('stage4', { captionTimings: many })).ok, false);
  assert.equal(parseWorkspacePayload(withStage('stage4', { captionTimings: { ...good, baselineSource: 'editor' } })).ok, false);
});

test('claim acknowledgements are validated', () => {
  const ack = {
    reason: 'Source says exactly 7 years.', quote: 'exactly', locationLabel: 'Scene 3 narration',
    byUserId: 'u1', byLabel: 'Ana', at: '2026-12-18T10:00:00Z',
  };
  const withAcks = (acks: unknown) => payload((run) => { run.claimAcknowledgements = acks; });
  assert.equal(parseWorkspacePayload(withAcks({ a1b2c3d4e5f60718: ack })).ok, true);
  assert.equal(parseWorkspacePayload(withAcks({ a1b2c3d4e5f60718: { ...ack, reason: 'too short' } })).ok, false);
  assert.equal(parseWorkspacePayload(withAcks({ 'not-hex': ack })).ok, false);
});

test('an accepted out-of-sync film survives a save and an export and import', () => {
  const videoSyncAccepted = { videoVersionId: 12, voiceoverVersionId: 7 };
  const saved = parseWorkspacePayload(withStage('stage4', { videoSyncAccepted }));
  assert.ok(saved.ok);
  assert.deepEqual(saved.workspace.runs[13].stage4?.videoSyncAccepted, videoSyncAccepted);
  const imported = parseWorkspacePayload(JSON.parse(JSON.stringify(saved.workspace)));
  assert.ok(imported.ok);
  assert.deepEqual(imported.workspace.runs[13].stage4?.videoSyncAccepted, videoSyncAccepted);

  const without = parseWorkspacePayload(payload());
  assert.ok(without.ok);
  assert.equal('videoSyncAccepted' in without.workspace.runs[13].stage4!, false);
  for (const bad of [{ videoVersionId: 12 }, { videoVersionId: 0, voiceoverVersionId: 7 }, { videoVersionId: 1.5, voiceoverVersionId: 7 }, 'yes']) {
    assert.equal(parseWorkspacePayload(withStage('stage4', { videoSyncAccepted: bad })).ok, false, JSON.stringify(bad));
  }
});

const presenterImage = { versionId: 9, filename: 'VID_013_presenter_v1.png', sha256: 'a'.repeat(64), width: 1080, height: 1920 };

test('the picture kind and the presenter image survive a save and an export and import', () => {
  for (const pictureKind of ['illustrated', 'presenter', 'drawn']) {
    const saved = parseWorkspacePayload(withStage('stage4', { pictureKind, presenterImage }));
    assert.ok(saved.ok);
    const imported = parseWorkspacePayload(JSON.parse(JSON.stringify(saved.workspace)));
    assert.ok(imported.ok);
    assert.equal(imported.workspace.runs[13].stage4?.pictureKind, pictureKind);
    assert.deepEqual(imported.workspace.runs[13].stage4?.presenterImage, presenterImage);
  }
  const without = parseWorkspacePayload(payload());
  assert.ok(without.ok);
  for (const field of ['pictureKind', 'presenterImage']) assert.equal(field in without.workspace.runs[13].stage4!, false, field);
});

test('an unknown picture kind is dropped, and a malformed presenter image is refused', () => {
  for (const pictureKind of ['hologram', 7, null]) {
    const parsed = parseWorkspacePayload(withStage('stage4', { pictureKind, presenterImage }));
    assert.ok(parsed.ok, String(pictureKind));
    assert.equal(parsed.workspace.runs[13].stage4?.pictureKind, undefined);
    assert.deepEqual(parsed.workspace.runs[13].stage4?.presenterImage, presenterImage);
  }
  for (const bad of [
    { ...presenterImage, filename: '../../etc/passwd' }, { ...presenterImage, sha256: 'short' }, { ...presenterImage, versionId: 0 },
    { ...presenterImage, width: 0.5 }, { versionId: 9 }, 'image.png',
  ]) assert.equal(parseWorkspacePayload(withStage('stage4', { presenterImage: bad })).ok, false, JSON.stringify(bad));
});
