import { apiErrorFromResponse } from './apiError';
import { IDEMPOTENCY_HEADER } from '../types/storage';

export interface StudioRequestOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  networkRetries?: number;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const NETWORK_BACKOFF_MS = [500, 1500];
const NETWORK_ERROR_MESSAGE = 'The studio server could not be reached.';

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export async function studioRequest<T>(
  url: string,
  method = 'GET',
  body?: unknown,
  options: StudioRequestOptions = {},
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? realSleep;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Studio-Request': '1',
    ...(options.headers ?? {}),
  };
  if (options.idempotencyKey) headers[IDEMPOTENCY_HEADER] = options.idempotencyKey;
  // A keyless write could duplicate on retry, so only keyed requests and reads are re-sent.
  const mayRetry = Boolean(options.idempotencyKey) || method === 'GET';
  const maxNetworkRetries = mayRetry ? (options.networkRetries ?? 2) : 0;
  const pollIntervalMs = options.pollIntervalMs ?? 3000;
  const pollTimeoutMs = options.pollTimeoutMs ?? 300000;
  let networkFailures = 0;
  let polledMs = 0;

  for (;;) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: options.signal,
      });
    } catch (err) {
      if (isAbort(err)) throw err;
      if (networkFailures >= maxNetworkRetries) throw new Error(NETWORK_ERROR_MESSAGE);
      await sleep(NETWORK_BACKOFF_MS[Math.min(networkFailures, NETWORK_BACKOFF_MS.length - 1)]);
      networkFailures += 1;
      continue;
    }
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => ({})) as { error?: string; code?: unknown } & T;
    if (!response.ok) {
      const inProgress = response.status === 409 && data.code === 'IDEMPOTENCY_IN_PROGRESS' && options.idempotencyKey;
      if (inProgress && polledMs < pollTimeoutMs) {
        await sleep(pollIntervalMs);
        polledMs += pollIntervalMs;
        continue;
      }
      throw apiErrorFromResponse(response.status, data, response.headers.get('X-Correlation-Id'), `Request failed (${response.status}).`);
    }
    return data;
  }
}
