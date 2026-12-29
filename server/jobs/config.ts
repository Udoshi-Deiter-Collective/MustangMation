import type { JobKind } from '../../src/types/jobs';
import { RENDER_ENGINES, type RenderEngine } from '../masterEncoder';

export type { JobKind };

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  totalCapMs: number;
}

export interface JobConfig {
  concurrency: Record<JobKind, number>; pollIntervalMs: number; leaseSeconds: number; heartbeatSeconds: number;
  /** How often a running worker sweeps for expired leases (a crashed instance's jobs), not just at boot. */
  recoveryIntervalMs: number;
  /** Restarts recovery gives a job whose worker died; one more death fails it (WR-09). */
  maxRecoveries: number;
  retry: RetryPolicy; shutdownGraceMs: number; renderTimeoutMs: number; clipPollIntervalMs: number; clipPollTimeoutMs: number; videoPollTimeoutMs: number;
  /** What draws and encodes a master. */
  renderEngine: RenderEngine;
  /** Browser tabs one Remotion render draws with. */
  renderBrowserTabs: number;
  compatWaitMs: number; mcpWaitDefaultMs: number; mcpWaitMaxMs: number; workerEnabled: boolean;
  retention: { failedDays: number; supersededDays: number; jobDays: number; intervalHours: number };
}

function clampedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const text = raw?.trim();
  const value = Number(text);
  return text && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** A typing mistake must not quietly choose a renderer, so an unknown value stops the start. */
function renderEngineFrom(raw: string | undefined): RenderEngine {
  const value = raw?.trim() || 'compositor';
  const engine = RENDER_ENGINES.find((name) => name === value);
  if (!engine) throw new Error(`RENDER_ENGINE must be one of: ${RENDER_ENGINES.join(', ')}.`);
  return engine;
}

/** Every job limit, interval, retry bound and retention period, env-tunable with a safe default and a clamp. */
export function jobConfig(env: NodeJS.ProcessEnv = process.env): JobConfig {
  const leaseSeconds = clampedInt(env.JOB_LEASE_SECONDS, 30, 5, 600);
  // The heartbeat must renew well before the lease lapses.
  const heartbeatSeconds = Math.min(clampedInt(env.JOB_HEARTBEAT_SECONDS, 5, 1, 60), Math.floor(leaseSeconds / 2) - 1 || 1);
  return {
    concurrency: {
      render: clampedInt(env.JOB_CONCURRENCY_RENDER, 2, 1, 8),
      tts: clampedInt(env.JOB_CONCURRENCY_TTS, 4, 1, 16),
      scene_clip: clampedInt(env.JOB_CONCURRENCY_SCENE_CLIP, 4, 1, 16),
      video: clampedInt(env.JOB_CONCURRENCY_VIDEO, 2, 1, 8),
    },
    pollIntervalMs: clampedInt(env.JOB_POLL_INTERVAL_MS, 1000, 250, 10_000),
    leaseSeconds,
    heartbeatSeconds,
    recoveryIntervalMs: clampedInt(env.JOB_RECOVERY_INTERVAL_SECONDS, 10, 1, 600) * 1000,
    maxRecoveries: clampedInt(env.JOB_MAX_RECOVERIES, 2, 0, 10),
    retry: {
      maxAttempts: clampedInt(env.JOB_RETRY_MAX_ATTEMPTS, 3, 1, 5),
      baseDelayMs: clampedInt(env.JOB_RETRY_BASE_MS, 5000, 100, 60_000),
      maxDelayMs: clampedInt(env.JOB_RETRY_MAX_DELAY_MS, 60_000, 1000, 300_000),
      totalCapMs: clampedInt(env.JOB_RETRY_TOTAL_CAP_MS, 120_000, 1000, 900_000),
    },
    shutdownGraceMs: clampedInt(env.JOB_SHUTDOWN_GRACE_SECONDS, 10, 0, 120) * 1000,
    renderTimeoutMs: clampedInt(env.RENDER_TIMEOUT_SECONDS, 600, 1, 3600) * 1000,
    renderEngine: renderEngineFrom(env.RENDER_ENGINE),
    renderBrowserTabs: clampedInt(env.RENDER_BROWSER_TABS, 4, 1, 8),
    clipPollIntervalMs: clampedInt(env.JOB_CLIP_POLL_INTERVAL_SECONDS, 10, 1, 120) * 1000,
    clipPollTimeoutMs: clampedInt(env.JOB_CLIP_POLL_TIMEOUT_SECONDS, 1800, 60, 7200) * 1000,
    videoPollTimeoutMs: clampedInt(env.JOB_VIDEO_POLL_TIMEOUT_SECONDS, 3600, 60, 14_400) * 1000,
    compatWaitMs: clampedInt(env.JOB_COMPAT_WAIT_SECONDS, 300, 0, 900) * 1000,
    mcpWaitDefaultMs: clampedInt(env.MCP_JOB_WAIT_SECONDS, 300, 0, 900) * 1000,
    mcpWaitMaxMs: 900_000,
    workerEnabled: env.JOB_WORKER_ENABLED?.trim() !== 'false',
    retention: {
      failedDays: clampedInt(env.RETENTION_FAILED_DAYS, 7, 1, 365),
      supersededDays: clampedInt(env.RETENTION_SUPERSEDED_DAYS, 30, 1, 3650),
      jobDays: clampedInt(env.RETENTION_JOB_DAYS, 90, 7, 3650),
      intervalHours: clampedInt(env.RETENTION_INTERVAL_HOURS, 24, 0, 168),
    },
  };
}
