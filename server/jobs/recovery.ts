import { JOB_RECOVERY_LOCK } from '../db/locks';
import type { Sql } from '../db/pool';
import { getLogger } from '../logger';
import { cancelBlockedDependents, expiredLeases, failJob, releaseOrphanIdempotencyKeys, requeueJob, type JobFailureFields, type JobRecord } from './repository';
import type { JobHandler, JobHandlerRegistry, RecoveryDecision } from './types';

// Submissions under these scopes are database-only and finish in well under a second (04-16/04-17 give them a 30 s
// idempotency lock), so an in-progress row older than the lease belongs to a dead process.
export const JOB_IDEMPOTENCY_SCOPES = ['jobs.submit', 'jobs.retry', 'mcp.render_master_mp4', 'mcp.synthesize_voiceover', 'mcp.generate_scene_clip'] as const;

const PROVIDER_LABELS: Record<string, string> = { runway: 'Runway', gemini: 'Gemini', elevenlabs: 'ElevenLabs', deepgram: 'Deepgram' };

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
export async function recoverJobs(
  sql: Sql,
  handlers: JobHandlerRegistry,
  opts: { leaseSeconds: number; excludeIds?: readonly string[]; quiet?: boolean },
): Promise<{ requeued: number; interrupted: number; releasedKeys: number; skipped?: 'locked' }> {
  const excluded = new Set(opts.excludeIds ?? []);
  const outcome = await sql.begin(async (tx) => {
    const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${JOB_RECOVERY_LOCK}) as locked`;
    if (!locked) return null;
    let requeued = 0;
    let interrupted = 0;
    for (const job of await expiredLeases(tx)) {
      if (excluded.has(job.id)) continue;
      const decision = recoveryDecisionFor(handlers[job.kind], job);
      if (decision === 'interrupt') {
        if (await failJob(tx, job.id, null, interruptedFailure(job), 'interrupted')) interrupted += 1;
      } else if (await requeueJob(tx, job.id, null, { delayMs: 0, resumedAfterRestart: true, step: decision === 'resume' ? job.step : 'queued' })) {
        requeued += 1;
      }
    }
    return { requeued, interrupted };
  });
  if (!outcome) return { requeued: 0, interrupted: 0, releasedKeys: 0, skipped: 'locked' };
  const releasedKeys = await releaseOrphanIdempotencyKeys(sql, JOB_IDEMPOTENCY_SCOPES, opts.leaseSeconds);
  await cancelBlockedDependents(sql);
  if (!opts.quiet || outcome.requeued > 0 || outcome.interrupted > 0 || releasedKeys > 0) {
    getLogger().info({ ...outcome, releasedKeys }, 'job recovery finished');
  }
  return { ...outcome, releasedKeys };
}
