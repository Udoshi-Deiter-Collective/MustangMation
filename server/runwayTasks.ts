/**
 * Runway text-to-video tasks, shared by scene clips and whole videos.
 *
 * The paid submit happens at most once per job: the task id is stored (with spent_at) the moment Runway answers, and
 * every later path (retry, restart) polls that stored task instead of submitting again (D-03, D-07).
 */
import type { JobRecord } from './jobs/repository';
import type { JobContext } from './jobs/types';
import { logSwallowedError } from './logger';
import { providerError, providerFetch } from './providerClient';
import { ProviderTaskFailed, pollTask, submitPaidTask, type Sleep } from './providerTasks';
import { trackProviderCall } from './providerLog';
import { RUNWAY_API, runwayHeaders } from './sceneClips';

const TASK_ID_RE = /^[0-9a-f-]{36}$/i;

export interface RunwayClient {
  fetchImpl?: typeof fetch;
  headers?: () => Record<string, string>;
  sleep?: Sleep;
}

export function submitRunwayTask(ctx: JobContext, body: Record<string, unknown> & { model: string }, client: RunwayClient = {}): Promise<string> {
  return submitPaidTask(ctx, 'runway', 'Runway', TASK_ID_RE, async () => {
    const answer = await trackProviderCall({ provider: 'runway', operation: 'text_to_video', model: body.model }, async () => {
      const response = await providerFetch('Runway', `${RUNWAY_API}/text_to_video`, {
        method: 'POST',
        headers: (client.headers ?? runwayHeaders)(),
        body: JSON.stringify(body),
        signal: ctx.signal,
        fetchImpl: client.fetchImpl,
        paid: true,
      });
      return await response.json() as { id?: string };
    }, (r) => ({ taskId: r.id }));
    return answer.id;
  });
}

/** Waits for the task and returns its output URL. Throws ProviderTaskFailed when Runway gives up, or `onTimeout` past the limit. */
export function waitForRunwayTask(
  ctx: JobContext, taskId: string,
  opts: RunwayClient & { pollIntervalMs: number; timeoutMs: number; onTimeout: () => Error },
): Promise<string> {
  return pollTask(ctx, async () => {
    const status = await trackProviderCall({ provider: 'runway', operation: 'task_status' }, async () => {
      const response = await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(taskId)}`, {
        headers: (opts.headers ?? runwayHeaders)(), signal: ctx.signal, fetchImpl: opts.fetchImpl,
      });
      return await response.json() as { status?: string; output?: unknown; failureCode?: unknown };
    }, () => ({ taskId }));
    if (status.status === 'SUCCEEDED') {
      const first = Array.isArray(status.output) ? status.output[0] : undefined;
      if (typeof first !== 'string') throw providerError(502, 'Runway did not return a clip download.', { category: 'failed', retryable: false });
      return first;
    }
    if (status.status === 'FAILED' || status.status === 'CANCELLED') {
      const code = typeof status.failureCode === 'string' ? status.failureCode.slice(0, 80) : null;
      throw new ProviderTaskFailed(code, code?.includes('SAFETY') === true);
    }
    return null;
  }, opts);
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
