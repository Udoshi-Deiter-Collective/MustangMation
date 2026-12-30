import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BAN_LIST, SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { MasterRenderResult } from '../types/media';
import type { ProductionRun, Stage4ProducerOutput } from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import {
  attachVoiceoverAudio,
  buildStage4FromStoryboard,
  externalMasterStillUrl,
  invalidateDownstreamApproval,
  canRecordPublication,
  MASTER_CHECK_PENDING,
  MASTER_QA_NOT_MEASURED,
  MASTER_NOT_CURRENT,
  lostUploadedMaster,
  masterPublishState,
  publicationBlockers,
  recordVoiceoverTake,
  renderBlocker,
  setBrandMark,
  showStudioEmblem,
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
      qaChecks: [], qaSchema: 'measured-1', passedAllHardChecks: true,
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

test('the YouTube copyright check never blocks: it can only be done after the upload', () => {
  const run: ProductionRun = { ...readyRun(), stage4: { ...readyRun().stage4!, youtubeUnlistedVerified: false } };
  for (const candidate of [run, { ...run, origin: 'external' as const }]) {
    assert.deepEqual(publicationBlockers(candidate, DEFAULT_BAN_LIST), []);
    assert.equal(canRecordPublication(candidate, DEFAULT_BAN_LIST), true);
  }
});

test('publicationBlockers names a missing master render', () => {
  const run: ProductionRun = { ...readyRun(), stage4: { ...readyRun().stage4!, masterRender: undefined } };
  assert.ok(publicationBlockers(run, DEFAULT_BAN_LIST).includes('Render a master MP4 that passes every file check.'));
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

test('canRecordPublication refuses a master that is not current', () => {
  assert.equal(canRecordPublication(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: false }), false);
  assert.equal(canRecordPublication(readyRun(), DEFAULT_BAN_LIST, { masterCurrent: null }), true);
});

function provenanceFor(
  topicId: number,
  masterCurrent: boolean | null,
): TopicProvenance {
  return {
    topicId, topicCode: '013',
    chain: [],
    versions: [], masterCurrent, revisions: null,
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
  assert.deepEqual(masterPublishState(run, 13, provenanceFor(13, true)), {
    publishable: true, reason: null, masterCurrent: true, qaMeasured: true,
  });
  const stale = masterPublishState(run, 13, provenanceFor(13, false));
  assert.equal(stale.publishable, false);
  assert.equal(stale.reason, MASTER_NOT_CURRENT);
  assert.equal(stale.masterCurrent, false);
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

test('a master without the measured QA schema is not publishable until re-run', () => {
  const run = readyRun();
  const legacy: ProductionRun = {
    ...run,
    stage4: { ...run.stage4!, masterRender: { ...passingMaster(), report: { ...passingMaster().report, qaSchema: undefined } } },
  };
  const state = masterPublishState(legacy, 13, provenanceFor(13, true));
  assert.equal(state.publishable, false);
  assert.equal(state.qaMeasured, false);
  assert.equal(state.reason, MASTER_QA_NOT_MEASURED);
  assert.equal(state.reason, 'This master was checked before measured QA. Use Re-run QA in Stage 4, then publish.');
  assert.equal(canRecordPublication(legacy, DEFAULT_BAN_LIST), false);
  assert.ok(publicationBlockers(legacy, DEFAULT_BAN_LIST).includes('Use Re-run QA in Stage 4 to measure this master.'));
});

test('publicationBlockers lists the upstream blockers first', () => {
  const run: ProductionRun = {
    ...readyRun(),
    stage3: { ...readyRun().stage3!, verificationStatus: 'draft' },
    stage4: { ...readyRun().stage4!, masterRender: undefined },
  };
  const blockers = publicationBlockers(run, DEFAULT_BAN_LIST, { masterCurrent: false });
  assert.deepEqual(blockers.slice(0, 3), [
    'Approve the storyboard in Stage 3.',
    'Render a master MP4 that passes every file check.',
    MASTER_NOT_CURRENT,
  ]);
  const external: ProductionRun = { ...run, origin: 'external' };
  assert.ok(publicationBlockers(external, DEFAULT_BAN_LIST).includes('Upload a master that passes every file check.'));
});

test('buildStage4FromStoryboard keeps saved caption timings', () => {
  const run = readyRun();
  const captionTimings = { basis: 'b'.repeat(64), baselineSource: 'flite' as const };
  const next = buildStage4FromStoryboard('T13', run.stage3!, { ...run.stage4!, captionTimings });
  assert.deepEqual(next.captionTimings, captionTimings);
});

function externalRun(durationSec = 30): ProductionRun {
  const master = passingMaster();
  return {
    ...SAMPLE_RUN_TOPIC_13,
    stage4: {
      ...SAMPLE_RUN_TOPIC_13.stage4!,
      masterRender: { ...master, source: 'external-upload', report: { ...master.report, durationSec } },
    },
  };
}

test('an uploaded master supplies the still even when the topic also has a storyboard', () => {
  assert.equal(externalMasterStillUrl(externalRun(), 1.5), '/media/master.mp4#t=1.50');
  assert.equal(externalMasterStillUrl(externalRun(), -1), '/media/master.mp4#t=0.00');
});

test('a studio render, or no master, keeps the storyboard drawing', () => {
  const run = externalRun();
  const studio: ProductionRun = { ...run, stage4: { ...run.stage4!, masterRender: passingMaster() } };
  assert.equal(externalMasterStillUrl(studio, 1), null);
  assert.equal(externalMasterStillUrl(undefined, 1), null);
});

test('scene stills are used only when the storyboard matches the uploaded length', () => {
  const scenes = SAMPLE_RUN_TOPIC_13.stage3!.scenes;
  const end = Math.max(...scenes.map((scene) => scene.endSec));
  assert.equal(externalMasterStillUrl(externalRun(end + 0.4), 2, scenes), '/media/master.mp4#t=2.00');
  assert.equal(externalMasterStillUrl(externalRun(end + 5), 2, scenes), null);
});

test('buildStage4FromStoryboard preserves an external-upload master and manifest', () => {
  const run = readyRun();
  const uploaded: ProductionRun['stage4'] = {
    ...run.stage4!,
    youtubeUnlistedVerified: true,
    masterRender: {
      ...run.stage4!.masterRender!,
      source: 'external-upload',
      narration: 'external-upload',
      filename: 'VID_014_external_abc.mp4',
      downloadUrl: '/api/media/download/014/VID_014_external_abc.mp4',
    },
    manifest: {
      ...run.stage4!.manifest,
      asset_id: 'VID_014_EXT_FINAL',
      file_path: '/api/media/download/014/VID_014_external_abc.mp4',
    },
  };
  const next = buildStage4FromStoryboard('014', run.stage3!, uploaded);
  assert.equal(next.masterRender?.source, 'external-upload');
  assert.equal(next.masterRender?.downloadUrl, '/api/media/download/014/VID_014_external_abc.mp4');
  assert.equal(next.manifest.asset_id, 'VID_014_EXT_FINAL');
  assert.equal(next.youtubeUnlistedVerified, true);
});

test('externalMasterStillUrl falls back to an active external-upload master in provenance', () => {
  const run = readyRun();
  const withoutMaster: ProductionRun = { ...run, stage4: { ...run.stage4!, masterRender: undefined } };
  const provenance = {
    versions: [
      {
        id: 1,
        kind: 'master',
        status: 'active',
        provider: 'external-upload',
        downloadUrl: '/api/media/download/014/VID_014_external_c02316e2.mp4',
      },
    ],
  } as unknown as Parameters<typeof externalMasterStillUrl>[3];
  assert.equal(
    externalMasterStillUrl(withoutMaster, 4.25, run.stage3!.scenes, provenance),
    '/api/media/download/014/VID_014_external_c02316e2.mp4#t=4.25',
  );
});

test('the voiceover skip survives a storyboard rebuild', () => {
  const run = readyRun();
  const next = buildStage4FromStoryboard('013', run.stage3!, { ...run.stage4!, voiceoverSkipped: true });
  assert.equal(next.voiceoverSkipped, true);
  assert.equal('voiceoverSkipped' in buildStage4FromStoryboard('013', run.stage3!, run.stage4!), false);
});

test('an accepted out-of-sync film stays accepted after the storyboard is edited', () => {
  const run = readyRun();
  const videoSyncAccepted = { videoVersionId: 12, voiceoverVersionId: 7 };
  const edited = invalidateDownstreamApproval({ ...run, stage4: { ...run.stage4!, videoSyncAccepted } }, '013');
  assert.deepEqual(edited.stage4!.videoSyncAccepted, videoSyncAccepted);
  assert.equal('videoSyncAccepted' in invalidateDownstreamApproval(run, '013').stage4!, false);
});

type OptionalKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];
/** The finished files belong to the storyboard they were made from, so an edit drops them on purpose. */
type DroppedOnEdit = 'masterRender' | 'exportedVideoUrl';

/**
 * Every optional stage 4 field an edit must keep. The type lists them from Stage4ProducerOutput, so a field added there
 * and forgotten here (or in buildStage4FromStoryboard) fails the type check or this test.
 */
const KEPT_ON_EDIT: Required<Pick<Stage4ProducerOutput, Exclude<OptionalKeys<Stage4ProducerOutput>, DroppedOnEdit>>> = {
  ttsAudioBase64: 'AAAA',
  ttsMimeType: 'audio/wav',
  ttsGeneratedAt: '2026-01-01T00:00:00.000Z',
  ttsProvider: 'studio',
  ttsFilename: 'VID_013_voiceover_v1.wav',
  ttsVersionId: 7,
  ttsFingerprint: 'f'.repeat(64),
  voiceoverSkipped: true,
  visualSource: 'clips',
  useSceneClips: true,
  videoSyncAccepted: { videoVersionId: 12, voiceoverVersionId: 7 },
  pictureKind: 'presenter',
  presenterImage: { versionId: 9, filename: 'VID_013_presenter_v1.png', sha256: 'a'.repeat(64), width: 1080, height: 1920 },
  videoStyle: { id: 'flat', name: 'Flat', prompt: 'Flat shapes.' } as NonNullable<Stage4ProducerOutput['videoStyle']>,
  captionTimings: { basis: 'b'.repeat(64), baselineSource: 'flite' },
};

test('a storyboard edit keeps every optional stage 4 field but the finished files, and adds none', () => {
  const run = readyRun();
  const kept = { ...run, stage4: { ...run.stage4!, ...KEPT_ON_EDIT, exportedVideoUrl: 'https://example.org/v.mp4' } };
  const edited = invalidateDownstreamApproval(kept, '013').stage4! as unknown as Record<string, unknown>;
  for (const [field, value] of Object.entries(KEPT_ON_EDIT)) assert.deepEqual(edited[field], value, field);
  assert.equal(edited.masterRender, undefined);
  assert.equal(edited.exportedVideoUrl, undefined);

  const bare = invalidateDownstreamApproval(run, '013').stage4!;
  for (const field of ['pictureKind', 'presenterImage', 'videoSyncAccepted']) assert.equal(field in bare, false, field);
});

test('advertiser videos opt into the Verio mark and existing choices survive a new storyboard', () => {
  const board = readyRun().stage3!;
  const draft = buildStage4FromStoryboard('001', board);
  assert.equal(showStudioEmblem(undefined), false);
  assert.equal(draft.audioDirection.includeBrandMark, false);
  for (const checked of [true, false]) {
    const saved = setBrandMark(draft, checked);
    assert.equal(showStudioEmblem(buildStage4FromStoryboard('001', board, saved)), checked);
  }
  const old = structuredClone(draft);
  Reflect.deleteProperty(old.audioDirection, 'includeBrandMark');
  assert.equal(showStudioEmblem(old), true);
});

test('the corner emblem invalidates a studio render but never an uploaded master', () => {
  const stage4 = { ...readyRun().stage4!, youtubeUnlistedVerified: true };
  const studio = setBrandMark(stage4, false);
  assert.deepEqual([studio.masterRender, studio.youtubeUnlistedVerified, studio.audioDirection.includeBrandMark], [undefined, false, false]);
  const uploaded = { ...stage4, masterRender: { ...stage4.masterRender!, source: 'external-upload' as const } };
  const kept = setBrandMark(uploaded, false);
  assert.equal(kept.masterRender, uploaded.masterRender);
  assert.equal(kept.youtubeUnlistedVerified, true);
});

test('lostUploadedMaster names the active upload only when the run records no master', () => {
  const run = readyRun();
  const lost = { ...run, stage4: { ...run.stage4!, masterRender: undefined } };
  const version = (over: object) => ({ kind: 'master', status: 'active', provider: 'external-upload', version: 2, downloadUrl: '/x', ...over });
  const prov = (over: object) => ({ topicId: run.topicId, versions: [version(over)] }) as unknown as TopicProvenance;
  assert.equal(lostUploadedMaster(lost, prov({}))?.version, 2);
  assert.equal(lostUploadedMaster(run, prov({})), null);
  assert.equal(lostUploadedMaster(lost, prov({ status: 'superseded' })), null);
  assert.equal(lostUploadedMaster(lost, prov({ provider: 'studio-render' })), null);
  assert.equal(lostUploadedMaster(lost, null), null);
});
