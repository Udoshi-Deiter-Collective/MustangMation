import type { VideoContent, VideoModelId } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import type { JobRecord } from '../jobs/repository';

export interface VideoRequest { model: VideoModelId; seconds: number; prompt: string; content: VideoContent }

/** Where the finished film is: an address to download, or the file itself when the provider sends it inline. */
export type FinishedVideo = { url: string } | { data: Buffer };

export interface VideoProviderClient {
  /**
   * Makes the film, or picks up the one this job already paid for (`ctx.job.providerTaskId`). `buy` re-reads the
   * approved storyboard and refuses if it changed, so it is called only when something still has to be paid for.
   */
  make(ctx: JobContext, buy: () => Promise<VideoRequest>): Promise<FinishedVideo>;
  /** Best effort; never throws. */
  cancel(job: JobRecord): Promise<void>;
  /** True when finishing this job would pay for more work, so it must not resume without a person confirming. */
  chargesOnResume?(job: JobRecord): boolean;
}

export interface PollLimits { pollIntervalMs: number; timeoutMs: number; onTimeout: () => Error }
