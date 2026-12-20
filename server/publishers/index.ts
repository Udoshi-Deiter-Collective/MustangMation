import type { PublishPlatformId } from '../../src/types/admin';
import type { PublishReceipt } from '../../src/types/pipeline';
import { getAdminSettings, getPublishingConfig } from '../adminSettings';
import { publishToFacebookReels, publishToInstagramReels, type MetaPollOptions } from './meta';
import { publishToTikTok } from './tiktok';
import { publishError, type FetchLike, type PlatformPublishInput, type PublishAllOutcome } from './types';
import { publishToYouTube } from './youtube';
import { publishViaZernio, type ZernioPollOptions } from './zernio';
import { createZernioSession, type ZernioSession } from './zernioClient';
import { getCorrelationId } from '../requestContext';
import { instrumentFetch, trackProviderCall } from '../providerLog';
import { logSwallowedError } from '../logger';

export const PUBLISH_PLATFORM_IDS: readonly PublishPlatformId[] = ['youtube', 'tiktok', 'instagram', 'facebook'];

export function isPublishPlatformId(value: string): value is PublishPlatformId {
  return (PUBLISH_PLATFORM_IDS as readonly string[]).includes(value);
}

export interface ZernioPublishOptions {
  poll?: ZernioPollOptions;
  session?: ZernioSession;
}

export async function publishEpisodeToPlatform(
  platformId: PublishPlatformId,
  input: PlatformPublishInput,
  fetchFn: FetchLike = fetch,
  metaPollOptions?: MetaPollOptions,
  zernioOptions?: ZernioPublishOptions,
): Promise<PublishReceipt> {
  if (getPublishingConfig().transport === 'zernio') {
    const traced = instrumentFetch('zernio', fetchFn);
    return trackProviderCall(
      { provider: 'zernio', operation: `publish:${platformId}` },
      () => publishViaZernio(platformId, input, traced, { poll: zernioOptions?.poll, session: zernioOptions?.session ?? createZernioSession() }),
      (receipt) => ({ taskId: receipt.externalPostId }),
    );
  }
  const tracedFetch = instrumentFetch(platformId, fetchFn);
  const publish = (): Promise<PublishReceipt> => {
    switch (platformId) {
      case 'youtube':
        return publishToYouTube(input, tracedFetch);
      case 'tiktok':
        return publishToTikTok(input, tracedFetch);
      case 'instagram':
        return publishToInstagramReels(input, tracedFetch, metaPollOptions);
      case 'facebook':
        return publishToFacebookReels(input, tracedFetch);
    }
  };
  return trackProviderCall({ provider: platformId, operation: 'publish' }, publish, (receipt) => ({ taskId: receipt.externalPostId }));
}

export async function publishEpisodeToAll(
  input: PlatformPublishInput & { platforms?: PublishPlatformId[] },
  fetchFn: FetchLike = fetch,
  metaPollOptions?: MetaPollOptions,
  zernioPoll?: ZernioPollOptions,
): Promise<PublishAllOutcome[]> {
  const readiness = getAdminSettings().platformReadiness;
  const requested =
    input.platforms && input.platforms.length > 0
      ? Array.from(new Set(input.platforms.filter(isPublishPlatformId)))
      : PUBLISH_PLATFORM_IDS.filter((id) => readiness[id]);

  if (requested.length === 0) {
    throw publishError(
      400,
      'No publishing platforms are configured yet. Add credentials in Admin → Publishing Platforms.',
    );
  }

  // One session per call so the master is uploaded to Zernio once, not once per platform.
  const zernioOptions: ZernioPublishOptions = { poll: zernioPoll, session: createZernioSession() };
  const settled = await Promise.allSettled(
    requested.map((platformId) => publishEpisodeToPlatform(platformId, input, fetchFn, metaPollOptions, zernioOptions)),
  );

  return settled.map((result, idx) => {
    const platformId = requested[idx];
    if (result.status === 'fulfilled') {
      return { platformId, ok: true, receipt: result.value };
    }
    const err = result.reason as { statusCode?: number; message?: string };
    const isSafe = Boolean(err && typeof err.statusCode === 'number' && typeof err.message === 'string');
    // The editor only sees a generic message and a Reference here, so the cause must be in the log.
    if (!isSafe) logSwallowedError(result.reason, 'publish failed', { platformId });
    const safeMessage = isSafe ? String(err.message) : `Could not publish to ${platformId}.`;
    return { platformId, ok: false, error: safeMessage, correlationId: getCorrelationId() };
  });
}

export type { FetchLike, PlatformPublishInput, PublishAllOutcome, PublishMode } from './types';
export { publishError } from './types';
export type { ZernioPollOptions } from './zernio';
