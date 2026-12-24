/**
 * Higgsfield text-to-video (https://docs.higgsfield.ai). Submits carry an Idempotency-Key made from the job id, so a
 * submit whose answer was lost is repeated safely: Higgsfield returns the first request instead of charging again.
 */
import type { VideoModelOf } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import { logSwallowedError } from '../logger';
import { isProviderError, noCreditsError, providerError, providerFetch, requireCredential } from '../providerClient';
import { trackProviderCall } from '../providerLog';
import { ProviderTaskFailed, defaultSleep, pollTask, submitPaidTask, type Sleep } from '../providerTasks';
import type { PollLimits, VideoProviderClient, VideoRequest } from './types';

export const HIGGSFIELD_API = 'https://api.higgsfield.ai';
const LABEL = 'Higgsfield';
const ID_RE = /^[A-Za-z0-9-]{8,128}$/;
const SUBMIT_ATTEMPTS = 3;

const MODELS: Record<VideoModelOf<'higgsfield'>, { path: string; input: Record<string, unknown> }> = {
  higgsfield_muse_video_2: { path: 'meta/muse-video-2.0/text-to-video', input: { resolution: '720p' } },
  higgsfield_happywan: { path: 'alibaba/happy-wan/text-to-video', input: { resolution: '1080p', generate_audio: false } },
  higgsfield_kling_4_5: { path: 'kling-video/v4.5-preview/text-to-video', input: { resolution: '1080p' } },
};

export function higgsfieldHeaders(): Record<string, string> {
  const key = requireCredential('higgsfield', LABEL);
  if (!/^[^:\s]+:[^:\s]+$/.test(key)) throw providerError(503, 'The Higgsfield key in Admin must be the key ID and secret joined by a colon.', { category: 'rejected', retryable: false });
  return { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };
}

export function higgsfieldVideo(client: { fetchImpl?: typeof fetch; sleep?: Sleep }, limits: PollLimits): VideoProviderClient {
  const { fetchImpl } = client;
  const request = (id: string, action: 'status' | 'cancel'): string => `${HIGGSFIELD_API}/requests/${encodeURIComponent(id)}/${action}`;

  async function post(ctx: JobContext, { model, prompt, seconds }: VideoRequest): Promise<unknown> {
    const { path, input } = MODELS[model as VideoModelOf<'higgsfield'>];
    const response = await providerFetch(LABEL, `${HIGGSFIELD_API}/${path}`, {
      method: 'POST', headers: { ...higgsfieldHeaders(), 'Idempotency-Key': `video-${ctx.job.id}` },
      body: JSON.stringify({ prompt, duration: seconds, aspect_ratio: '9:16', ...input }),
      signal: ctx.signal, fetchImpl, paid: true, passStatuses: [400, 403, 422],
    });
    // Here 403 means the balance is too low; a bad key is 401.
    if (response.status === 403) throw noCreditsError(LABEL);
    if (!response.ok) throw providerError(502, 'Higgsfield would not accept this video, and did not charge for it. Try another model.', { category: 'rejected', retryable: false });
    return (await response.json() as { request_id?: unknown }).request_id;
  }

  /** Repeats a submit whose answer was lost. The same key makes that safe, so only a persistent failure counts as spent. */
  async function submit(ctx: JobContext, video: VideoRequest): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await post(ctx, video);
      } catch (err) {
        if (ctx.signal.aborted || !isProviderError(err) || !err.possiblyAccepted || attempt >= SUBMIT_ATTEMPTS) throw err;
        await (client.sleep ?? defaultSleep)(2_000 * attempt, ctx.signal);
      }
    }
  }

  async function check(ctx: JobContext, id: string): Promise<string | null> {
    const answer = await trackProviderCall({ provider: 'higgsfield', operation: 'task_status' }, async () => {
      const response = await providerFetch(LABEL, request(id, 'status'), { headers: higgsfieldHeaders(), signal: ctx.signal, fetchImpl });
      return await response.json() as { status?: string; error?: unknown; video?: { url?: unknown } };
    }, () => ({ taskId: id }));
    if (answer.status === 'completed') {
      if (typeof answer.video?.url !== 'string') throw new ProviderTaskFailed('no_video');
      return answer.video.url;
    }
    if (answer.status === 'nsfw') throw new ProviderTaskFailed('nsfw', true);
    if (answer.status === 'failed' || answer.status === 'canceled') throw new ProviderTaskFailed(typeof answer.error === 'string' ? answer.error.slice(0, 80) : answer.status);
    return null;
  }

  return {
    async make(ctx, buy) {
      let id = ctx.job.providerTaskId;
      if (!id) {
        const video = await buy();
        id = await submitPaidTask(ctx, 'higgsfield', LABEL, ID_RE, () => trackProviderCall({ provider: 'higgsfield', operation: 'text_to_video', model: video.model }, () => submit(ctx, video)));
      }
      const taskId = id;
      await ctx.setStep('processing');
      return { url: await pollTask(ctx, () => check(ctx, taskId), { ...limits, sleep: client.sleep }) };
    },
    /** Only a request still waiting in Higgsfield's queue can be stopped. */
    async cancel(job) {
      if (!job.providerTaskId) return;
      try {
        await providerFetch(LABEL, request(job.providerTaskId, 'cancel'), { method: 'POST', headers: higgsfieldHeaders(), fetchImpl, passStatuses: [400] });
      } catch (err) {
        logSwallowedError(err, 'Higgsfield cancel failed', { jobId: job.id });
      }
    },
  };
}
