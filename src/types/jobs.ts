import type { MasterRenderResult, SceneClip } from './media';
import type { VideoModelId } from '../utils/wholeVideo';
import type { AudioDirection } from './pipeline';

/** `video` is one generated film for the whole storyboard; `scene_clip` is one scene. */
export type JobKind = 'render' | 'tts' | 'scene_clip' | 'video';
export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export const TERMINAL_JOB_STATES: readonly JobState[] = ['succeeded', 'failed', 'cancelled', 'interrupted'];
export type JobStepId =
  | 'waiting_dependency'
  | 'queued'
  | 'narration'
  | 'captions'
  | 'encoding'
  | 'qa_checks'
  | 'synthesizing'
  | 'fitting'
  | 'saving'
  | 'submitted'
  | 'processing'
  | 'downloading';
export const JOB_STEPS: Record<JobKind, readonly JobStepId[]> = {
  render: ['queued', 'narration', 'captions', 'encoding', 'qa_checks'],
  tts: ['queued', 'synthesizing', 'fitting', 'saving'],
  scene_clip: ['queued', 'submitted', 'processing', 'downloading'],
  video: ['queued', 'submitted', 'processing', 'downloading'],
};

export interface JobError {
  code: string;
  message: string;
  status: number | null;
  retryable: boolean;
  correlationId: string | null;
  attempts: number;
}

export type JobResult =
  | { kind: 'render'; master: MasterRenderResult; artifactVersionId: number }
  | {
      kind: 'tts';
      filename: string;
      downloadUrl: string;
      generatedAt: string;
      provider: 'studio' | 'gemini' | 'elevenlabs';
      mimeType: string;
      fingerprint: string;
      durationSec: number | null;
      artifactVersionId: number;
    }
  | { kind: 'scene_clip'; clip: SceneClip; artifactVersionId: number }
  | { kind: 'video'; downloadUrl: string; model: string; durationSec: number; artifactVersionId: number };

export interface JobView {
  id: string;
  kind: JobKind;
  topicId: number;
  topicCode: string;
  sceneNumber: number | null;
  state: JobState;
  step: JobStepId;
  steps: JobStepId[];
  progressPct: number | null;
  queuePosition: number | null;
  attempt: number;
  maxAttempts: number;
  provider: string | null;
  paid: boolean;
  providerAccepted: boolean;
  forced: boolean;
  chainId?: string;
  dependsOn: string | null;
  resumedAfterRestart: boolean;
  cancelRequested: boolean;
  canCancel: boolean;
  createdBy: { userId: string | null; label: string };
  /** Who requested cancellation; null when nobody did. */
  cancelledBy: { userId: string | null; label: string } | null;
  createdVia: 'ui' | 'mcp' | 'api' | 'adoption';
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  params: { durationSec?: number; voice?: string; prompt?: string };
  result: JobResult | null;
  error: JobError | null;
  artifactVersionId: number | null;
}

export interface JobSubmitRequest {
  kind: JobKind;
  topicId: number;
  sceneNumber?: number;
  prompt?: string;
  /** `video` only; the server picks one that fits when it is left out. */
  model?: VideoModelId;
  voice?: AudioDirection['voiceName'];
  force?: boolean;
  then?: 'render';
}
export interface JobSubmitResponse {
  job: JobView;
  deduplicated: 'running' | 'succeeded' | null;
  chained: JobView | null;
}
export interface JobListResponse {
  active: JobView[];
  recent: JobView[];
  olderCursor: string | null;
}
export interface JobRetryRequest {
  confirmPaid?: boolean;
}
/** Error codes the job API returns (body `code`). */
export type JobErrorCode =
  | 'NARRATION_STALE'
  | 'RUN_CHANGED'
  | 'JOB_NOT_FOUND'
  | 'JOB_CANCEL_FORBIDDEN'
  | 'JOB_ALREADY_FINISHED'
  | 'JOB_RETRY_CONFIRM_REQUIRED'
  | 'JOB_NOT_RETRYABLE'
  | 'DEPENDENCY_FAILED'
  | 'INTERRUPTED'
  | 'CANCELLED'
  | 'TIMED_OUT'
  | 'VALIDATION'
  | 'PROVIDER_FAILED'
  | 'LOCAL_FAILED';
