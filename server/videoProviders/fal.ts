/** fal.ai's queue (https://fal.ai/docs/documentation/model-apis/inference/queue). It runs models from many makers behind one key. */
import type { VideoModelOf } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import { logSwallowedError } from '../logger';
import { noCreditsError, providerError, providerFetch, requireCredential } from '../providerClient';
import { trackProviderCall } from '../providerLog';
import { ProviderTaskFailed, pollTask, submitPaidTask, type Sleep } from '../providerTasks';
import type { PollLimits, VideoProviderClient, VideoRequest } from './types';

export const FAL_QUEUE = 'https://queue.fal.run';
const LABEL = 'fal.ai';
const ID_RE = /^[A-Za-z0-9-]{8,128}$/;

/** `duration` is a number for most models and a string for Seedance. */
const MODELS: Record<VideoModelOf<'fal'>, { path: string; input: (seconds: number) => Record<string, unknown> }> = {
  fal_muse_video_2: { path: 'meta/muse-video-2/text-to-video', input: (duration) => ({ duration, resolution: '720p' }) },
  fal_pixverse_v7: { path: 'pixverse/v7/text-to-video', input: (duration) => ({ duration, resolution: '1080p', generate_audio_switch: false }) },
  fal_happywan: { path: 'alibaba/happy-wan/text-to-video', input: (duration) => ({ duration, resolution: '1080p', audio: false }) },
  fal_kling_4_5: { path: 'kling/v4.5-preview/text-to-video', input: (duration) => ({ duration, resolution: '1080p' }) },
  fal_seedance_2_6: { path: 'bytedance/seedance-2.6/text-to-video', input: (seconds) => ({ duration: String(seconds), resolution: '720p', generate_audio: false, codec: 'H264' }) },
};

export const falHeaders = (): Record<string, string> => ({ Authorization: `Key ${requireCredential('fal', LABEL)}`, 'Content-Type': 'application/json' });

/** Status, result and cancel addresses use the owner and app only; the full model path is refused there. */
function requestUrl(model: unknown, id: string): string {
  const path = MODELS[model as VideoModelOf<'fal'>]?.path;
  if (!path) throw providerError(400, 'Choose a video model.');
  return `${FAL_QUEUE}/${path.split('/').slice(0, 2).join('/')}/requests/${encodeURIComponent(id)}`;
}

interface QueueReceipt {
  request_id?: unknown;
  status_url?: unknown;
  response_url?: unknown;
}

function queueUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !URL.canParse(value)) return fallback;
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === FAL_QUEUE && !url.username && !url.password ? url.href : fallback;
}

async function checkAccess(response: Response): Promise<Response> {
  if (response.status !== 403) return response;
  const detail = (await response.text().catch(() => '')).slice(0, 2_000);
  if (/exhausted balance/i.test(detail)) throw noCreditsError(LABEL);
  // Never pass arbitrary provider text back to the browser.
  const message = /budget/i.test(detail) ? 'fal.ai reached its budget limit. Check the account budget.'
    : /archived/i.test(detail) ? 'The fal.ai account is archived. Contact its administrator.'
    : /locked/i.test(detail) ? 'The fal.ai account is locked. Review the restriction with the account administrator.'
    : 'fal.ai rejected the credential or account permissions. Check Admin.';
  throw providerError(403, message, { category: 'rejected', retryable: false });
}

export function falVideo(client: { fetchImpl?: typeof fetch; sleep?: Sleep }, limits: PollLimits): VideoProviderClient {
  const { fetchImpl } = client;

  async function submit(ctx: JobContext, { model, prompt, seconds }: VideoRequest): Promise<QueueReceipt> {
    const { path, input } = MODELS[model as VideoModelOf<'fal'>];
    const response = await providerFetch(LABEL, `${FAL_QUEUE}/${path}`, {
      method: 'POST', headers: falHeaders(), body: JSON.stringify({ prompt, aspect_ratio: '9:16', ...input(seconds) }),
      signal: ctx.signal, fetchImpl, paid: true, passStatuses: [400, 403, 422],
    });
    await checkAccess(response);
    if (!response.ok) throw providerError(502, 'fal.ai would not accept this video, and did not charge for it. Try another model.', { category: 'rejected', retryable: false });
    return await response.json() as QueueReceipt;
  }

  async function check(ctx: JobContext, id: string, receipt: QueueReceipt): Promise<string | null> {
    const url = requestUrl(ctx.job.params.model, id);
    const get = async (address: string, passStatuses: number[] = []) =>
      checkAccess(await providerFetch(LABEL, address, { headers: falHeaders(), signal: ctx.signal, fetchImpl, passStatuses: [403, ...passStatuses] }));
    const answer = await trackProviderCall({ provider: 'fal', operation: 'task_status' }, async () =>
      await (await get(queueUrl(receipt.status_url, `${url}/status`))).json() as { status?: string; error?: unknown; error_type?: unknown }, () => ({ taskId: id }));
    if (answer.status !== 'COMPLETED') return null;
    const errorType = typeof answer.error_type === 'string' ? answer.error_type.slice(0, 80) : null;
    // A rejected or broken request is also "completed"; its result is then an error that names the reason.
    const result = await get(queueUrl(receipt.response_url, url), answer.error || errorType ? [400, 422, 500, 502, 503, 504] : [422]);
    if (!result.ok) {
      const detail = (await result.text().catch(() => '')).slice(0, 4_000);
      throw new ProviderTaskFailed(errorType ?? 'rejected', /content_policy/.test(detail));
    }
    if (answer.error || errorType) throw new ProviderTaskFailed(errorType ?? 'failed');
    const video = (await result.json() as { video?: { url?: unknown } }).video;
    if (typeof video?.url !== 'string') throw new ProviderTaskFailed('no_video');
    return video.url;
  }

  return {
    async make(ctx, buy) {
      let receipt: QueueReceipt = {};
      let id = ctx.job.providerTaskId;
      if (!id) {
        const video = await buy();
        id = await submitPaidTask(ctx, 'fal', LABEL, ID_RE, async () => {
          receipt = await trackProviderCall({ provider: 'fal', operation: 'text_to_video', model: video.model }, () => submit(ctx, video));
          return receipt.request_id;
        });
      }
      const taskId = id;
      await ctx.setStep('processing');
      return { url: await pollTask(ctx, () => check(ctx, taskId, receipt), { ...limits, sleep: client.sleep }) };
    },
    async cancel(job) {
      if (!job.providerTaskId) return;
      try {
        await providerFetch(LABEL, `${requestUrl(job.params.model, job.providerTaskId)}/cancel`, { method: 'PUT', headers: falHeaders(), fetchImpl, passStatuses: [400] });
      } catch (err) {
        logSwallowedError(err, 'fal.ai cancel failed', { jobId: job.id });
      }
    },
  };
}
