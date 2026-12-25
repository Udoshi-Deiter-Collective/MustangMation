/**
 * The single retry policy for the job runtime (D-08). Auto-retry happens only before a provider accepted or
 * charged for the work (D-07); the job runtime records spent_at and passes `spent` here.
 */
import { isProviderError, type ProviderFailureCategory } from '../providerClient';
import type { RetryPolicy } from './config';
import { JobServiceError } from './errors';

export type JobFailureCategory = ProviderFailureCategory | 'validation' | 'stale_input' | 'cancelled' | 'local_failed' | 'unknown';

export interface JobFailure {
  code: string;
  category: JobFailureCategory;
  status: number;
  retryable: boolean;
  message: string;
  retryAfterMs: number | null;
}

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
  reason: 'retryable' | 'not_retryable' | 'spent' | 'attempts_exhausted' | 'time_cap';
}

const GENERIC_MESSAGE = 'The job failed. Details are in the server log.';
const SAFE_LOCAL_MESSAGES = new Set(['The render failed in FFmpeg. Details are in the server log.']);
/** Messages written for editors: job service refusals, and errors whose author marked the text `safeMessage`. */
const isSafeMessage = (err: unknown): boolean =>
  err instanceof JobServiceError || (err as { safeMessage?: unknown } | null)?.safeMessage === true;
const PRESERVED_CODES = new Set(['NARRATION_STALE', 'RUN_CHANGED', 'TIMED_OUT', 'VALIDATION', 'CANCELLED', 'LOCAL_FAILED', 'PROVIDER_FAILED', 'RENDER_NETWORK_LOST']);

function fail(partial: Omit<JobFailure, 'retryAfterMs'> & { retryAfterMs?: number | null }): JobFailure {
  return { retryAfterMs: null, ...partial };
}

export function classifyJobFailure(err: unknown): JobFailure {
  const e = err as { name?: unknown; code?: unknown; statusCode?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : undefined;
  const status = typeof e?.statusCode === 'number' ? e.statusCode : undefined;
  const message = err instanceof Error ? err.message : GENERIC_MESSAGE;

  if (e?.name === 'AbortError' || code === 'JOB_CANCELLED' || code === 'CANCELLED') {
    return fail({ code: 'CANCELLED', category: 'cancelled', status: 409, retryable: false, message: 'The job was cancelled.' });
  }
  if (isProviderError(err)) {
    const category: ProviderFailureCategory = err.category ?? 'failed';
    const retryable = err.retryable ?? false;
    return fail({
      code: 'PROVIDER_FAILED', category, status: err.statusCode, retryable, message: err.message,
      retryAfterMs: err.retryAfterMs ?? null,
    });
  }
  if (code === 'NARRATION_STALE' || code === 'RUN_CHANGED') {
    return fail({ code, category: 'stale_input', status: status ?? 409, retryable: false, message: SAFE_LOCAL_MESSAGES.has(message) ? message : staleMessage(code) });
  }
  if (code === 'TIMED_OUT') {
    return fail({ code, category: 'timed_out', status: 504, retryable: true, message: 'The job timed out. Try again.' });
  }
  if (code === 'RENDER_NETWORK_LOST') {
    // The encoder has already rendered again by itself; more attempts would only delay the message.
    return fail({ code, category: 'local_failed', status: status ?? 503, retryable: false, message: isSafeMessage(err) ? message : GENERIC_MESSAGE });
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return fail({ code: 'VALIDATION', category: 'validation', status, retryable: false, message: isSafeMessage(err) ? message : GENERIC_MESSAGE });
  }
  if (status !== undefined && status >= 500 && SAFE_LOCAL_MESSAGES.has(message)) {
    return fail({ code: 'LOCAL_FAILED', category: 'local_failed', status, retryable: true, message });
  }
  if (status !== undefined && status >= 500) {
    return fail({ code: 'LOCAL_FAILED', category: 'local_failed', status, retryable: true, message: GENERIC_MESSAGE });
  }
  // Unknown errors are bugs, not transient provider conditions: do not burn attempts on them.
  return fail({ code: 'UNKNOWN', category: 'unknown', status: 500, retryable: false, message: GENERIC_MESSAGE });
}

function staleMessage(code: string): string {
  return code === 'NARRATION_STALE'
    ? 'The narration changed after this job was queued. Regenerate it and try again.'
    : 'The run changed after this job was queued. Review the current run and try again.';
}

/** Exponential backoff with 50-100% jitter, never shorter than Retry-After, capped at maxDelayMs. */
export function backoffDelayMs(attempt: number, policy: RetryPolicy, random: () => number = Math.random, retryAfterMs: number | null = null): number {
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jittered = exponential * (0.5 + 0.5 * random());
  return Math.min(policy.maxDelayMs, Math.max(jittered, retryAfterMs ?? 0));
}

export function decideRetry(
  input: { failure: JobFailure; spent: boolean; attempt: number; firstAttemptAt: number; now: number; random?: () => number },
  policy: RetryPolicy,
): RetryDecision {
  const { failure, spent, attempt, firstAttemptAt, now } = input;
  if (spent) return { retry: false, delayMs: 0, reason: 'spent' };
  if (!failure.retryable) return { retry: false, delayMs: 0, reason: 'not_retryable' };
  if (attempt >= policy.maxAttempts) return { retry: false, delayMs: 0, reason: 'attempts_exhausted' };
  const delayMs = backoffDelayMs(attempt, policy, input.random, failure.retryAfterMs);
  if (now + delayMs - firstAttemptAt > policy.totalCapMs) return { retry: false, delayMs: 0, reason: 'time_cap' };
  return { retry: true, delayMs, reason: 'retryable' };
}
