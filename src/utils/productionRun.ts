import type { JobResult } from '../types/jobs';
import type { MasterRenderResult } from '../types/media';
import type { ApprovalNodeState, ApprovalStage, TopicProvenance } from '../types/provenance';
import type { ProductionRun, Stage3StoryboardOutput, Stage4ProducerOutput } from '../types/pipeline';
import { evaluateQAGate } from './qaValidator';

export function buildStage4FromStoryboard(
  topicCode: string,
  storyboard: Stage3StoryboardOutput,
  existing?: Stage4ProducerOutput,
): Stage4ProducerOutput {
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

  return {
    ...voiceover,
    audioDirection: existing?.audioDirection ?? {
      voicePersona:
        'Conversational, sharp, 24-year-old gender-neutral narrator (a curious peer, not a lecturing professor).',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, original claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif word-by-word highlighting power words in Mint Green or Coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: true,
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
      loop_seamless: true,
      claim_free_audio: true,
      youtube_unlisted_verified: false,
      compliance_check: 'PASS (Educational only; no personalized financial advice)',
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
      voicePersona: 'External video upload (produced outside MustangMation pipeline).',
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
      loop_seamless: true,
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

export function canRecordPublication(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null },
): boolean {
  if (opts?.masterCurrent === false) return false;
  if (isExternalRun(run)) {
    return Boolean(
      run?.stage4?.masterRender?.downloadUrl &&
        run.stage4.masterRender.report.passedAllHardChecks &&
        run.stage4.youtubeUnlistedVerified,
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
  'The storyboard changed after it was approved. Re-approve it under Approvals before rendering the master MP4.';
export const STORYBOARD_NOT_APPROVED = 'Approve the storyboard under Approvals before rendering the master MP4.';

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
  /** True only when this topic's provenance is loaded and its master is current (or the run is an upload). */
  publishable: boolean;
  /** Why publishing is blocked, for a button title; null when publishable. */
  reason: string | null;
  /** The value to pass to canRecordPublication/publicationBlockers: false while provenance is missing. */
  masterCurrent: boolean | null;
}

/**
 * Fail-closed publish gate (P3 CR-02) shared by Stage 5, the Catalogue and "Mark published". Provenance that is still
 * loading, failed to load, or belongs to another topic never lets a master through. Uploaded masters carry no input
 * provenance, so for them the server checks that the file is the active upload. The server enforces the same rule on
 * every publish route; this only keeps the buttons honest.
 */
export function masterPublishState(
  run: ProductionRun | undefined,
  topicId: number,
  provenance: TopicProvenance | null | undefined,
): MasterPublishState {
  const shown = provenance && provenance.topicId === topicId ? provenance : null;
  if (shown === null) return { publishable: false, reason: MASTER_CHECK_PENDING, masterCurrent: false };
  if (shown.masterCurrent === true || isExternalRun(run)) {
    return { publishable: true, reason: null, masterCurrent: shown.masterCurrent };
  }
  return { publishable: false, reason: MASTER_NOT_CURRENT, masterCurrent: shown.masterCurrent };
}

export function publicationBlockers(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null },
): string[] {
  const blockers: string[] = [];
  const master = run?.stage4?.masterRender;
  if (isExternalRun(run)) {
    if (!master?.downloadUrl || !master.report.passedAllHardChecks) {
      blockers.push('Upload a master that passes all six file checks.');
    }
    if (!run?.stage4?.youtubeUnlistedVerified) blockers.push('YouTube Unlisted Copyright Pre-Check');
    if (opts?.masterCurrent === false) blockers.push(MASTER_NOT_CURRENT);
    return blockers;
  }
  if (run?.stage3?.verificationStatus !== 'approved') blockers.push('Approve the storyboard in Stage 3.');
  if (!master?.report.passedAllHardChecks) blockers.push('Render a master MP4 that passes all six file checks.');
  if (opts?.masterCurrent === false) blockers.push(MASTER_NOT_CURRENT);
  if (run) {
    for (const check of evaluateQAGate(run, banList).checks) {
      if (check.severity === 'hard' && !check.passed && !blockers.includes(check.label)) blockers.push(check.label);
    }
  }
  return blockers;
}

export type InvalidationCause = 'narration' | 'captions' | 'visuals' | 'storyboard';

/**
 * Which approvals an edit resets (D-14). Narration resets voiceover and master, captions and visuals reset only the
 * master. Only approvals that currently stand are listed; null means nothing worth announcing.
 */
export function describeInvalidation(
  before: Stage3StoryboardOutput,
  after: Stage3StoryboardOutput,
  provenance: TopicProvenance | null,
): { reset: ApprovalStage[]; cause: InvalidationCause } | null {
  let cause: InvalidationCause | null = null;
  const prev = new Map(before.scenes.map((s) => [s.sceneNumber, s]));
  if (before.scenes.length !== after.scenes.length) cause = 'storyboard';
  for (const scene of after.scenes) {
    const old = prev.get(scene.sceneNumber);
    if (!old) { cause = 'storyboard'; break; }
    if (old.voiceover !== scene.voiceover) { cause = 'narration'; break; }
    if (old.kineticText !== scene.kineticText && cause !== 'storyboard') cause = 'captions';
    else if (
      cause === null &&
      (old.visualAction !== scene.visualAction || old.visualTemplate !== scene.visualTemplate ||
        old.assetPrompt !== scene.assetPrompt || old.hasFace !== scene.hasFace)
    ) cause = 'visuals';
  }
  if (cause === null) return null;
  const downstream: Record<InvalidationCause, ApprovalStage[]> = {
    narration: ['voiceover', 'master'],
    captions: ['master'],
    visuals: ['master'],
    storyboard: ['storyboard', 'voiceover', 'master'],
  };
  const standing = new Set(provenance?.chain.filter((n) => n.state === 'approved').map((n) => n.stage));
  const reset = downstream[cause].filter((stage) => standing.has(stage));
  return reset.length === 0 ? null : { reset, cause };
}
