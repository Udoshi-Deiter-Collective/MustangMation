/**
 * Job handler contract.
 *
 * Handlers must delete partial files and mark their pending artifact version `failed` or `cancelled` before
 * rethrowing; must pass `ctx.signal` to every provider call and child process; must call `ctx.markSpent()` (or rely on
 * the existing `markIdempotencySpent()` calls, which the runtime observes) right after any paid call returns; and must
 * call `ctx.assertOwned()` immediately before activating a version or writing the run.
 */
import type { Logger } from 'pino';
import type { JobKind, JobStepId } from '../../src/types/jobs';
import type { VideoModelId } from '../../src/utils/wholeVideo';
import type { Sql } from '../db/pool';
import type { JobRecord } from './repository';

export interface JobPrincipal {
  userId: string | null;
  label: string;
  role: 'admin' | 'editor' | 'service';
  via: 'ui' | 'mcp' | 'api' | 'adoption';
}

/** What a handler derives from the request and current workspace before a job row exists (validation happens here, so bad input never queues). */
export interface PreparedJob {
  topicId: number;
  topicCode: string;
  sceneNumber: number | null;
  fingerprintInputs: unknown;
  serialKey: string;
  paid: boolean;
  provider: string | null;
  params: Record<string, unknown>;
  steps: JobStepId[];
}

export interface JobSubmitInput {
  kind: JobKind;
  topicId: number;
  sceneNumber?: number;
  prompt?: string;
  model?: VideoModelId;
  voice?: string;
  force?: boolean;
  then?: 'render';
}

/**
 * Set on a job that waits for another one and whose inputs are the other's result: a picture is timed to the voiceover,
 * a master shows the picture. The runtime fixes the real inputs when the job starts, and refuses above the price limit.
 */
export interface DeferredInputs {
  /** The most this step may cost; null when only the provider knows its price. */
  maxUsd: number | null;
  /** Buy again even when an earlier result still fits. */
  fresh: boolean;
}

export interface JobContext {
  job: JobRecord;
  signal: AbortSignal;
  sql: Sql;
  dataDir: string | undefined;
  log: Logger;
  setStep(step: JobStepId): Promise<void>;
  /** Throttled to one write per second; only render encoding calls it (D-10). */
  setProgress(pct: number): void;
  /** Persists the task id and spent_at before anything else happens. */
  setProviderTask(provider: string, taskId: string): Promise<void>;
  /** Records what was uploaded to the provider, before the paid request that uses it. Throws LeaseLostError when another instance holds the job. */
  setProviderUploads(urls: string[]): Promise<void>;
  clearProviderUploads(): Promise<void>;
  markSpent(): Promise<void>;
  /** Throws LeaseLostError when another instance holds the job. */
  assertOwned(): Promise<void>;
}

export interface JobHandlerResult {
  result: Record<string, unknown>;
  artifactVersionId: number | null;
}

export type RecoveryDecision = 'rerun' | 'resume' | 'interrupt';

export interface JobHandler {
  kind: JobKind;
  prepare(input: JobSubmitInput, principal: JobPrincipal): Promise<PreparedJob>;
  /** True when a succeeded job's result is still usable (its artifact exists and is not purged), so a resubmission returns it (D-05). */
  reuseSucceeded(job: JobRecord): Promise<boolean>;
  run(ctx: JobContext): Promise<JobHandlerResult>;
  /** For a deferred job: the result that is already current, so nothing is made or bought. */
  currentResult?(job: JobRecord): Promise<JobHandlerResult | null>;
  /** The estimated price of a prepared job; null when only the provider knows. */
  estimateUsd?(prepared: PreparedJob): number | null;
  recover?(job: JobRecord): RecoveryDecision;
  /** True when picking up this job's stored provider task would pay for more work, so a retry has to be confirmed first. */
  chargesOnResume?(job: JobRecord): boolean;
  /** Best-effort provider cancellation for an accepted task (Runway DELETE). Never throws. */
  cancelProvider?(job: JobRecord): Promise<void>;
}

export type JobHandlerRegistry = Partial<Record<JobKind, JobHandler>>;

export class LeaseLostError extends Error {
  constructor() {
    super('This job is now owned by another studio instance.');
    this.name = 'LeaseLostError';
  }
}
