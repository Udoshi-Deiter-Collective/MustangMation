import type { GoogleGenAIRequestOptions } from '@google/genai';

/**
 * Request options for Gemini Interactions calls. The Interactions bridge ignores the client's
 * httpOptions.retryOptions and otherwise retries 4 times, including 429s and connection timeouts while
 * honoring Retry-After. A quota error then holds a request for minutes before it fails. These options bound
 * that loop: transient 5xx only, short capped backoff, and no retry of a timed-out attempt.
 */
export const GEMINI_RETRY_CODES = ['500', '502', '503', '504'];
const GENERATE_TIMEOUT_MS = 90_000;
const CHECK_TIMEOUT_MS = 45_000;
/** A video takes minutes. Kept under the 5 minutes after which Node drops a response that has not started. */
export const VIDEO_TIMEOUT_MS = 290_000;

/** Total attempts per generation request, including the first (GEMINI_RETRY_ATTEMPTS, 1–5, default 3). */
export function geminiRetryAttempts(): number {
  const parsed = Number.parseInt(process.env.GEMINI_RETRY_ATTEMPTS ?? '', 10);
  return Number.isFinite(parsed) ? Math.min(5, Math.max(1, parsed)) : 3;
}

export function geminiRequestOptions(purpose: 'generate' | 'check' | 'job' | 'video'): GoogleGenAIRequestOptions {
  // Inside a job the runtime owns retries (D-08); SDK retries would multiply attempts (3 SDK x 3 job).
  if (purpose === 'job') return { timeout_ms: GENERATE_TIMEOUT_MS, retries: { strategy: 'none' } };
  if (purpose === 'video') return { timeout_ms: VIDEO_TIMEOUT_MS, retries: { strategy: 'none' } };
  if (purpose === 'check') return { timeout_ms: CHECK_TIMEOUT_MS, retries: { strategy: 'none' } };
  return {
    timeout_ms: GENERATE_TIMEOUT_MS,
    retries: {
      strategy: 'attempt-count-backoff',
      maxRetries: geminiRetryAttempts() - 1,
      // Retry-After is honored up to maxInterval, so a long server hint cannot stall the request.
      backoff: { initialInterval: 2_000, maxInterval: 8_000, exponent: 2, maxElapsedTime: 30_000 },
      retryConnectionErrors: false,
    },
    retry_codes: GEMINI_RETRY_CODES,
  };
}

export type GeminiFailureCategory =
  | 'overloaded'
  | 'no_quota'
  | 'rate_limited'
  | 'model_unavailable'
  | 'rejected'
  | 'timed_out'
  | 'failed';

export interface GeminiFailure {
  category: GeminiFailureCategory;
  /** HTTP status for studio and MCP callers. Provider auth failures map to 502 so they never read as a studio sign-in failure. */
  status: number;
  /** Whether trying again later can succeed without changing settings. */
  retryable: boolean;
  /** Short condition, used by Admin model checks. */
  summary: string;
  /** What the editor should do next. */
  action: string;
}

function statusOf(error: unknown): number | undefined {
  const candidate = error as { status?: unknown; statusCode?: unknown; httpMeta?: { response?: { status?: unknown } } };
  for (const value of [candidate?.status, candidate?.statusCode, candidate?.httpMeta?.response?.status]) {
    if (typeof value === 'number') return value;
  }
  return undefined;
}

export function classifyGeminiFailure(error: unknown): GeminiFailure {
  const status = statusOf(error);
  const text = error instanceof Error ? error.message : String(error ?? '');
  const name = (error as { name?: string })?.name ?? '';
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'RequestTimeoutError' || /timed? ?out|timeout/i.test(text)) {
    return {
      category: 'timed_out', status: 504, retryable: true,
      summary: 'Timed out: the model did not answer in time.',
      action: 'Try again. If it keeps timing out, choose a faster text model in Admin.',
    };
  }
  if (status === 429 && /limit: ?0\b/i.test(text)) {
    return {
      category: 'no_quota', status: 429, retryable: false,
      summary: 'No quota: this model has zero quota on the key\'s current tier.',
      action: 'Enable billing for the key, or choose another model in Admin.',
    };
  }
  if (status === 429) {
    return {
      category: 'rate_limited', status: 429, retryable: true,
      summary: 'Rate limited: the key reached its quota for this model.',
      action: 'Wait a minute and try again, or raise the key\'s quota.',
    };
  }
  if (status === 503 || /high demand|overloaded|unavailable/i.test(text)) {
    return {
      category: 'overloaded', status: 503, retryable: true,
      summary: 'Overloaded: the model is reachable but not accepting requests right now.',
      action: 'Try again in a few minutes, or choose another model in Admin.',
    };
  }
  if (status === 404) {
    return {
      category: 'model_unavailable', status: 502, retryable: false,
      summary: 'Not available: this key cannot use this model.',
      action: 'Choose another model in Admin.',
    };
  }
  if (status === 401 || status === 403) {
    return {
      category: 'rejected', status: 502, retryable: false,
      summary: 'Rejected: check the key and account permissions.',
      action: 'Check the Google Gemini key in Admin.',
    };
  }
  return {
    category: 'failed', status: 502, retryable: true,
    summary: 'The request failed.',
    action: 'Check the model ID in Admin and try again.',
  };
}
