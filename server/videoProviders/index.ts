import type { VideoProviderId } from '../../src/utils/wholeVideo';
import type { OpenArtRunner } from '../openartCli';
import type { RunwayClient } from '../runwayTasks';
import { falVideo } from './fal';
import { higgsfieldVideo } from './higgsfield';
import { omniVideo, type OmniFilmApi } from './omni';
import { openArtVideo } from './openart';
import { runwayVideo } from './runway';
import type { PollLimits, VideoProviderClient } from './types';

/** `headers` applies to Runway; the other providers read their own credential. */
export type VideoProviderDeps = RunwayClient & { omniFilm?: OmniFilmApi; openArt?: OpenArtRunner; retryDelayMs?: number };

export function createVideoProviders(deps: VideoProviderDeps, limits: PollLimits): Record<VideoProviderId, VideoProviderClient> {
  const { fetchImpl, sleep } = deps;
  return {
    runway: runwayVideo({ fetchImpl, sleep, headers: deps.headers }, limits),
    higgsfield: higgsfieldVideo({ fetchImpl, sleep }, limits),
    fal: falVideo({ fetchImpl, sleep }, limits),
    omni: omniVideo({ api: deps.omniFilm, fetchImpl, retryDelayMs: deps.retryDelayMs }),
    openart: openArtVideo({ run: deps.openArt, sleep }, limits),
  };
}
