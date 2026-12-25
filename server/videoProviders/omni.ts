/**
 * A whole film from Google Omni. Each step is a separate paid call that returns the film so far, and the last finished
 * step is stored on the job as "<steps done>:<interaction id>". A film whose steps are all done is fetched again for
 * free; one that stopped part way needs a confirmed retry, because the remaining steps are a new charge.
 */
import { VIDEO_TIMEOUT_MS, geminiRequestOptions } from '../geminiPolicy';
import type { JobRecord } from '../jobs/repository';
import { getLogger } from '../logger';
import { omniVideoFile, omniVideoModel, paidOmniCall, type OmniVideo } from '../omniVideo';
import { geminiClient, isProviderError, providerError } from '../providerClient';
import { ProviderTaskFailed, abortError } from '../providerTasks';
import { omniStepCount, omniSteps, type OmniStep } from './omniSteps';
import type { VideoProviderClient } from './types';

const TASK_RE = /^([1-9]):([A-Za-z0-9._:=/+-]{1,250})$/;
const NOT_FETCHED = 'Google has finished this video, but it could not be downloaded. Retry to download it again; it is not charged again.';

export interface OmniFilm { id: string | undefined; video: OmniVideo | undefined; outputTokens?: number }
export interface OmniFilmApi {
  create(step: OmniStep & { model: string; previousId: string | undefined }, signal: AbortSignal): Promise<OmniFilm>;
  /** The finished film of an earlier step; free. */
  get(id: string, signal: AbortSignal): Promise<OmniVideo | undefined>;
}

const limited = (signal: AbortSignal) => ({ ...geminiRequestOptions('video'), fetchOptions: { signal: AbortSignal.any([signal, AbortSignal.timeout(VIDEO_TIMEOUT_MS)]) } });

export const googleOmniFilm = (client: () => ReturnType<typeof geminiClient> = geminiClient): OmniFilmApi => ({
  async create({ model, prompt, seconds, previousId }, signal) {
    const interaction = await client().interactions.create({
      model,
      input: prompt,
      // Google has to keep the film, or the next step has nothing to extend.
      store: true,
      // Google refuses a video task beside an earlier interaction; the prompt's "Extend this video" selects the mode.
      ...(previousId ? { previous_interaction_id: previousId } : {}),
      response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: `${seconds}s`, delivery: 'uri' },
    }, limited(signal));
    return { id: interaction.id, video: interaction.output_video, outputTokens: interaction.usage?.total_output_tokens };
  },
  get: async (id, signal) => (await client().interactions.get(id, undefined, limited(signal))).output_video,
});

function finishedStep(job: JobRecord): { count: number; id: string } | null {
  const match = TASK_RE.exec(job.providerTaskId ?? '');
  return match ? { count: Number(match[1]), id: match[2] } : null;
}
const stepsNeeded = (job: JobRecord): number => omniStepCount(Number(job.params.durationSec));

export function omniVideo(client: { api?: OmniFilmApi; fetchImpl?: typeof fetch; retryDelayMs?: number }): VideoProviderClient {
  const api = client.api ?? googleOmniFilm();
  return {
    async make(ctx, buy) {
      let done = finishedStep(ctx.job);
      let video: OmniVideo | undefined;
      if (!done || done.count < stepsNeeded(ctx.job)) {
        const { content, seconds } = await buy();
        await ctx.setStep('processing');
        const model = omniVideoModel();
        for (const [i, step] of omniSteps(content, seconds).entries()) {
          if (done && i < done.count) continue;
          const film = await paidOmniCall(model, { signal: ctx.signal, markSpent: () => ctx.markSpent() }, () => api.create({ ...step, model, previousId: done?.id }, ctx.signal));
          getLogger().info({ jobId: ctx.job.id, step: i + 1, seconds: step.seconds, outputTokens: film.outputTokens }, 'Google Omni finished a step');
          if (!film.video) throw new ProviderTaskFailed('no_video', true);
          const task = `${i + 1}:${film.id ?? ''}`;
          if (!film.id || !TASK_RE.test(task)) throw providerError(502, 'Google Omni did not return a video it can continue.', { category: 'failed', retryable: false });
          await ctx.setProviderTask('omni', task);
          if (ctx.signal.aborted) throw abortError();
          done = { count: i + 1, id: film.id };
          video = film.video;
        }
      }
      await ctx.setStep('processing');
      try {
        const file = await omniVideoFile(video ?? await api.get(done!.id, ctx.signal), { signal: ctx.signal, fetchImpl: client.fetchImpl, retryDelayMs: client.retryDelayMs });
        if (file) return { data: file };
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        getLogger().warn({ err: isProviderError(err) ? err.message : err, jobId: ctx.job.id }, 'Google Omni film could not be fetched');
      }
      throw providerError(502, NOT_FETCHED, { category: 'failed', retryable: true });
    },
    // A step is one open request; aborting it is all that can be done.
    cancel: async () => {},
    chargesOnResume: (job) => (finishedStep(job)?.count ?? 0) < stepsNeeded(job),
  };
}
