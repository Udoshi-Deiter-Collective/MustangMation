import type { VideoModelOf } from '../../src/utils/wholeVideo';
import { cancelRunwayTask, submitRunwayTask, waitForRunwayTask, type RunwayClient } from '../runwayTasks';
import type { PollLimits, VideoProviderClient, VideoRequest } from './types';

/** Every model gets the same storyboard; only the names of the size and sound options differ. */
const BODIES: Record<VideoModelOf<'runway'>, Record<string, unknown> & { model: string }> = {
  // Sound cannot be switched off here; it is dropped when the master is made.
  muse_video_2: { model: 'muse_video_2', ratio: '720:1280' },
  pixverse_v7: { model: 'pixverse_v7', ratio: '9:16', resolution: '1080p', audio: false },
  happywan: { model: 'happywan', ratio: '1080:1920', audio: false },
};

export function runwayVideo(client: RunwayClient, limits: PollLimits): VideoProviderClient {
  const submit = ({ model, prompt, seconds }: VideoRequest) => ({ ...BODIES[model as VideoModelOf<'runway'>], promptText: prompt, duration: seconds });
  return {
    async make(ctx, buy) {
      const taskId = ctx.job.providerTaskId ?? await submitRunwayTask(ctx, submit(await buy()), client);
      await ctx.setStep('processing');
      return { url: await waitForRunwayTask(ctx, taskId, { ...client, ...limits }) };
    },
    cancel: (job) => cancelRunwayTask(job, client),
  };
}
