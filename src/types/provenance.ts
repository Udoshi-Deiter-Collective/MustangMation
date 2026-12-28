/**
 * The approvals the studio asks for. Older ledger rows can hold 'voiceover' and 'master'; they stay as history and are
 * ignored. 'claims' rows record the optional claims check (ClaimsCheckView), which approves nothing.
 */
export type ApprovalStage = 'storyboard';
export const APPROVAL_STAGES: readonly ApprovalStage[] = ['storyboard'];
export type LedgerStage = ApprovalStage | 'claims';
export type ApprovalNodeState = 'approved' | 'needs_reapproval' | 'not_approved';

export interface ApprovalNode {
  stage: ApprovalStage;
  state: ApprovalNodeState;
  currentRevision: string | null;
  approvedRevision: string | null;
  approvedBy: { userId: string | null; label: string } | null;
  approvedAt: string | null;
  legacy: boolean;
  canApprove: boolean;
  blockedReason: string | null;
}

export type ArtifactKind = 'master' | 'voiceover' | 'clip' | 'video' | 'presenter_image';
export type ArtifactVersionStatus = 'pending' | 'active' | 'superseded' | 'failed' | 'cancelled' | 'purged';

export interface ArtifactVersionView {
  id: number;
  kind: ArtifactKind;
  sceneNumber: number | null;
  version: number;
  filename: string;
  downloadUrl: string | null;
  status: ArtifactVersionStatus;
  legacy: boolean;
  published: boolean;
  passedQa: boolean | null;
  createdAt: string;
  createdBy: string;
  jobId: string | null;
  fingerprint: string | null;
  storyboardRevision: string | null;
  voiceoverRevision: string | null;
  captionRevision: string | null;
  visualRevision: string | null;
  provider: string | null;
  model: string | null;
  supersededAt: string | null;
  purgedAt: string | null;
  /** Who deleted the file by hand; null when the retention policy removed it. */
  deletedBy?: string | null;
}

export interface NarrationStatus {
  activeVoiceoverVersionId: number | null;
  current: boolean;
  changedScenes: number[];
  legacy: boolean;
}

/** `current` matches the storyboard; `stale` was made from an earlier version of the scene; `preview` is silent and never used in the master. */
export interface SceneClipView {
  sceneNumber: number;
  versionId: number;
  downloadUrl: string | null;
  provider: string | null;
  state: 'current' | 'stale' | 'preview';
}

/** One generated film of the whole storyboard. `stale` was made from an earlier version of it. */
export interface VideoTakeView {
  panelKeys?: string[];
  versionId: number;
  version: number;
  downloadUrl: string | null;
  model: string | null;
  createdAt: string;
  /** The take the finished video uses. */
  selected: boolean;
  state: 'current' | 'stale';
}

export interface VisualsStatus {
  /** `video` = one generated film; `clips` = joined scene clips; `studio` = drawn graphics. */
  mode: 'video' | 'clips' | 'studio';
  clips: SceneClipView[];
  /** Newest first. */
  videoTakes: VideoTakeView[];
  /** Why the generated picture cannot be used yet. */
  blockedReason: string | null;
}

export interface ClaimWarningView {
  key: string;
  locationLabel: string;
  quote: string;
  issue: string;
  suggestion: string | null;
}

/** The optional claims check. It never blocks publishing. */
export interface ClaimsCheckView {
  /** Identifies the warnings shown; null when there are none. */
  revision: string | null;
  warnings: ClaimWarningView[];
  /** The latest review or skip, while it still covers every current warning. */
  decision: { kind: ClaimsDecision; byLabel: string; at: string } | null;
}

export type ClaimsDecision = 'reviewed' | 'skipped';

export interface TopicProvenance {
  topicId: number;
  topicCode: string;
  chain: ApprovalNode[];
  versions: ArtifactVersionView[];
  narration: NarrationStatus;
  masterCurrent: boolean | null;
  visuals?: VisualsStatus;
  claims?: ClaimsCheckView;
  revisions: {
    storyboard: string;
    storyboardApproval: string;
    narration: string;
    captions: string;
    visuals: string;
    voiceoverFingerprint: string;
  } | null;
}

export interface ApprovalRequest {
  stage: ApprovalStage;
  revision: string;
}
