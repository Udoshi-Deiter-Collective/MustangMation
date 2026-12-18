export type ApprovalStage = 'storyboard' | 'voiceover' | 'master';
/** Rendered left to right; Phase 5 inserts an editorial stage between voiceover and master (D-13). */
export const APPROVAL_STAGES: readonly ApprovalStage[] = ['storyboard', 'voiceover', 'master'];
export type ApprovalNodeState = 'approved' | 'needs_reapproval' | 'not_approved' | 'waiting';
export type ReapprovalReason =
  | { kind: 'narration_changed'; scenes: number[] }
  | { kind: 'captions_changed' }
  | { kind: 'visuals_changed' }
  | { kind: 'storyboard_changed' }
  | { kind: 'voiceover_replaced' }
  | { kind: 'master_replaced' };

export interface ApprovalNode {
  stage: ApprovalStage;
  state: ApprovalNodeState;
  currentRevision: string | null;
  approvedRevision: string | null;
  approvedBy: { userId: string | null; label: string } | null;
  approvedAt: string | null;
  legacy: boolean;
  reasons: ReapprovalReason[];
  waitingOn: ApprovalStage | null;
  canApprove: boolean;
  blockedReason: string | null;
}

export type ArtifactKind = 'master' | 'voiceover' | 'clip';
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
}

export interface NarrationStatus {
  activeVoiceoverVersionId: number | null;
  current: boolean;
  changedScenes: number[];
  legacy: boolean;
}

export interface TopicProvenance {
  topicId: number;
  topicCode: string;
  chain: ApprovalNode[];
  versions: ArtifactVersionView[];
  narration: NarrationStatus;
  masterCurrent: boolean | null;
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
  /** The voiceover or master version on screen; the server refuses with 409 when another one is current. */
  versionId?: number;
}
