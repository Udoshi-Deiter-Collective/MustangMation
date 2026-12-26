import { randomUUID } from 'node:crypto';
import type { JobKind, JobStepId } from '../../src/types/jobs';
import type { Sql } from '../db/pool';
import { runWithSpendTracking, type SpendState } from '../idempotencySpend';
import { getLogger } from '../logger';
import { newCorrelationId, runOutsideContext, runWithContext, type RequestContext } from '../requestContext';
import type { JobConfig } from './config';
import { startDeferred } from './deferred';
import { cancelledFailure, interruptedFailure, recoverJobs, recoveryDecisionFor } from './recovery';
import {
  cancelBlockedDependents, claimJobs, completeJob, failJob, getJobById, heartbeatJob, markJobSpent, recordProviderTask, recordProviderUploads, requeueJob,
  updateJobProgress, type JobRecord,
} from './repository';
import { classifyJobFailure, decideRetry } from './retryPolicy';
import { LeaseLostError, type JobContext, type JobHandler, type JobHandlerRegistry } from './types';

export interface JobRuntime {
  instanceId: string;
  start(): void;
  stop(graceMs: number): Promise<void>;
  kick(kind?: JobKind): void;
  cancelLocal(jobId: string): boolean;
  isRunningLocally(jobId: string): boolean;
  runningCount(kind?: JobKind): number;
}

type AbortReason = { type: 'cancel'; by: string | null } | { type: 'lease_lost' } | { type: 'shutdown' };

interface LocalRun {
  job: JobRecord;
  handler: JobHandler;
  spend: SpendState;
  correlationId: string;
  /** The job's account workspace context: storage paths, workspace reads and provenance writes resolve to it. */
  context: RequestContext;
  abort(reason: AbortReason): void;
  settled: boolean;
  done: Promise<void>;
}

let current: JobRuntime | null = null;
export function setCurrentJobRuntime(rt: JobRuntime | null): void {
  current = rt;
}
export function currentJobRuntime(): JobRuntime | null {
  return current;
}

const PROGRESS_THROTTLE_MS = 1000;

/**
 * The context every handler, cleanup and settle step of a job runs in. Background work has no request, so without it
 * workspaceId() would fall back to the original library and a job of another account would read that library's run
 * and write into its data directory.
 */
export function jobRequestContext(job: Pick<JobRecord, 'createdBy' | 'workspaceId'>, correlationId: string): RequestContext {
  return { correlationId, user: 'Job runner', userId: job.createdBy, role: 'service', workspaceId: job.workspaceId };
}

export function createJobRuntime(deps: { sql: Sql; handlers: JobHandlerRegistry; config: JobConfig; dataDir?: string; instanceId?: string }): JobRuntime {
  const { sql, handlers, config, dataDir } = deps;
  const instanceId = deps.instanceId ?? randomUUID();
  const kinds = (Object.keys(handlers) as JobKind[]).filter((k) => handlers[k]);
  const runs = new Map<string, LocalRun>();
  const timers = new Map<JobKind, NodeJS.Timeout>();
  const ticking = new Set<JobKind>();
  const again = new Set<JobKind>();
  // In-flight ticks, so stop() can wait for a claim that is still running before it decides what to release (WR-04).
  const inflightTicks = new Set<Promise<void>>();
  let sweepTimer: NodeJS.Timeout | null = null;
  let sweeping: Promise<void> | null = null;
  let started = false;
  let stopped = false;

  const logState = (job: JobRecord, state: string, startedAt: number, correlationId: string | null, extra: Record<string, unknown> = {}): void => {
    getLogger().info(
      { jobId: job.id, kind: job.kind, topicCode: job.topicCode, attempt: job.attempt, state, durationMs: Date.now() - startedAt, correlationId, ...extra },
      'job state',
    );
  };

  function scheduleTick(kind: JobKind, delayMs: number): void {
    if (stopped || !started) return;
    const existing = timers.get(kind);
    if (existing) clearTimeout(existing);
    // A tick is armed from inside a finishing job too; it must not inherit that job's workspace.
    const t = runOutsideContext(() => setTimeout(() => {
      const p = tick(kind);
      inflightTicks.add(p);
      void p.finally(() => inflightTicks.delete(p));
    }, delayMs));
    t.unref();
    timers.set(kind, t);
  }

  async function tick(kind: JobKind): Promise<void> {
    if (stopped) return;
    if (ticking.has(kind)) {
      again.add(kind);
      return;
    }
    ticking.add(kind);
    try {
      const free = config.concurrency[kind] - localCount(kind);
      if (free > 0) {
        const claimed = await claimJobs(sql, { instanceId, kind, limit: free, maxRunning: config.concurrency[kind], leaseSeconds: config.leaseSeconds });
        if (stopped) {
          // stop() began while this claim was in flight: hand the jobs straight back instead of starting work that
          // no shutdown path would ever abort or settle.
          for (const job of claimed) {
            await requeueJob(sql, job.id, instanceId, { delayMs: 0, step: job.step, undoClaim: true })
              .catch((err: unknown) => getLogger().error({ err, jobId: job.id }, 'returning a claim at shutdown failed; recovery will handle the lease'));
          }
          return;
        }
        for (const job of claimed) startRun(job);
      }
    } catch (err) {
      getLogger().error({ err, kind }, 'job claim failed; will retry on the next poll');
    } finally {
      ticking.delete(kind);
      const immediate = again.delete(kind);
      scheduleTick(kind, immediate ? 0 : config.pollIntervalMs);
    }
  }

  /**
   * Periodic lease recovery (CR-01): a job left `running` by a crashed instance is requeued, interrupted or cancelled
   * by the restart rules once its lease lapses, even when this process booted before that happened. Jobs this
   * instance is still running are excluded, and recovery itself only ever touches expired leases.
   */
  function scheduleSweep(): void {
    if (stopped || !started) return;
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = runOutsideContext(() => setTimeout(() => {
      sweepTimer = null;
      sweeping = sweep().finally(() => {
        sweeping = null;
        scheduleSweep();
      });
    }, config.recoveryIntervalMs));
    sweepTimer.unref();
  }

  async function sweep(): Promise<void> {
    if (stopped) return;
    try {
      const res = await recoverJobs(sql, handlers, {
        leaseSeconds: config.leaseSeconds, maxRecoveries: config.maxRecoveries, excludeIds: [...runs.keys()], quiet: true,
      });
      if (!stopped && res.requeued > 0) runtime.kick();
    } catch (err) {
      getLogger().warn({ err }, 'periodic job recovery failed; it will run again');
    }
  }

  function localCount(kind?: JobKind): number {
    let n = 0;
    for (const r of runs.values()) if (!kind || r.job.kind === kind) n += 1;
    return n;
  }

  /**
   * Applies the restart rules (rerun / resume / interrupt) to a job this instance still holds. `spent` is the in-memory
   * spend state: a paid call that returned but was not yet written must count, or the rules would rerun it (WR-03).
   */
  async function settleForShutdown(job: JobRecord, handler: JobHandler, correlationId: string, spent: boolean): Promise<void> {
    let row = (await getJobById(sql, job.id)) ?? job;
    if (spent && row.spentAt === null) {
      await markJobSpent(sql, job.id, instanceId).catch((err: unknown) => getLogger().warn({ err, jobId: job.id }, 'recording spend at shutdown failed'));
      row = { ...row, spentAt: new Date() };
    }
    // A cancel that arrived before the heartbeat noticed it wins: a requeued cancel-requested job is never claimed (WR-01).
    if (row.cancelRequestedAt) {
      if (row.providerTaskId) await handler.cancelProvider?.(row);
      await failJob(sql, job.id, instanceId, cancelledFailure(row, correlationId), 'cancelled');
      return;
    }
    const decision = recoveryDecisionFor(handler, row);
    if (decision === 'interrupt') {
      await failJob(sql, job.id, instanceId, interruptedFailure(row, correlationId), 'interrupted');
    } else {
      await requeueJob(sql, job.id, instanceId, { delayMs: 0, resumedAfterRestart: true, step: decision === 'resume' ? row.step : 'queued' });
    }
  }

  function startRun(job: JobRecord): void {
    const handler = handlers[job.kind];
    if (!handler) return;
    const ac = new AbortController();
    const correlationId = newCorrelationId();
    const spend: SpendState = {
      spent: false,
      onSpent: () => {
        persistSpend().catch((err: unknown) => getLogger().warn({ err, jobId: job.id }, 'recording job spend failed; the heartbeat retries it'));
      },
    };
    let reason: AbortReason | null = null;
    const abort = (r: AbortReason): void => {
      if (reason) return;
      reason = r;
      ac.abort(r);
    };
    const startedAt = Date.now();
    let heartbeat: NodeJS.Timeout | null = null;
    let spendWrite: Promise<void> | null = null;
    let progressTimer: NodeJS.Timeout | null = null;
    let pendingProgress: number | null = null;
    let lastProgressWrite = 0;
    let finished = false;

    /** Writes spent_at once; concurrent callers share the same write, and a failed write is retried by the next caller. */
    const persistSpend = (): Promise<void> => {
      if (!spend.spent) return Promise.resolve();
      if (!spendWrite) {
        spendWrite = markJobSpent(sql, job.id, instanceId).then(
          () => undefined,
          (err: unknown) => {
            spendWrite = null;
            throw err;
          },
        );
      }
      return spendWrite;
    };
    const flushProgress = async (): Promise<void> => {
      if (progressTimer) clearTimeout(progressTimer);
      progressTimer = null;
      if (pendingProgress === null || finished) return;
      const pct = pendingProgress;
      pendingProgress = null;
      lastProgressWrite = Date.now();
      await updateJobProgress(sql, job.id, instanceId, { progressPct: pct });
    };

    const ctx: JobContext = {
      job,
      signal: ac.signal,
      sql,
      dataDir,
      log: getLogger().child({ jobId: job.id, kind: job.kind, correlationId }),
      async setStep(step: JobStepId) {
        await flushProgress();
        await updateJobProgress(sql, job.id, instanceId, { step });
      },
      setProgress(pct: number) {
        pendingProgress = pct;
        if (progressTimer) return;
        const wait = Math.max(0, lastProgressWrite + PROGRESS_THROTTLE_MS - Date.now());
        progressTimer = setTimeout(() => {
          flushProgress().catch((err: unknown) => getLogger().warn({ err, jobId: job.id }, 'job progress write failed'));
        }, wait);
        progressTimer.unref();
      },
      async setProviderTask(provider: string, taskId: string) {
        spend.spent = true;
        // recordProviderTask writes spent_at together with the task id.
        const write = recordProviderTask(sql, job.id, instanceId, provider, taskId).then(
          () => undefined,
          (err: unknown) => {
            spendWrite = null;
            throw err;
          },
        );
        spendWrite = write;
        await write;
      },
      async setProviderUploads(urls: string[]) {
        if (await recordProviderUploads(sql, job.id, instanceId, urls)) return;
        // Paying comes next, so a run that no longer owns the job must stop here.
        abort({ type: 'lease_lost' });
        throw new LeaseLostError();
      },
      async clearProviderUploads() {
        await recordProviderUploads(sql, job.id, instanceId, null);
      },
      async markSpent() {
        spend.spent = true;
        await persistSpend();
      },
      async assertOwned() {
        const hb = await heartbeatJob(sql, job.id, instanceId, config.leaseSeconds);
        if (!hb.owned) {
          abort({ type: 'lease_lost' });
          throw new LeaseLostError();
        }
      },
    };

    const context = jobRequestContext(job, correlationId);
    const run: LocalRun = { job, handler, spend, correlationId, context, abort, settled: false, done: Promise.resolve() };

    const finalize = async (): Promise<void> => {
      finished = true;
      if (heartbeat) clearInterval(heartbeat);
      if (progressTimer) clearTimeout(progressTimer);
      runs.delete(job.id);
    };

    const handleError = async (err: unknown): Promise<void> => {
      const row = (await getJobById(sql, job.id)) ?? job;
      if (spend.spent && row.spentAt === null) await markJobSpent(sql, job.id, instanceId);
      const aborted = reason as AbortReason | null;
      if (aborted?.type === 'lease_lost' || err instanceof LeaseLostError) {
        logState(job, 'lease_lost', startedAt, correlationId);
        return;
      }
      if (aborted?.type === 'shutdown') {
        await settleForShutdown(job, handler, correlationId, spend.spent);
        logState(job, 'shutdown', startedAt, correlationId);
        return;
      }
      if (aborted?.type === 'cancel' || row.cancelRequestedAt) {
        if (row.providerTaskId) await handler.cancelProvider?.(row);
        const by = (aborted?.type === 'cancel' ? aborted.by : null) ?? row.cancelRequestedBy ?? 'a user';
        await failJob(sql, job.id, instanceId, { code: 'CANCELLED', message: `Cancelled by ${by}.`, status: null, retryable: false, correlationId }, 'cancelled');
        logState(job, 'cancelled', startedAt, correlationId);
        return;
      }
      const failure = classifyJobFailure(err);
      const spent = spend.spent || row.spentAt !== null;
      const decision = decideRetry(
        { failure, spent, attempt: row.attempt, firstAttemptAt: row.firstAttemptAt?.getTime() ?? startedAt, now: Date.now() },
        config.retry,
      );
      const fields = { code: failure.code, message: failure.message, status: failure.status, retryable: failure.retryable, correlationId };
      if (decision.retry) {
        await requeueJob(sql, job.id, instanceId, { delayMs: decision.delayMs, failure: fields });
        logState(job, 'retrying', startedAt, correlationId, { delayMs: decision.delayMs, category: failure.category });
        return;
      }
      await failJob(sql, job.id, instanceId, fields, 'failed');
      logState(job, 'failed', startedAt, correlationId, { reason: decision.reason, category: failure.category });
    };

    const execute = async (): Promise<void> => {
      logState(job, 'running', startedAt, correlationId, { prompt: typeof job.params.prompt === 'string' ? job.params.prompt.slice(0, 80) : undefined });
      heartbeat = setInterval(() => {
        void (async () => {
          try {
            const hb = await heartbeatJob(sql, job.id, instanceId, config.leaseSeconds);
            if (!hb.owned) return abort({ type: 'lease_lost' });
            await persistSpend();
            if (hb.cancelRequested) {
              const row = await getJobById(sql, job.id);
              abort({ type: 'cancel', by: row?.cancelRequestedBy ?? null });
            }
          } catch (err) {
            getLogger().warn({ err, jobId: job.id }, 'job heartbeat failed');
          }
        })();
      }, config.heartbeatSeconds * 1000);
      heartbeat.unref();
      try {
        const started = await startDeferred({ sql, instanceId, handler, job });
        const outcome = started.done ?? await runWithSpendTracking(spend, () => handler.run({ ...ctx, job: started.job }));
        await flushProgress();
        finished = true;
        if (spend.spent) await persistSpend();
        if (await completeJob(sql, job.id, instanceId, outcome)) logState(job, 'succeeded', startedAt, correlationId);
        else logState(job, 'lease_lost', startedAt, correlationId);
      } catch (err) {
        finished = true;
        try {
          if (!run.settled) await handleError(err);
        } catch (inner) {
          getLogger().error({ err: inner, jobId: job.id }, 'recording the job outcome failed; recovery will handle the lease');
        }
      } finally {
        await finalize();
        await cancelBlockedDependents(sql).catch((e: unknown) => getLogger().warn({ err: e }, 'cancelling blocked dependents failed'));
        if (!stopped) runtime.kick();
      }
    };

    // Everything the job does (handler, cleanup, cancel side effects, settling) resolves to the job's workspace.
    run.done = runWithContext(context, () => execute());
    runs.set(job.id, run);
  }

  const runtime: JobRuntime = {
    instanceId,
    start() {
      if (started) return;
      started = true;
      stopped = false;
      for (const kind of kinds) scheduleTick(kind, 0);
      scheduleSweep();
    },
    kick(kind?: JobKind) {
      for (const k of kind ? [kind] : kinds) {
        if (!handlers[k]) continue;
        if (ticking.has(k)) again.add(k);
        else scheduleTick(k, 0);
      }
    },
    async stop(graceMs: number) {
      stopped = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      if (sweepTimer) clearTimeout(sweepTimer);
      sweepTimer = null;
      if (sweeping) await sweeping;
      if (inflightTicks.size > 0) {
        let tickTimer: NodeJS.Timeout | undefined;
        const bound = new Promise<void>((resolve) => { tickTimer = setTimeout(resolve, graceMs); });
        await Promise.race([Promise.allSettled([...inflightTicks]), bound]);
        clearTimeout(tickTimer);
      }
      const active = [...runs.values()];
      for (const r of active) r.abort({ type: 'shutdown' });
      let graceTimer: NodeJS.Timeout | undefined;
      const grace = new Promise<void>((resolve) => {
        graceTimer = setTimeout(resolve, graceMs);
      });
      await Promise.race([Promise.allSettled(active.map((r) => r.done)), grace]);
      clearTimeout(graceTimer);
      // Work still inside a provider call or child process: release the lease by the same rules without waiting for it.
      for (const r of active) {
        if (!runs.has(r.job.id)) continue;
        r.settled = true;
        await runWithContext(r.context, () => settleForShutdown(r.job, r.handler, r.correlationId, r.spend.spent)).catch((err: unknown) =>
          getLogger().error({ err, jobId: r.job.id }, 'releasing a job lease at shutdown failed'),
        );
      }
    },
    cancelLocal(jobId: string) {
      const r = runs.get(jobId);
      if (!r) return false;
      r.abort({ type: 'cancel', by: null });
      return true;
    },
    isRunningLocally: (jobId: string) => runs.has(jobId),
    runningCount: (kind?: JobKind) => localCount(kind),
  };
  return runtime;
}
