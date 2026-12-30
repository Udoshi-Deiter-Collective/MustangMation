import type { JobResult } from '../types/jobs';
import { MEASURED_QA_SCHEMA, type MasterRenderResult } from '../types/media';
import type { ApprovalNodeState, ArtifactVersionView, TopicProvenance } from '../types/provenance';
import type { ProductionRun, Stage3StoryboardOutput, Stage4ProducerOutput, StoryboardScene } from '../types/pipeline';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import { evaluateQAGate } from './qaValidator';

/** The video style chosen for this run (preferring the run-level field set in Stage 2D, falling back to legacy stage4.videoStyle). */
export function runVideoStyle(run: ProductionRun | undefined): VisualStyleSnapshot | null {
  return run?.videoStyle ?? run?.stage4?.videoStyle ?? null;
}

/** Old saved directions without a flag used the emblem. Keep their render fingerprints stable.
 * A new run has no direction yet and must opt in. */
export function showStudioEmblem(stage: Stage4ProducerOutput | undefined): boolean {
  return stage ? stage.audioDirection.includeBrandMark ?? true : false;
}

export function buildStage4FromStoryboard(
  topicCode: string,
  storyboard: Stage3StoryboardOutput,
  existing?: Stage4ProducerOutput,
): Stage4ProducerOutput {
  // An externally uploaded master was produced outside the pipeline, not rendered from the storyboard.
  // Storyboard or format edits must not discard the uploaded video, its manifest, or its measured QA report.
  if (existing?.masterRender?.source === 'external-upload') {
    return existing;
  }

  const durationSec = Number(
    Math.max(
      storyboard.scenes.reduce((max, s) => Math.max(max, s.endSec), 0),
      1,
    ).toFixed(1),
  );

  // The voiceover is a versioned server artifact; whether it still matches the
  // narration is decided by provenance, so storyboard edits must not drop it.
  const voiceover: Partial<Stage4ProducerOutput> = {};
  if (existing?.ttsGeneratedAt !== undefined) voiceover.ttsGeneratedAt = existing.ttsGeneratedAt;
  if (existing?.ttsProvider !== undefined) voiceover.ttsProvider = existing.ttsProvider;
  if (existing?.ttsMimeType !== undefined) voiceover.ttsMimeType = existing.ttsMimeType;
  if (existing?.ttsFilename !== undefined) voiceover.ttsFilename = existing.ttsFilename;
  if (existing?.ttsVersionId !== undefined) voiceover.ttsVersionId = existing.ttsVersionId;
  if (existing?.ttsFingerprint !== undefined) voiceover.ttsFingerprint = existing.ttsFingerprint;
  if (existing?.ttsAudioBase64 !== undefined) voiceover.ttsAudioBase64 = existing.ttsAudioBase64;
  if (existing?.voiceoverSkipped !== undefined) voiceover.voiceoverSkipped = existing.voiceoverSkipped;
  if (existing?.visualSource !== undefined) voiceover.visualSource = existing.visualSource;
  if (existing?.useSceneClips !== undefined) voiceover.useSceneClips = existing.useSceneClips;
  if (existing?.videoSyncAccepted !== undefined) voiceover.videoSyncAccepted = existing.videoSyncAccepted;
  if (existing?.pictureKind !== undefined) voiceover.pictureKind = existing.pictureKind;
  else if (storyboard.scenes.some(scene=>scene.pictorial || scene.panel)) {
    voiceover.pictureKind = 'illustrated';
    voiceover.visualSource = 'clips';
  }
  if (existing?.presenterImage !== undefined) voiceover.presenterImage = existing.presenterImage;
  if (existing?.videoStyle !== undefined) voiceover.videoStyle = existing.videoStyle;
  // Editor caption timings are keyed by their own basis hash and discarded by the server only when that basis moves,
  // so a storyboard edit must not drop them.
  if (existing?.captionTimings !== undefined) voiceover.captionTimings = existing.captionTimings;

  return {
    ...voiceover,
    audioDirection: existing?.audioDirection ?? {
      voicePersona: 'Conversational, curious narrator with clear pacing.',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, original claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif word-by-word highlighting power words in Mint Green or Coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: false,
    },
    youtubeUnlistedVerified: false,
    manifest: {
      asset_id: `VID_${topicCode}_V1_FINAL`,
      file_path: `VID_${topicCode}_1080x1920_30fps_master.mp4`,
      duration_sec: durationSec,
      resolution: '1080x1920',
      fps: 30,
      bitrate_mbps: 6.2,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      claim_free_audio: true,
      youtube_unlisted_verified: false,
      compliance_check: 'PASS (General educational content)',
    },
  };
}

export function recordMasterRender(stage4: Stage4ProducerOutput, result: MasterRenderResult): Stage4ProducerOutput {
  return {
    ...stage4,
    masterRender: result,
    manifest: result.report.passedAllHardChecks ? {
      ...stage4.manifest,
      file_path: result.downloadUrl,
      duration_sec: result.report.durationSec,
      bitrate_mbps: result.report.videoBitrateMbps,
    } : stage4.manifest,
  };
}

/** Forgets the master, and the unlisted check that was made on that exact file. */
export function dropMasterRender(stage4: Stage4ProducerOutput): Stage4ProducerOutput {
  return {
    ...stage4,
    masterRender: undefined,
    youtubeUnlistedVerified: false,
    manifest: { ...stage4.manifest, youtube_unlisted_verified: false },
  };
}

/**
 * Turns the corner emblem on or off. The emblem is drawn by our renderer, so a studio master no longer matches and is
 * dropped; an uploaded master never contained it and must be kept.
 */
export function setBrandMark(stage4: Stage4ProducerOutput, includeBrandMark: boolean): Stage4ProducerOutput {
  const audioDirection = { ...stage4.audioDirection, includeBrandMark };
  if (stage4.masterRender?.source === 'external-upload') return { ...stage4, audioDirection };
  return dropMasterRender({ ...stage4, audioDirection });
}

export type VoiceoverTake = Extract<JobResult, { kind: 'tts' }>;

/**
 * Records a finished voiceover take. The cached preview audio belongs to the previous take, so it is dropped: until
 * the new take's bytes arrive, preview, WAV download and WebM export fall back to the new take's download URL instead
 * of playing the old audio under the new metadata (P3 WR-05).
 */
export function recordVoiceoverTake(stage4: Stage4ProducerOutput, take: VoiceoverTake): Stage4ProducerOutput {
  const { ttsAudioBase64: _previousTakeAudio, ...rest } = stage4;
  return {
    ...rest,
    ttsGeneratedAt: take.generatedAt,
    ttsProvider: take.provider,
    ttsMimeType: take.mimeType,
    ttsFilename: take.filename,
    ttsVersionId: take.artifactVersionId,
    ttsFingerprint: take.fingerprint,
  };
}

/** Caches a take's audio only while that take is still the current one; a late fetch for an older take is ignored. */
export function attachVoiceoverAudio(stage4: Stage4ProducerOutput, versionId: number, audioBase64: string): Stage4ProducerOutput {
  return stage4.ttsVersionId === versionId ? { ...stage4, ttsAudioBase64: audioBase64 } : stage4;
}

export function buildStage4ForExternalUpload(
  topicCode: string,
  result: MasterRenderResult,
  existing?: Stage4ProducerOutput,
): Stage4ProducerOutput {
  const base: Stage4ProducerOutput = existing ?? {
    audioDirection: {
      voicePersona: 'External video upload (produced outside Verio pipeline).',
      voiceName: 'Kore',
      musicBedDescription: 'Embedded in uploaded master.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Embedded in uploaded master.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: false,
    },
    youtubeUnlistedVerified: false,
    manifest: {
      asset_id: `VID_${topicCode}_EXT_FINAL`,
      file_path: result.downloadUrl,
      duration_sec: result.report.durationSec,
      resolution: '1080x1920',
      fps: Math.round(result.report.fps || 30),
      bitrate_mbps: result.report.videoBitrateMbps,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      claim_free_audio: true,
      youtube_unlisted_verified: false,
      compliance_check: 'External upload — verify copyright claims and captions before publishing',
    },
  };

  return {
    ...base,
    youtubeUnlistedVerified: false,
    masterRender: result,
    manifest: {
      ...base.manifest,
      file_path: result.downloadUrl,
      duration_sec: result.report.durationSec,
      fps: Math.round(result.report.fps || 30),
      bitrate_mbps: result.report.videoBitrateMbps,
      youtube_unlisted_verified: false,
    },
  };
}

export function isExternalRun(run: ProductionRun | undefined): boolean {
  return Boolean(
    run?.origin === 'external' || run?.stage4?.masterRender?.source === 'external-upload',
  );
}

/**
 * The active uploaded master when the run no longer records any master, or null. Earlier versions of the studio dropped
 * the run's record on a storyboard edit while the file and its version stayed; Re-run QA on the server puts it back.
 */
export function lostUploadedMaster(
  run: ProductionRun | undefined,
  provenance: TopicProvenance | null | undefined,
): ArtifactVersionView | null {
  if (!run || run.stage4?.masterRender || provenance?.topicId !== run.topicId) return null;
  return provenance.versions.find(
    (v) => v.kind === 'master' && v.status === 'active' && v.provider === 'external-upload',
  ) ?? null;
}

/** How far the storyboard may differ from an uploaded master and still describe its shots. */
const SCENE_TIMING_TOLERANCE_SEC = 0.5;

/**
 * The uploaded master as a still at `atSec`, or null when the storyboard should be drawn instead. An uploaded video
 * never came from our renderer, so drawing its storyboard template would show a picture that is not in the video.
 * Pass `scenes` for per-scene stills: they are used only when the storyboard's length matches the uploaded file.
 * When `stage4.masterRender` is missing, falls back to the active external-upload master in `provenance.versions`.
 */
export function externalMasterStillUrl(
  run: ProductionRun | undefined,
  atSec: number,
  scenes?: readonly StoryboardScene[],
  provenance?: TopicProvenance | null,
): string | null {
  const master = run?.stage4?.masterRender;
  if (master?.source === 'external-upload' && master.downloadUrl) {
    if (scenes) {
      const end = scenes.reduce((max, scene) => Math.max(max, scene.endSec), 0);
      if (Math.abs(end - master.report.durationSec) > SCENE_TIMING_TOLERANCE_SEC) return null;
    }
    return `${master.downloadUrl}#t=${Math.max(0, atSec).toFixed(2)}`;
  }
  const activeExternal = provenance?.versions.find(
    (v) =>
      v.kind === 'master' &&
      v.status === 'active' &&
      v.provider === 'external-upload' &&
      Boolean(v.downloadUrl),
  );
  if (activeExternal?.downloadUrl) {
    return `${activeExternal.downloadUrl}#t=${Math.max(0, atSec).toFixed(2)}`;
  }
  return null;
}

export const MASTER_QA_NOT_MEASURED =
  'This master was checked before measured QA. Use Re-run QA in Stage 4, then publish.';
export const MASTER_QA_REMEASURE = 'Use Re-run QA in Stage 4 to measure this master.';
export const MASTER_FILE_QA_FAILED = 'Render a master MP4 that passes every file check.';
export const EXTERNAL_FILE_QA_FAILED = 'Upload a master that passes every file check.';

/** True only for a master whose report came from the measured QA engine; legacy reports fail closed (D-18). */
export function isMeasuredMaster(run: ProductionRun | undefined): boolean {
  return run?.stage4?.masterRender?.report.qaSchema === MEASURED_QA_SCHEMA;
}

export function canRecordPublication(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null },
): boolean {
  if (opts?.masterCurrent === false) return false;
  if (!isMeasuredMaster(run)) return false;
  if (isExternalRun(run)) {
    return Boolean(
      run?.stage4?.masterRender?.downloadUrl &&
        run.stage4.masterRender.report.passedAllHardChecks,
    );
  }
  return Boolean(run?.stage3?.verificationStatus === 'approved' &&
    run.stage4?.masterRender?.report.passedAllHardChecks &&
    evaluateQAGate(run, banList).readyToPublish);
}

export function invalidateDownstreamApproval(run: ProductionRun, topicCode: string): ProductionRun {
  const storyboard = run.stage3;
  if (!storyboard) return run;
  return {
    ...run,
    stage3: { ...storyboard, verificationStatus: 'draft' },
    stage4: buildStage4FromStoryboard(topicCode, storyboard, run.stage4),
  };
}

export const STORYBOARD_NEEDS_REAPPROVAL =
  'The storyboard changed after it was approved. Approve it again before rendering the master MP4.';
export const STORYBOARD_NOT_APPROVED = 'Approve the storyboard before rendering the master MP4.';

/**
 * Why a master render would be refused. Once this topic's approval chain is loaded, its storyboard node decides (P3
 * WR-01): the workspace status can still read "approved" after the storyboard moved on, and the server refuses then.
 */
export function renderBlocker(
  run: ProductionRun | undefined,
  opts?: { storyboardState?: ApprovalNodeState | null },
): string | null {
  const status = run?.stage3?.verificationStatus;
  if (!run?.stage3) return 'Compile and approve a storyboard in Stage 3 before rendering the master MP4.';
  // An unapproved workspace status (for example a re-opened critic flag) comes first: it needs action in Stage 3 and
  // must not depend on whether the approval chain has loaded yet.
  if (status !== 'approved') {
    return 'Approve the storyboard in Stage 3 before rendering the master MP4. Resolve or re-approve the critic flags first.';
  }
  const ledger = opts?.storyboardState ?? null;
  if (ledger === 'needs_reapproval') return STORYBOARD_NEEDS_REAPPROVAL;
  if (ledger !== null && ledger !== 'approved') return STORYBOARD_NOT_APPROVED;
  return null;
}

export const MASTER_NOT_CURRENT = 'Render a master MP4 from the current storyboard, narration and captions.';
export const MASTER_CHECK_PENDING = 'Checking that the master is current…';

export interface MasterPublishState {
  /** True only when provenance is loaded and the master is current, measured and passing. */
  publishable: boolean;
  /** Why publishing is blocked, for a button title; null when publishable. */
  reason: string | null;
  /** The value to pass to canRecordPublication/publicationBlockers: false while provenance is missing. */
  masterCurrent: boolean | null;
  /** Whether the master's report came from the measured QA engine. */
  qaMeasured: boolean;
}

/**
 * Fail-closed publish gate (P3 CR-02, P5 D-18) shared by Stage 5, the Catalogue and "Mark published".
 * Provenance that is still loading, failed to load, or belongs to another topic never lets a master through. Publishing
 * also needs a measured, passing master. Uploaded masters carry no input provenance, so for them the server checks that
 * the file is the active upload; the measured-QA rule still applies. The server enforces the same rules on every publish route; this only keeps the buttons honest.
 */
export function masterPublishState(
  run: ProductionRun | undefined,
  topicId: number,
  provenance: TopicProvenance | null | undefined,
): MasterPublishState {
  const qaMeasured = isMeasuredMaster(run);
  const shown = provenance && provenance.topicId === topicId ? provenance : null;
  if (shown === null) {
    return { publishable: false, reason: MASTER_CHECK_PENDING, masterCurrent: false, qaMeasured };
  }
  const blocked = (reason: string): MasterPublishState => ({
    publishable: false, reason, masterCurrent: shown.masterCurrent, qaMeasured,
  });
  if (shown.masterCurrent !== true && !isExternalRun(run)) return blocked(MASTER_NOT_CURRENT);
  const report = run?.stage4?.masterRender?.report;
  if (!report || !report.passedAllHardChecks) {
    return blocked(isExternalRun(run) ? EXTERNAL_FILE_QA_FAILED : MASTER_FILE_QA_FAILED);
  }
  if (!qaMeasured) return blocked(MASTER_QA_NOT_MEASURED);
  return { publishable: true, reason: null, masterCurrent: shown.masterCurrent, qaMeasured };
}

export function publicationBlockers(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null },
): string[] {
  const blockers: string[] = [];
  const master = run?.stage4?.masterRender;
  const external = isExternalRun(run);
  if (!external && run?.stage3?.verificationStatus !== 'approved') blockers.push('Approve the storyboard in Stage 3.');
  const filePasses = Boolean(master && (!external || master.downloadUrl) && master.report.passedAllHardChecks);
  if (!filePasses) blockers.push(external ? EXTERNAL_FILE_QA_FAILED : MASTER_FILE_QA_FAILED);
  else if (!isMeasuredMaster(run)) blockers.push(MASTER_QA_REMEASURE);
  if (opts?.masterCurrent === false) blockers.push(MASTER_NOT_CURRENT);
  if (!external && run) {
    for (const check of evaluateQAGate(run, banList).checks) {
      if (check.severity === 'hard' && !check.passed && !blockers.includes(check.label)) blockers.push(check.label);
    }
  }
  return blockers;
}
