import type { LlmProviderId } from '../src/types/admin';
import { classifyGeminiFailure } from './geminiPolicy';
import { getLogger, normalizePathForLog } from './logger';
import { isProviderError, type ProviderFailureCategory } from './providerClient';
import type { FetchLike } from './publishers/types';

export type ProviderName = 'gemini' | 'omni' | 'claude-cli' | LlmProviderId | 'elevenlabs' | 'deepgram' | 'runway' | 'higgsfield' | 'fal' | 'openart' | 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'zernio';
export type ProviderCallCategory = ProviderFailureCategory | 'ok';

export interface ProviderCallMeta {
  provider: ProviderName;
  operation: string;
  model?: string;
  attempt?: number;
  maxAttempts?: number;
}

export interface ProviderCallLogEntry extends ProviderCallMeta {
  category: ProviderCallCategory;
  latencyMs: number;
  taskId?: string;
  httpStatus?: number;
  errorStatus?: number;
}

export function httpStatusCategory(status: number): ProviderCallCategory {
  if (status < 400) return 'ok';
  if (status === 401 || status === 403) return 'rejected';
  if (status === 402) return 'no_quota';
  if (status === 404) return 'model_unavailable';
  if (status === 408 || status === 504) return 'timed_out';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'overloaded';
  return 'failed';
}

function numericStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const { statusCode, status } = error as { statusCode?: unknown; status?: unknown };
  if (typeof statusCode === 'number') return statusCode;
  if (typeof status === 'number') return status;
  return undefined;
}

// Reuses the Gemini categories so provider failures read the same everywhere in the logs.
// The SDK's timeout classes keep the generic name 'Error', so match the constructor name as well.
const TIMEOUT_ERROR_NAMES = new Set(['TimeoutError', 'AbortError', 'RequestTimeoutError', 'APIConnectionTimeoutError']);

export function categorizeProviderFailure(error: unknown): ProviderFailureCategory {
  if (isProviderError(error) && error.category) return error.category;
  // A job cancel is not a provider failure; keep it out of the timed_out count.
  if ((error as { code?: unknown } | null)?.code === 'JOB_CANCELLED') return 'failed';
  if (error instanceof Error && (TIMEOUT_ERROR_NAMES.has(error.name) || TIMEOUT_ERROR_NAMES.has(error.constructor.name))) return 'timed_out';
  if (isProviderError(error)) {
    const category = httpStatusCategory(error.statusCode);
    return category === 'ok' ? 'failed' : category;
  }
  if (error instanceof Error && numericStatus(error) !== undefined) return classifyGeminiFailure(error).category;
  if (error && typeof error === 'object' && numericStatus(error) !== undefined && 'message' in error) {
    return classifyGeminiFailure(error).category;
  }
  return 'failed';
}

// Never log prompts, payloads, URLs with query strings, headers or provider response text.
export function logProviderCall(entry: ProviderCallLogEntry): void {
  getLogger()[entry.category === 'ok' ? 'info' : 'warn']({ ...entry, attempt: entry.attempt ?? 1 }, 'provider call');
}

const elapsed = (started: number) => Number((performance.now() - started).toFixed(1));

export async function trackProviderCall<T>(
  meta: ProviderCallMeta,
  call: () => Promise<T>,
  describe?: (result: T) => { taskId?: string; category?: ProviderCallCategory },
): Promise<T> {
  const started = performance.now();
  let result: T;
  try {
    result = await call();
  } catch (error) {
    const errorStatus = numericStatus(error);
    logProviderCall({ ...meta, category: categorizeProviderFailure(error), latencyMs: elapsed(started), ...(errorStatus !== undefined ? { errorStatus } : {}) });
    throw error;
  }
  const described = describe?.(result);
  logProviderCall({ ...meta, category: described?.category ?? 'ok', latencyMs: elapsed(started), ...(described?.taskId ? { taskId: described.taskId } : {}) });
  return result;
}

// Publishers take an injectable fetch, so wrapping it covers every platform HTTP call while tests keep their mocks.
export function instrumentFetch(provider: ProviderName, fetchFn: FetchLike): FetchLike {
  return (async (input: Parameters<FetchLike>[0], init?: Parameters<FetchLike>[1]) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const operation = `${method} ${url.hostname}${normalizePathForLog(url.pathname)}`;
    const started = performance.now();
    let response: Response;
    try {
      response = await fetchFn(input, init);
    } catch (error) {
      logProviderCall({ provider, operation, category: categorizeProviderFailure(error), latencyMs: elapsed(started) });
      throw error;
    }
    logProviderCall({ provider, operation, category: httpStatusCategory(response.status), httpStatus: response.status, latencyMs: elapsed(started) });
    return response;
  }) as FetchLike;
}
