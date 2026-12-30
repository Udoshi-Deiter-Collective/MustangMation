/** fal.ai's queue (https://fal.ai/docs/documentation/model-apis/inference/queue). It runs models from many makers behind one key. */
import { randomUUID } from 'node:crypto';
import type { PresenterModelId, VideoModelOf } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import { logSwallowedError } from '../logger';
import { noCreditsError, providerError, providerFetch } from '../providerClient';
import { trackProviderCall } from '../providerLog';
import { ProviderTaskFailed, abortError, answerWasLost, pollTask, submitPaidTask, type Sleep } from '../providerTasks';
import { FAL_LABEL as LABEL, deleteFromFalCdn, falHeaders, uploadToFalCdn } from './falStorage';
import type { PollLimits, PresenterRequest, VideoProviderClient, VideoRequest } from './types';

export { falHeaders };

export const FAL_QUEUE = 'https://queue.fal.run';
const ID_RE = /^[A-Za-z0-9-]{8,128}$/;

const MOTION_PROMPT_MAX = 1_200;

interface PresenterLinks { audio: string; image: string }
type IllustratedModelId = Exclude<VideoModelOf<'fal'>, PresenterModelId>;
type Models = Record<IllustratedModelId, { path: string; input: (seconds: number) => Record<string, unknown> }>
  & Record<PresenterModelId, { path: string; presenter: (links: PresenterLinks, request: PresenterRequest) => Record<string, unknown> }>;

/** `duration` is a number for most models and a string for Seedance. A presenter video is as long as its audio, so it has none. */
const MODELS: Models = {
  fal_muse_video_2: { path: 'meta/muse-video-2/text-to-video', input: (duration) => ({ duration, resolution: '720p' }) },
  fal_pixverse_v7: { path: 'pixverse/v7/text-to-video', input: (duration) => ({ duration, resolution: '1080p', generate_audio_switch: false }) },
  fal_happywan: { path: 'alibaba/happy-wan/text-to-video', input: (duration) => ({ duration, resolution: '1080p', audio: false }) },
  fal_kling_4_5: { path: 'kling/v4.5-preview/text-to-video', input: (duration) => ({ duration, resolution: '1080p' }) },
  fal_seedance_2_6: { path: 'bytedance/seedance-2.6/text-to-video', input: (seconds) => ({ duration: String(seconds), resolution: '720p', generate_audio: false, codec: 'H264' }) },
  fal_heygen_avatar_6_turbo: {
    path: 'heygen/avatar-6/turbo/image-to-video',
    presenter: ({ audio, image }, { motionPrompt }) => ({
      image_url: image, audio_url: audio, resolution: '1080p', ...(motionPrompt ? { motion_prompt: motionPrompt.slice(0, MOTION_PROMPT_MAX) } : {}),
    }),
  },
  fal_omnihuman_v2: { path: 'bytedance/omnihuman/v2', presenter: ({ audio, image }) => ({ image_url: image, audio_url: audio }) },
};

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

  async function submit(ctx: JobContext, path: string, body: Record<string, unknown>): Promise<QueueReceipt> {
    const response = await providerFetch(LABEL, `${FAL_QUEUE}/${path}`, {
      method: 'POST', headers: falHeaders(), body: JSON.stringify(body),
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

  async function collect(ctx: JobContext, id: string, receipt: QueueReceipt): Promise<string> {
    await ctx.setStep('processing');
    return pollTask(ctx, () => check(ctx, id, receipt), { ...limits, sleep: client.sleep });
  }

  /** True once every file is gone; the links are kept otherwise, so a later run of this job can try again. */
  async function dropUploads(ctx: JobContext, links: readonly string[]): Promise<boolean> {
    const { deleted } = await deleteFromFalCdn(links, { fetchImpl });
    // A finished film must not be lost because its housekeeping could not be written down.
    if (deleted) await ctx.clearProviderUploads().catch((err: unknown) => logSwallowedError(err, 'clearing the upload links failed', { jobId: ctx.job.id }));
    return deleted;
  }

  /** Both links are on the job before this returns, so a run that comes after an interruption can still delete the files. */
  async function uploadInputs(ctx: JobContext, { audio, image }: PresenterRequest): Promise<PresenterLinks> {
    const opts = { signal: ctx.signal, fetchImpl };
    const uploaded: string[] = [];
    try {
      uploaded.push(await uploadToFalCdn({ ...audio, fileName: `narration-${randomUUID()}.wav` }, opts));
      uploaded.push(await uploadToFalCdn({ bytes: image.bytes, contentType: image.contentType, fileName: `presenter-${randomUUID()}.${image.ext}` }, opts));
      await ctx.setProviderUploads(uploaded);
      if (ctx.signal.aborted) throw abortError();
      return { audio: uploaded[0], image: uploaded[1] };
    } catch (err) {
      // Nothing was submitted, so no task needs these files.
      if (uploaded.length > 0) await dropUploads(ctx, uploaded);
      throw err;
    }
  }

  async function submitPresenter(ctx: JobContext, request: PresenterRequest): Promise<{ id: string; receipt: QueueReceipt; links: string[] }> {
    const { path, presenter } = MODELS[request.model];
    const links = await uploadInputs(ctx, request);
    let receipt: QueueReceipt = {};
    let refused = false;
    try {
      const id = await submitPaidTask(ctx, 'fal', LABEL, ID_RE, async () => {
        try {
          receipt = await trackProviderCall({ provider: 'fal', operation: 'presenter_video', model: request.model }, () => submit(ctx, path, presenter(links, request)));
        } catch (err) {
          refused = !ctx.signal.aborted && !answerWasLost(err);
          throw err;
        }
        return receipt.request_id;
      });
      return { id, receipt, links: [links.audio, links.image] };
    } catch (err) {
      // Whenever fal.ai may have taken the request, the files stay: a task we paid for could still need them.
      if (refused) await dropUploads(ctx, [links.audio, links.image]);
      throw err;
    }
  }

  return {
    async make(ctx, buy) {
      let receipt: QueueReceipt = {};
      let id = ctx.job.providerTaskId;
      if (!id) {
        const { model, prompt, seconds, image }: VideoRequest = await buy();
        const { path, input } = MODELS[model as IllustratedModelId];
        id = await submitPaidTask(ctx, 'fal', LABEL, ID_RE, async () => {
          receipt = await trackProviderCall({ provider: 'fal', operation: image ? 'image_to_video' : 'text_to_video', model },
            () => submit(ctx, image ? 'meta/muse-video-2/image-to-video' : path, { prompt, aspect_ratio: '9:16', ...input(seconds), ...(image ? {image_url:'data:image/jpeg;base64,'+image.toString('base64')} : {}) }));
          return receipt.request_id;
        });
      }
      return { url: await collect(ctx, id, receipt) };
    },
    /**
     * The uploads are deleted only once fal.ai says the task has ended. Not in a `finally`: a stopped server or our own
     * time limit ends this run while the paid task is still reading them, and a later run must be able to collect it.
     */
    async makePresenter(ctx, buy) {
      const stored = ctx.job.providerTaskId;
      const { id, receipt, links } = stored ? { id: stored, receipt: {}, links: ctx.job.providerUploads } : await submitPresenter(ctx, await buy());
      let url: string;
      try {
        url = await collect(ctx, id, receipt);
      } catch (err) {
        if (err instanceof ProviderTaskFailed) await dropUploads(ctx, links);
        throw err;
      }
      return { url, uploads: await dropUploads(ctx, links) ? 'deleted' : 'expiring' };
    },
    async cancel(job) {
      if (!job.providerTaskId) return;
      try {
        const answer = await providerFetch(LABEL, `${requestUrl(job.params.model, job.providerTaskId)}/cancel`, { method: 'PUT', headers: falHeaders(), fetchImpl, passStatuses: [400] });
        // 400 is also how fal.ai says the task had already finished. A cancelled job is never resumed, so nothing will collect it.
        const ended = answer.ok || /ALREADY_COMPLETED/.test((await answer.text().catch(() => '')).slice(0, 2_000));
        if (ended && job.providerUploads.length > 0) await deleteFromFalCdn(job.providerUploads, { fetchImpl });
      } catch (err) {
        logSwallowedError(err, 'fal.ai cancel failed', { jobId: job.id });
      }
    },
  };
}
