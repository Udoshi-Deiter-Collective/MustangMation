import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BAN_LIST, SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { MasterRenderResult } from '../types/media';
import type { ProductionRun } from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import {
  attachVoiceoverAudio,
  buildStage4FromStoryboard,
  describeInvalidation,
  canRecordPublication,
  MASTER_CHECK_PENDING,
  MASTER_NOT_CURRENT,
  masterPublishState,
  publicationBlockers,
  recordVoiceoverTake,
  renderBlocker,
  STORYBOARD_NEEDS_REAPPROVAL,
  STORYBOARD_NOT_APPROVED,
} from './productionRun';

function passingMaster(): MasterRenderResult {
  return {
    filename: 'master.mp4',
    downloadUrl: '/media/master.mp4',
    narration: 'local-synthesis',
    report: {
      filename: 'master.mp4', sizeBytes: 1, durationSec: 30, width: 1080, height: 1920, fps: 30,
      videoCodec: 'h264', audioCodec: 'aac', videoBitrateMbps: 6, maxSilenceSec: 0,
      qaChecks: [], passedAllHardChecks: true,
    },
  };
}

function readyRun(): ProductionRun {
  return {
    ...SAMPLE_RUN_TOPIC_13,
    stage3: { ...SAMPLE_RUN_TOPIC_13.stage3!, verificationStatus: 'approved' },
    stage4: { ...SAMPLE_RUN_TOPIC_13.stage4!, youtubeUnlistedVerified: true, masterRender: passingMaster() },
  };
}

test('renderBlocker is null for an approved storyboard', () => {
  assert.equal(renderBlocker(readyRun()), null);
});

test('renderBlocker explains an unapproved storyboard', () => {
  const run: ProductionRun = { ...readyRun(), stage3: { ...readyRun().stage3!, verificationStatus: 'revision_requested' } };
  assert.match(renderBlocker(run) ?? '', /Approve the storyboard in Stage 3/);
});

test('renderBlocker explains a missing storyboard', () => {
  const run: ProductionRun = { ...readyRun(), stage3: undefined };
  assert.equal(renderBlocker(run), 'Compile and approve a storyboard in Stage 3 before rendering the master MP4.');
});

test('publicationBlockers is empty for a ready run', () => {
  const run = readyRun();
  assert.deepEqual(publicationBlockers(run, DEFAULT_BAN_LIST), []);
  assert.equal(canRecordPublication(run, DEFAULT_BAN_LIST), true);
});

test('publicationBlockers names the YouTube unlisted check', () => {
  const run: ProductionRun = { ...readyRun(), stage4: { ...readyRun().stage4!, youtubeUnlistedVerified: false } };
  assert.ok(publicationBlockers(run, DEFAULT_BAN_LIST).includes('YouTube Unlisted Copyright Pre-Check'));
  assert.equal(canRecordPublication(run, DEFAULT_BAN_LIST), false);
});

test('publicationBlockers names a missing master render', () => {
  const run: ProductionRun = { ...readyRun(), stage4: { ...readyRun().stage4!, masterRender: undefined } };
  assert.ok(publicationBlockers(run, DEFAULT_BAN_LIST).includes('Render a master MP4 that passes all six file checks.'));
  assert.equal(canRecordPublication(run, DEFAULT_BAN_LIST), false);
});

test('publicationBlockers names a draft storyboard', () => {
  const run: ProductionRun = { ...readyRun(), stage3: { ...readyRun().stage3!, verificationStatus: 'draft' } };
  assert.ok(publicationBlockers(run, DEFAULT_BAN_LIST).includes('Approve the storyboard in Stage 3.'));
  assert.equal(canRecordPublication(run, DEFAULT_BAN_LIST), false);
});

test('buildStage4FromStoryboard keeps voiceover fields and drops the master', () => {
  const run = readyRun();
  const existing = {
    ...run.stage4!,
    ttsGeneratedAt: '2026-01-01T00:00:00.000Z',
    ttsProvider: 'studio' as const,
    ttsMimeType: 'audio/wav',
    ttsFilename: 'v1.wav',
    ttsVersionId: 7,
    ttsFingerprint: 'abc',
    ttsAudioBase64: 'AAAA',
  };
  const next = buildStage4FromStoryboard('T13', run.stage3!, existing);
  assert.equal(next.ttsVersionId, 7);
  assert.equal(next.ttsFingerprint, 'abc');
  assert.equal(next.ttsFilename, 'v1.wav');
  assert.equal(next.ttsAudioBase64, 'AAAA');
  assert.equal(next.ttsProvider, 'studio');
  assert.equal(next.masterRender, undefined);
  assert.equal(next.youtubeUnlistedVerified, false);
});

test('publicationBlockers flags a master that is not current', () => {
  const msg = 'Render a master MP4 from the current storyboard, narration and captions.';
  assert.ok(publicationBlockers(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: false }).includes(msg));
  assert.ok(!publicationBlockers(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: true }).includes(msg));
  assert.ok(!publicationBlockers(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: null }).includes(msg));
});

test('describeInvalidation maps narration and caption edits to the approvals they reset', () => {
  const run = readyRun();
  const before = run.stage3!;
  const prov = {
    chain: [
      { stage: 'storyboard', state: 'approved' },
      { stage: 'voiceover', state: 'approved' },
      { stage: 'master', state: 'approved' },
    ],
  } as unknown as Parameters<typeof describeInvalidation>[2];
  const narr = { ...before, scenes: before.scenes.map((s, i) => (i === 1 ? { ...s, voiceover: s.voiceover + ' x' } : s)) };
  assert.deepEqual(describeInvalidation(before, narr, prov), { reset: ['voiceover', 'master'], cause: 'narration' });
  const caps = { ...before, scenes: before.scenes.map((s, i) => (i === 1 ? { ...s, kineticText: s.kineticText + ' x' } : s)) };
  assert.deepEqual(describeInvalidation(before, caps, prov), { reset: ['master'], cause: 'captions' });
  assert.equal(describeInvalidation(before, before, prov), null);
});

test('canRecordPublication refuses a master that is not current', () => {
  assert.equal(canRecordPublication(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: false }), false);
  assert.equal(canRecordPublication(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: null }), true);
});

function provenanceFor(topicId: number, masterCurrent: boolean | null): TopicProvenance {
  return {
    topicId, topicCode: '013', chain: [], versions: [], masterCurrent, revisions: null,
    narration: { activeVoiceoverVersionId: null, current: true, changedScenes: [], legacy: false },
  };
}

test('masterPublishState fails closed while provenance is loading, missing or for another topic (P3 CR-02)', () => {
  const run = readyRun();
  for (const provenance of [null, undefined, provenanceFor(99, true)]) {
    const state = masterPublishState(run, 13, provenance);
    assert.equal(state.publishable, false);
    assert.equal(state.reason, MASTER_CHECK_PENDING);
    assert.equal(state.masterCurrent, false);
    // Mark published follows the same rule.
    assert.equal(canRecordPublication(run, DEFAULT_BAN_LIST, { masterCurrent: state.masterCurrent }), false);
  }
});

test('masterPublishState allows only a current master, or an uploaded one', () => {
  const run = readyRun();
  assert.deepEqual(masterPublishState(run, 13, provenanceFor(13, true)), { publishable: true, reason: null, masterCurrent: true });
  assert.deepEqual(masterPublishState(run, 13, provenanceFor(13, false)), { publishable: false, reason: MASTER_NOT_CURRENT, masterCurrent: false });
  assert.equal(masterPublishState(run, 13, provenanceFor(13, null)).publishable, false);
  const external: ProductionRun = { ...run, origin: 'external' };
  assert.equal(masterPublishState(external, 13, provenanceFor(13, null)).publishable, true);
  assert.equal(masterPublishState(external, 13, null).publishable, false);
});

test('renderBlocker follows the ledger once the chain is loaded (P3 WR-01)', () => {
  // The workspace still says "approved" after the storyboard moved on; the server would refuse the render.
  assert.equal(renderBlocker(readyRun(), { storyboardState: 'needs_reapproval' }), STORYBOARD_NEEDS_REAPPROVAL);
  assert.equal(renderBlocker(readyRun(), { storyboardState: 'not_approved' }), STORYBOARD_NOT_APPROVED);
  assert.equal(renderBlocker(readyRun(), { storyboardState: 'approved' }), null);
  assert.equal(renderBlocker(readyRun(), { storyboardState: null }), null);
});

test('a new voiceover take drops the previous take\'s cached audio (P3 WR-05)', () => {
  const before = { ...readyRun().stage4!, ttsAudioBase64: 'T0xE', ttsVersionId: 1, ttsGeneratedAt: '2026-12-01T00:00:00Z' };
  const take = {
    kind: 'tts' as const, filename: 'VID_013_voiceover_v2.wav', downloadUrl: '/api/media/download/013/VID_013_voiceover_v2.wav',
    generatedAt: '2026-12-18T00:00:00Z', provider: 'studio' as const, mimeType: 'audio/wav', fingerprint: 'f2', durationSec: 30,
    artifactVersionId: 2,
  };
  const next = recordVoiceoverTake(before, take);
  assert.equal(next.ttsAudioBase64, undefined);
  assert.equal('ttsAudioBase64' in next, false);
  assert.equal(next.ttsVersionId, 2);
  assert.equal(next.ttsFilename, 'VID_013_voiceover_v2.wav');
  assert.equal(next.ttsGeneratedAt, '2026-12-18T00:00:00Z');
  assert.equal(next.masterRender, before.masterRender);

  // The new take's bytes attach; a late fetch for the old take is ignored.
  assert.equal(attachVoiceoverAudio(next, 2, 'TkVX').ttsAudioBase64, 'TkVX');
  assert.equal(attachVoiceoverAudio(next, 1, 'T0xE'), next);
});

test('renderBlocker puts an unapproved storyboard status ahead of the ledger, whether or not the chain has loaded', () => {
  const run = readyRun();
  run.stage3 = { ...run.stage3!, verificationStatus: 'revision_requested' };
  const expected = /^Approve the storyboard in Stage 3/;
  assert.match(renderBlocker(run) ?? '', expected);
  assert.match(renderBlocker(run, { storyboardState: 'needs_reapproval' }) ?? '', expected);
  assert.match(renderBlocker(run, { storyboardState: 'not_approved' }) ?? '', expected);
});
