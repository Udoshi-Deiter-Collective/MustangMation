/** What every long-running provider task shares: waiting for it, and the ways it can end without a result. */
import type { JobContext } from './jobs/types';
import { isProviderError, providerError } from './providerClient';

const MAX_POLL_FAILURES = 5;

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/** The provider finished the task without a video. `reason` is the provider's own code, for the log only. */
export class ProviderTaskFailed extends Error {
  constructor(readonly reason: string | null, readonly blocked = false) {
    super('The provider did not complete the task.');
    this.name = 'ProviderTaskFailed';
  }
}

export function abortError(): Error {
  return Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

export const defaultSleep: Sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(abortError());
  const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = (): void => { clearTimeout(timer); reject(abortError()); };
  signal.addEventListener('abort', onAbort, { once: true });
});

/**
 * Whether a paid submit failed in a way that leaves open if the provider took the job: the connection broke, the answer
 * could not be read, or a gateway answered for it. A 503 and the 4xx codes mean it was turned away.
 */
export function answerWasLost(err: unknown): boolean {
  if (!isProviderError(err)) return true;
  const status = err.upstreamStatus ?? 0;
  return err.possiblyAccepted === true || (status >= 500 && status !== 503);
}

/**
 * Sends one paid submit and stores the task id it returns. The spend is recorded before the runtime can decide on a
 * retry, both when the answer was lost and when it was unusable, so nothing is bought twice without a person confirming.
 */
export async function submitPaidTask(ctx: JobContext, provider: string, label: string, idPattern: RegExp, send: () => Promise<unknown>): Promise<string> {
  let id: unknown;
  try {
    id = await send();
  } catch (err) {
    if (ctx.signal.aborted) {
      await ctx.markSpent();
      throw err;
    }
    if (!answerWasLost(err)) throw err;
    await ctx.markSpent();
    if (isProviderError(err) && err.possiblyAccepted) throw err;
    throw providerError(502, `${label} may have accepted this request, but its answer was lost, so it was not retried automatically. Check for the result before trying again.`, {
      category: 'failed', retryable: false, possiblyAccepted: true,
    });
  }
  if (typeof id !== 'string' || !idPattern.test(id)) {
    await ctx.markSpent();
    throw providerError(502, `${label} did not return a valid clip task.`, { category: 'failed', retryable: false });
  }
  await ctx.setProviderTask(provider, id);
  return id;
}

/**
 * Calls `check` until it returns a value. A few failed checks in a row are tolerated, because the task keeps running at
 * the provider; ProviderTaskFailed ends the wait at once, and `onTimeout` ends it past the limit.
 */
export async function pollTask<T>(ctx: JobContext, check: () => Promise<T | null>, opts: {
  pollIntervalMs: number; timeoutMs: number; onTimeout: () => Error; sleep?: Sleep;
}): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  const startedAt = ctx.job.firstAttemptAt?.getTime() ?? Date.now();
  let failures = 0;
  for (;;) {
    await sleep(opts.pollIntervalMs, ctx.signal);
    if (ctx.signal.aborted) throw abortError();
    try {
      const result = await check();
      if (result !== null) return result;
      failures = 0;
    } catch (err) {
      if (ctx.signal.aborted || (err as { name?: string }).name === 'AbortError' || err instanceof ProviderTaskFailed) throw err;
      if (isProviderError(err) && err.retryable === false) throw err;
      failures += 1;
      if (failures > MAX_POLL_FAILURES) throw err;
    }
    if (Date.now() - startedAt > opts.timeoutMs) throw opts.onTimeout();
  }
}
