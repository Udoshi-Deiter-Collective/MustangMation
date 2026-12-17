import type { PublishPlatformId } from '../../src/types/admin';
import type { PublishReceipt, PublishingPackage } from '../../src/types/pipeline';

export type FetchLike = typeof fetch;

export type PublishMode = 'default' | 'draft' | 'unlisted' | 'publish';

export interface PlatformPublishInput {
  topicCode: string;
  filename: string;
  filePath: string;
  pkg: PublishingPackage;
  durationSec?: number;
  mode?: PublishMode;
}

export interface PublishAllOutcome {
  platformId: PublishPlatformId;
  ok: boolean;
  receipt?: PublishReceipt;
  error?: string;
  correlationId?: string;
}

export function publishError(statusCode: number, message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

export function assertTrustedUploadUrl(rawUrl: string, allowedHostPattern: RegExp, platformLabel: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw publishError(502, `${platformLabel} returned an invalid upload endpoint.`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !allowedHostPattern.test(parsed.hostname)
  ) {
    throw publishError(502, `${platformLabel} returned an unexpected upload host.`);
  }
  return parsed.href;
}

export async function safeJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}
