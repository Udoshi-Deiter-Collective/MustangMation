import type { PresenterModelId, VideoContent, VideoModelId } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import type { JobRecord } from '../jobs/repository';

export interface VideoRequest { image?: Buffer; model: VideoModelId; seconds: number; prompt: string; content: VideoContent }

/** One talking take: the narration exactly as the master plays it, and the picture of who says it. */
export interface PresenterRequest {
  kind: 'presenter';
  model: PresenterModelId;
  seconds: number;
  audio: { bytes: Buffer; contentType: 'audio/wav' };
  image: { bytes: Buffer; contentType: string; ext: string };
  motionPrompt?: string;
}

/** Where the finished film is: an address to download, or the file itself when the provider sends it inline. */
export type FinishedVideo = { url: string } | { data: Buffer };

export interface VideoProviderClient {
  /**
   * Makes the film, or picks up the one this job already paid for (`ctx.job.providerTaskId`). `buy` re-reads the
   * approved storyboard and refuses if it changed, so it is called only when something still has to be paid for.
   */
  make(ctx: JobContext, buy: () => Promise<VideoRequest>): Promise<FinishedVideo>;
  /** The same for a presenter video; absent when the provider cannot make one. `uploads` says whether its input files are gone. */
  makePresenter?(ctx: JobContext, buy: () => Promise<PresenterRequest>): Promise<FinishedVideo & { uploads: 'deleted' | 'expiring' }>;
  /** Best effort; never throws. */
  cancel(job: JobRecord): Promise<void>;
  /** True when finishing this job would pay for more work, so it must not resume without a person confirming. */
  chargesOnResume?(job: JobRecord): boolean;
}

export interface PollLimits { pollIntervalMs: number; timeoutMs: number; onTimeout: () => Error }
