import { JOB_RECOVERY_LOCK } from '../db/locks';
import type { Sql } from '../db/pool';
import { getLogger } from '../logger';
import { newCorrelationId, runWithContext } from '../requestContext';
import {
  cancelBlockedDependents, expiredLeases, failJob, finishCancelRequestedQueued, releaseOrphanIdempotencyKeys, requeueJob,
  type JobFailureFields, type JobRecord,
} from './repository';
import type { JobHandler, JobHandlerRegistry, RecoveryDecision } from './types';

// Submissions under these scopes are database-only and finish in well under a second (04-16/04-17 give them a 30 s
// idempotency lock), so an in-progress row older than the lease belongs to a dead process.
export const JOB_IDEMPOTENCY_SCOPES = ['jobs.submit', 'jobs.generate-video', 'jobs.retry', 'mcp.render_master_mp4', 'mcp.synthesize_voiceover', 'mcp.generate_scene_clip', 'mcp.generate_video'] as const;

const DEFAULT_MAX_RECOVERIES = 2;

const PROVIDER_LABELS: Record<string, string> = { runway: 'Runway', higgsfield: 'Higgsfield', fal: 'fal.ai', openart: 'OpenArt', veo: 'Veo', omni: 'Google Omni', gemini: 'Gemini', elevenlabs: 'ElevenLabs', deepgram: 'Deepgram' };

export function providerDisplayName(provider: string | null): string {
  return (provider && PROVIDER_LABELS[provider.toLowerCase()]) || 'The provider';
}

/** A provider task id means the provider still has the work, so poll it; unpaid work is safe to rerun; paid work that may have started is never resubmitted. */
export function defaultRecoveryDecision(job: JobRecord): RecoveryDecision {
  if (job.providerTaskId) return 'resume';
  if (!job.paid) return 'rerun';
  if (job.spentAt === null && (job.step === 'queued' || job.step === 'waiting_dependency')) return 'rerun';
  return 'interrupt';
}

export function recoveryDecisionFor(handler: JobHandler | undefined, job: JobRecord): RecoveryDecision {
  return handler?.recover?.(job) ?? defaultRecoveryDecision(job);
}

/** WR-09: the job was running every time its instance died, so restarting it again could crash-loop the studio. */
export function recoveryLimitFailure(job: JobRecord): JobFailureFields {
  const deaths = job.recoveryCount + 1;
  return {
    code: 'RECOVERY_LIMIT',
    message: `The studio stopped ${deaths} times while this job was running, so it was not restarted again. Check the server log before retrying it.`,
    status: null,
    retryable: false,
    correlationId: null,
  };
}

export function interruptedFailure(job: JobRecord, correlationId: string | null = null): JobFailureFields {
  return {
    code: 'INTERRUPTED',
    message: `The studio restarted while ${providerDisplayName(job.provider)} was working on this job. It may or may not have started, so it was not resubmitted.`,
    status: null,
    retryable: false,
    correlationId,
  };
}

/**
 * Applies the restart rules to every running job whose lease has lapsed. Runs at boot and then periodically from each
 * worker (JOB_RECOVERY_INTERVAL_SECONDS), so a restart faster than the lease, or a lost outcome write, still heals once
 * the lease lapses. Only expired leases are touched (every write is fenced on `locked_until < now()`), and
 * `excludeIds` lets a worker skip jobs it is itself still running, so a live job is never disturbed.
 */
/** The terminal failure for a job whose cancel request is applied by recovery or shutdown rather than the heartbeat. */
export function cancelledFailure(job: JobRecord, correlationId: string | null = null): JobFailureFields {
  return { code: 'CANCELLED', message: `Cancelled by ${job.cancelRequestedBy ?? 'a user'}.`, status: null, retryable: false, correlationId };
}

/**
 * Best-effort provider cancellation for accepted tasks of jobs that were just cancelled (D-11). Never throws. Each
 * runs in its job's account workspace, like the job itself, since recovery has no request context of its own.
 */
export async function cancelProviderTasks(handlers: JobHandlerRegistry, jobs: readonly JobRecord[]): Promise<void> {
  for (const job of jobs) {
    if (!job.providerTaskId) continue;
    const context = { correlationId: newCorrelationId(), user: 'Job recovery', userId: job.createdBy, role: 'service', workspaceId: job.workspaceId };
    await runWithContext(context, async () => handlers[job.kind]?.cancelProvider?.(job))
      .catch((err: unknown) => getLogger().warn({ err, jobId: job.id }, 'provider cancel failed'));
  }
}

export async function recoverJobs(
  sql: Sql,
  handlers: JobHandlerRegistry,
  opts: { leaseSeconds: number; maxRecoveries?: number; excludeIds?: readonly string[]; quiet?: boolean },
): Promise<{ requeued: number; interrupted: number; cancelled: number; failed: number; releasedKeys: number; skipped?: 'locked' }> {
  const maxRecoveries = opts.maxRecoveries ?? DEFAULT_MAX_RECOVERIES;
  const excluded = new Set(opts.excludeIds ?? []);
  const stopProvider: JobRecord[] = [];
  const outcome = await sql.begin(async (tx) => {
    const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${JOB_RECOVERY_LOCK}) as locked`;
    if (!locked) return null;
    let requeued = 0;
    let interrupted = 0;
    let cancelled = 0;
    let failed = 0;
    for (const job of await expiredLeases(tx)) {
      if (excluded.has(job.id)) continue;
      // A cancel request wins over the restart rules: rerunning or resuming it would leave it unclaimable (WR-01).
      if (job.cancelRequestedAt) {
        if (await failJob(tx, job.id, null, cancelledFailure(job), 'cancelled')) {
          cancelled += 1;
          stopProvider.push(job);
        }
        continue;
      }
      const decision = recoveryDecisionFor(handlers[job.kind], job);
      if (decision === 'interrupt') {
        if (await failJob(tx, job.id, null, interruptedFailure(job), 'interrupted')) interrupted += 1;
      } else if (job.recoveryCount >= maxRecoveries) {
        if (await failJob(tx, job.id, null, recoveryLimitFailure(job), 'failed')) failed += 1;
      } else if (await requeueJob(tx, job.id, null, {
        delayMs: 0, resumedAfterRestart: true, step: decision === 'resume' ? job.step : 'queued', countRecovery: true,
      })) {
        requeued += 1;
      }
    }
    for (const job of await finishCancelRequestedQueued(tx)) {
      cancelled += 1;
      stopProvider.push(job);
    }
    return { requeued, interrupted, cancelled, failed };
  });
  if (!outcome) return { requeued: 0, interrupted: 0, cancelled: 0, failed: 0, releasedKeys: 0, skipped: 'locked' };
  await cancelProviderTasks(handlers, stopProvider);
  const releasedKeys = await releaseOrphanIdempotencyKeys(sql, JOB_IDEMPOTENCY_SCOPES, opts.leaseSeconds);
  await cancelBlockedDependents(sql);
  if (!opts.quiet || outcome.requeued > 0 || outcome.interrupted > 0 || outcome.cancelled > 0 || outcome.failed > 0 || releasedKeys > 0) {
    getLogger().info({ ...outcome, releasedKeys }, 'job recovery finished');
  }
  return { ...outcome, releasedKeys };
}
