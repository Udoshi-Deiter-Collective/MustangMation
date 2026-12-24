/**
 * Runway text-to-video tasks, shared by scene clips and whole videos.
 *
 * The paid submit happens at most once per job: the task id is stored (with spent_at) the moment Runway answers, and
 * every later path (retry, restart) polls that stored task instead of submitting again (D-03, D-07).
 */
import type { JobRecord } from './jobs/repository';
import type { JobContext } from './jobs/types';
import { logSwallowedError } from './logger';
import { isProviderError, providerError, providerFetch } from './providerClient';
import { trackProviderCall } from './providerLog';
import { RUNWAY_API, runwayHeaders } from './sceneClips';

const TASK_ID_RE = /^[0-9a-f-]{36}$/i;
const MAX_POLL_FAILURES = 5;

export interface RunwayClient {
  fetchImpl?: typeof fetch;
  headers?: () => Record<string, string>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Runway finished the task without a video. `failureCode` is Runway's own, for example SAFETY.INPUT.TEXT. */
export class RunwayTaskFailed extends Error {
  constructor(readonly failureCode: string | null) {
    super('Runway did not complete the task.');
    this.name = 'RunwayTaskFailed';
  }
}

export function abortError(): Error {
  return Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(timer); reject(abortError()); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function submitRunwayTask(ctx: JobContext, body: Record<string, unknown> & { model: string }, client: RunwayClient = {}): Promise<string> {
  let id: string | undefined;
  try {
    ({ id } = await trackProviderCall({ provider: 'runway', operation: 'text_to_video', model: body.model }, async () => {
      const response = await providerFetch('Runway', `${RUNWAY_API}/text_to_video`, {
        method: 'POST',
        headers: (client.headers ?? runwayHeaders)(),
        body: JSON.stringify(body),
        signal: ctx.signal,
        fetchImpl: client.fetchImpl,
        paid: true,
      });
      return await response.json() as { id?: string };
    }, (r) => ({ taskId: r.id })));
  } catch (err) {
    // WR-08: Runway may have created (and billed) the task even though no id came back. Record the spend before the
    // runtime decides on a retry, so it is never submitted twice without an explicit, confirmed retry.
    if (ctx.signal.aborted || (isProviderError(err) && err.possiblyAccepted)) await ctx.markSpent();
    throw err;
  }
  if (!id || !TASK_ID_RE.test(id)) {
    // The provider accepted a paid request but gave nothing usable; never submit again.
    await ctx.markSpent();
    throw providerError(502, 'Runway did not return a valid clip task.', { category: 'failed', retryable: false });
  }
  await ctx.setProviderTask('runway', id);
  return id;
}

/** Waits for the task and returns its output URL. Throws RunwayTaskFailed when Runway gives up, or `onTimeout` past the limit. */
export async function waitForRunwayTask(
  ctx: JobContext, taskId: string,
  opts: RunwayClient & { pollIntervalMs: number; timeoutMs: number; onTimeout: () => Error },
): Promise<string> {
  const sleep = opts.sleep ?? defaultSleep;
  const submittedAt = ctx.job.firstAttemptAt?.getTime() ?? Date.now();
  let failures = 0;
  for (;;) {
    await sleep(opts.pollIntervalMs, ctx.signal);
    if (ctx.signal.aborted) throw abortError();
    try {
      const status = await trackProviderCall({ provider: 'runway', operation: 'task_status' }, async () => {
        const response = await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(taskId)}`, {
          headers: (opts.headers ?? runwayHeaders)(), signal: ctx.signal, fetchImpl: opts.fetchImpl,
        });
        return await response.json() as { status?: string; output?: unknown; failureCode?: unknown };
      }, () => ({ taskId }));
      failures = 0;
      if (status.status === 'SUCCEEDED') {
        const first = Array.isArray(status.output) ? status.output[0] : undefined;
        if (typeof first !== 'string') throw providerError(502, 'Runway did not return a clip download.', { category: 'failed', retryable: false });
        return first;
      }
      if (status.status === 'FAILED' || status.status === 'CANCELLED') {
        throw new RunwayTaskFailed(typeof status.failureCode === 'string' ? status.failureCode.slice(0, 80) : null);
      }
    } catch (err) {
      if (ctx.signal.aborted || (err as { name?: string }).name === 'AbortError' || err instanceof RunwayTaskFailed) throw err;
      failures += 1;
      if (failures > MAX_POLL_FAILURES) throw err;
    }
    if (Date.now() - submittedAt > opts.timeoutMs) throw opts.onTimeout();
  }
}

/** Best effort; never throws. */
export async function cancelRunwayTask(job: JobRecord, client: RunwayClient = {}): Promise<void> {
  if (!job.providerTaskId || !TASK_ID_RE.test(job.providerTaskId)) return;
  try {
    await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(job.providerTaskId)}`, {
      method: 'DELETE', headers: (client.headers ?? runwayHeaders)(), fetchImpl: client.fetchImpl,
    });
  } catch (err) {
    logSwallowedError(err, 'Runway task cancel failed', { jobId: job.id });
  }
}
