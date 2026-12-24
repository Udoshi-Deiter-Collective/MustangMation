import type { JobResult } from '../types/jobs';
import type { ClaimPart } from '../types/claims';
import { MEASURED_QA_SCHEMA, type MasterRenderResult } from '../types/media';
import type { ApprovalNodeState, ApprovalStage, ArtifactVersionView, TopicProvenance } from '../types/provenance';
import type { ProductionRun, Stage3StoryboardOutput, Stage4ProducerOutput, StoryboardScene } from '../types/pipeline';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import { evaluateQAGate } from './qaValidator';

/** The video style chosen for this run (preferring the run-level field set in Stage 2D, falling back to legacy stage4.videoStyle). */
export function runVideoStyle(run: ProductionRun | undefined): VisualStyleSnapshot | null {
  return run?.videoStyle ?? run?.stage4?.videoStyle ?? null;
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
  if (existing?.videoStyle !== undefined) voiceover.videoStyle = existing.videoStyle;
  // Editor caption timings are keyed by their own basis hash and discarded by the server only when that basis moves,
  // so a storyboard edit must not drop them.
  if (existing?.captionTimings !== undefined) voiceover.captionTimings = existing.captionTimings;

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

export const CLAIMS_NOT_SIGNED_OFF =
  "Claims haven't been signed off. A named editor needs to review the sources and wording first.";
export const CLAIMS_NEED_RESIGN = 'Claims need re-sign-off.';
export const CLAIMS_STATE_UNKNOWN = 'Could not confirm sign-off status. Reload to check.';
export const MASTER_QA_NOT_MEASURED =
  'This master was checked before measured QA. Use Re-run QA in Stage 4, then publish.';
export const MASTER_QA_REMEASURE = 'Use Re-run QA in Stage 4 to measure this master.';
export const MASTER_FILE_QA_FAILED = 'Render a master MP4 that passes every file check.';
export const EXTERNAL_FILE_QA_FAILED = 'Upload a master that passes every file check.';

/** Why the claims node blocks publishing; null only when it is approved. Unknown state fails closed. */
export function claimsBlocker(claimsState: ApprovalNodeState | null | undefined): string | null {
  if (claimsState === 'approved') return null;
  if (claimsState === 'needs_reapproval') return CLAIMS_NEED_RESIGN;
  if (claimsState === 'not_approved' || claimsState === 'waiting') return CLAIMS_NOT_SIGNED_OFF;
  return CLAIMS_STATE_UNKNOWN;
}

/** The claims node's standing for this topic; null when provenance is missing, for another topic, or lacks the node. */
export function claimsStateOf(
  provenance: TopicProvenance | null | undefined,
  topicId: number,
): ApprovalNodeState | null {
  if (!provenance || provenance.topicId !== topicId) return null;
  return provenance.chain.find((node) => node.stage === 'claims')?.state ?? null;
}

/** True only for a master whose report came from the measured QA engine; legacy reports fail closed (D-18). */
export function isMeasuredMaster(run: ProductionRun | undefined): boolean {
  return run?.stage4?.masterRender?.report.qaSchema === MEASURED_QA_SCHEMA;
}

export function canRecordPublication(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null; claimsState?: ApprovalNodeState | null },
): boolean {
  if (opts?.masterCurrent === false) return false;
  if (opts?.claimsState !== 'approved') return false;
  if (!isMeasuredMaster(run)) return false;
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
  /** True only when provenance is loaded, claims are signed off, and the master is current, measured and passing. */
  publishable: boolean;
  /** Why publishing is blocked, for a button title; null when publishable. */
  reason: string | null;
  /** The value to pass to canRecordPublication/publicationBlockers: false while provenance is missing. */
  masterCurrent: boolean | null;
  /** The claims node's state; null while provenance is missing or lacks the node. Pass it on to the helpers. */
  claimsState: ApprovalNodeState | null;
  /** Whether the master's report came from the measured QA engine. */
  qaMeasured: boolean;
}

/**
 * Fail-closed publish gate (P3 CR-02, P5 D-16/D-18) shared by Stage 5, the Catalogue and "Mark published".
 * Provenance that is still loading, failed to load, or belongs to another topic never lets a master through. Publishing
 * also needs the Claims node approved and a measured, passing master. Uploaded masters carry no input provenance, so
 * for them the server checks that the file is the active upload; the claims and measured-QA rules still apply. The
 * server enforces the same rules on every publish route; this only keeps the buttons honest.
 */
export function masterPublishState(
  run: ProductionRun | undefined,
  topicId: number,
  provenance: TopicProvenance | null | undefined,
): MasterPublishState {
  const qaMeasured = isMeasuredMaster(run);
  const shown = provenance && provenance.topicId === topicId ? provenance : null;
  if (shown === null) {
    return { publishable: false, reason: MASTER_CHECK_PENDING, masterCurrent: false, claimsState: null, qaMeasured };
  }
  const claimsState = claimsStateOf(shown, topicId);
  const blocked = (reason: string): MasterPublishState => ({
    publishable: false, reason, masterCurrent: shown.masterCurrent, claimsState, qaMeasured,
  });
  const claims = claimsBlocker(claimsState);
  if (claims !== null) return blocked(claims);
  if (shown.masterCurrent !== true && !isExternalRun(run)) return blocked(MASTER_NOT_CURRENT);
  const report = run?.stage4?.masterRender?.report;
  if (!report || !report.passedAllHardChecks) {
    return blocked(isExternalRun(run) ? EXTERNAL_FILE_QA_FAILED : MASTER_FILE_QA_FAILED);
  }
  if (!qaMeasured) return blocked(MASTER_QA_NOT_MEASURED);
  return { publishable: true, reason: null, masterCurrent: shown.masterCurrent, claimsState, qaMeasured };
}

export function publicationBlockers(
  run: ProductionRun | undefined,
  banList: string[],
  opts?: { masterCurrent?: boolean | null; claimsState?: ApprovalNodeState | null },
): string[] {
  const blockers: string[] = [];
  const master = run?.stage4?.masterRender;
  const external = isExternalRun(run);
  if (!external && run?.stage3?.verificationStatus !== 'approved') blockers.push('Approve the storyboard in Stage 3.');
  const filePasses = Boolean(master && (!external || master.downloadUrl) && master.report.passedAllHardChecks);
  if (!filePasses) blockers.push(external ? EXTERNAL_FILE_QA_FAILED : MASTER_FILE_QA_FAILED);
  else if (!isMeasuredMaster(run)) blockers.push(MASTER_QA_REMEASURE);
  if (external && !run?.stage4?.youtubeUnlistedVerified) blockers.push('YouTube Unlisted Copyright Pre-Check');
  if (opts?.masterCurrent === false) blockers.push(MASTER_NOT_CURRENT);
  const claims = claimsBlocker(opts?.claimsState);
  if (claims !== null) blockers.push(claims);
  if (!external && run) {
    for (const check of evaluateQAGate(run, banList).checks) {
      if (check.severity === 'hard' && !check.passed && !blockers.includes(check.label)) blockers.push(check.label);
    }
  }
  return blockers;
}

export type InvalidationCause = 'narration' | 'captions' | 'visuals' | 'storyboard';

function labelsKey(labels: Record<string, string | undefined> | undefined): string {
  return JSON.stringify(Object.entries(labels ?? {}).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
}

const CAUSE_RANK: Record<InvalidationCause, number> = { visuals: 1, captions: 2, narration: 3, storyboard: 4 };

/**
 * Which approvals an edit resets (D-14, D-07). Narration resets voiceover, claims and master; on-screen text (kinetic
 * text, graphic labels) resets claims and master; visuals and timing-only edits reset only the master and never the
 * claims. A changed scene count resets everything. Only approvals that currently stand are listed; null means nothing
 * worth announcing.
 */
export function describeInvalidation(
  before: Stage3StoryboardOutput,
  after: Stage3StoryboardOutput,
  provenance: TopicProvenance | null,
): { reset: ApprovalStage[]; cause: InvalidationCause } | null {
  let rank = 0;
  const raise = (next: InvalidationCause): void => {
    rank = Math.max(rank, CAUSE_RANK[next]);
  };
  const prev = new Map(before.scenes.map((s) => [s.sceneNumber, s]));
  if (before.scenes.length !== after.scenes.length) raise('storyboard');
  for (const scene of after.scenes) {
    const old = prev.get(scene.sceneNumber);
    if (!old) { raise('storyboard'); continue; }
    if (old.voiceover !== scene.voiceover) raise('narration');
    if (old.kineticText !== scene.kineticText || labelsKey(old.graphicLabels) !== labelsKey(scene.graphicLabels)) {
      raise('captions');
    }
    if (
      old.visualAction !== scene.visualAction || old.visualTemplate !== scene.visualTemplate ||
      old.assetPrompt !== scene.assetPrompt || old.hasFace !== scene.hasFace
    ) raise('visuals');
  }
  const cause = (Object.keys(CAUSE_RANK) as InvalidationCause[]).find((c) => CAUSE_RANK[c] === rank);
  if (cause === undefined) return null;
  const downstream: Record<InvalidationCause, ApprovalStage[]> = {
    narration: ['voiceover', 'claims', 'master'],
    captions: ['claims', 'master'],
    visuals: ['master'],
    storyboard: ['storyboard', 'voiceover', 'claims', 'master'],
  };
  const standing = new Set(provenance?.chain.filter((n) => n.state === 'approved').map((n) => n.stage));
  const reset = downstream[cause].filter((stage) => standing.has(stage));
  return reset.length === 0 ? null : { reset, cause };
}

const CLAIMS_RESET_NOTICES: Record<ClaimPart, string> = {
  script: 'Script text changed. Claims need re-sign-off. The storyboard and voiceover approvals are handled separately.',
  research: 'Research sources changed. Claims need re-sign-off.',
  package: 'Publish copy changed. Claims need re-sign-off.',
  labels: 'On-screen labels changed. Claims need re-sign-off.',
};

/** The notice shown when editing a claim-bearing part; null when no claims sign-off currently stands to be reset. */
export function claimsResetNotice(provenance: TopicProvenance | null | undefined, part: ClaimPart): string | null {
  const standing = provenance?.chain.find((node) => node.stage === 'claims')?.state === 'approved';
  return standing ? CLAIMS_RESET_NOTICES[part] : null;
}
