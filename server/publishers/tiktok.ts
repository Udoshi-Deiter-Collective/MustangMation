import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { PublishReceipt } from '../../src/types/pipeline';
import { getCredential, getPublishingConfig } from '../adminSettings';
import { assertTrustedUploadUrl, publishError, safeJson, type FetchLike, type PlatformPublishInput } from './types';

const TIKTOK_UPLOAD_HOST_RE = /(?:^|\.)(?:tiktokapis\.com|tiktokv\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktok\.com)$/i;
const SINGLE_CHUNK_MAX = 64 * 1024 * 1024;
const STANDARD_CHUNK_SIZE = 10 * 1024 * 1024;
const MIN_FINAL_CHUNK = 5 * 1024 * 1024;

export interface TikTokTokenResult {
  accessToken: string;
  refreshed: boolean;
}

export async function resolveTikTokAccessToken(
  fetchFn: FetchLike = fetch,
  forceRefresh = false,
): Promise<TikTokTokenResult> {
  const direct = getCredential('tiktokAccessToken');
  if (direct && !forceRefresh) {
    return { accessToken: direct, refreshed: false };
  }

  const clientKey = getCredential('tiktokClientKey');
  const clientSecret = getCredential('tiktokClientSecret');
  const refreshToken = getCredential('tiktokRefreshToken');
  if (!clientKey || !clientSecret || !refreshToken) {
    if (direct) return { accessToken: direct, refreshed: false };
    throw publishError(
      400,
      'TikTok requires an Access Token (or Client Key, Client Secret, and Refresh Token) in Admin → Publishing Platforms.',
    );
  }

  let response: Response;
  try {
    response = await fetchFn('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }).toString(),
    });
  } catch {
    throw publishError(502, 'Could not reach TikTok OAuth to refresh the access token.');
  }

  const body = await safeJson<{ access_token?: string; error?: string }>(response);
  if (response.status === 400 || response.status === 401 || response.status === 403 || body?.error) {
    throw publishError(401, 'TikTok rejected the OAuth credentials or refresh token. Re-authorize in Admin.');
  }
  if (!response.ok || !body?.access_token) {
    throw publishError(502, `TikTok OAuth returned HTTP ${response.status}.`);
  }

  return { accessToken: body.access_token, refreshed: true };
}

function buildChunkPlan(fileSize: number): { chunkSize: number; ranges: Array<{ start: number; end: number }> } {
  if (fileSize <= SINGLE_CHUNK_MAX) {
    return { chunkSize: fileSize, ranges: [{ start: 0, end: fileSize }] };
  }
  const chunkSize = STANDARD_CHUNK_SIZE;
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;
  while (offset < fileSize) {
    const remaining = fileSize - offset;
    if (remaining <= chunkSize || remaining - chunkSize < MIN_FINAL_CHUNK) {
      ranges.push({ start: offset, end: fileSize });
      break;
    }
    ranges.push({ start: offset, end: offset + chunkSize });
    offset += chunkSize;
  }
  return { chunkSize, ranges };
}

interface TikTokInitResponse {
  data?: { publish_id?: string; upload_url?: string };
  error?: { code?: string; message?: string };
}

async function initTikTokUpload(
  accessToken: string,
  endpoint: string,
  payload: Record<string, unknown>,
  fetchFn: FetchLike,
): Promise<Response> {
  try {
    return await fetchFn(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw publishError(502, 'Could not reach TikTok Content Posting API.');
  }
}

export async function publishToTikTok(
  input: PlatformPublishInput,
  fetchFn: FetchLike = fetch,
): Promise<PublishReceipt> {
  const config = getPublishingConfig();

  let fileBuffer: Buffer;
  try {
    fileBuffer = await fs.readFile(input.filePath);
  } catch {
    throw publishError(404, 'Master video file could not be read from disk.');
  }
  if (fileBuffer.length === 0) {
    throw publishError(400, 'Master video file is empty.');
  }

  const effectiveMode =
    input.mode === 'draft'
      ? 'inbox_draft'
      : input.mode === 'unlisted'
        ? 'direct_private'
        : input.mode === 'publish'
          ? 'direct_public'
          : config.tiktokDefaultMode;

  const { chunkSize, ranges } = buildChunkPlan(fileBuffer.length);
  const endpoint =
    effectiveMode === 'inbox_draft'
      ? 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/'
      : 'https://open.tiktokapis.com/v2/post/publish/video/init/';

  const sourceInfo = {
    source: 'FILE_UPLOAD',
    video_size: fileBuffer.length,
    chunk_size: chunkSize,
    total_chunk_count: ranges.length,
  };

  const payload: Record<string, unknown> =
    effectiveMode === 'inbox_draft'
      ? { source_info: sourceInfo }
      : {
          post_info: {
            title: (input.pkg.tiktok.caption || `MustangMation ${input.topicCode}`).trim().slice(0, 2200),
            privacy_level: effectiveMode === 'direct_public' ? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY',
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
          },
          source_info: sourceInfo,
        };

  let token = await resolveTikTokAccessToken(fetchFn, false);
  let initRes = await initTikTokUpload(token.accessToken, endpoint, payload, fetchFn);
  if (initRes.status === 401 && !token.refreshed) {
    const canRefresh =
      Boolean(getCredential('tiktokClientKey')) &&
      Boolean(getCredential('tiktokClientSecret')) &&
      Boolean(getCredential('tiktokRefreshToken'));
    if (canRefresh) {
      token = await resolveTikTokAccessToken(fetchFn, true);
      initRes = await initTikTokUpload(token.accessToken, endpoint, payload, fetchFn);
    }
  }

  const initBody = await safeJson<TikTokInitResponse>(initRes);
  if (initRes.status === 401 || initRes.status === 403) {
    throw publishError(
      401,
      'TikTok rejected the token or scope. Ensure video.upload (drafts) or video.publish (direct post) is approved.',
    );
  }
  if (initRes.status === 429) {
    throw publishError(429, 'TikTok Content Posting API rate limit reached.');
  }
  if (!initRes.ok || (initBody?.error?.code && initBody.error.code !== 'ok')) {
    const code = initBody?.error?.code;
    if (code === 'unaudited_client_can_only_post_to_private_accounts') {
      throw publishError(
        403,
        'Unaudited TikTok apps can only post to private accounts or Inbox Drafts. Switch TikTok default mode to Inbox Draft in Admin.',
      );
    }
    throw publishError(502, `TikTok upload initialization failed (${code ?? `HTTP ${initRes.status}`}).`);
  }

  const publishId = initBody?.data?.publish_id?.trim();
  const rawUploadUrl = initBody?.data?.upload_url?.trim();
  if (!publishId || !rawUploadUrl) {
    throw publishError(502, 'TikTok did not return a publish_id and upload_url.');
  }
  const uploadUrl = assertTrustedUploadUrl(rawUploadUrl, TIKTOK_UPLOAD_HOST_RE, 'TikTok');

  for (const { start, end } of ranges) {
    const slice = fileBuffer.subarray(start, end);
    let chunkRes: Response;
    try {
      chunkRes = await fetchFn(uploadUrl, {
        method: 'PUT',
        redirect: 'error',
        signal: AbortSignal.timeout(180_000),
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${end - 1}/${fileBuffer.length}`,
        },
        body: new Uint8Array(slice),
      });
    } catch {
      throw publishError(502, 'TikTok video chunk upload timed out or dropped.');
    }
    if (![200, 201, 206].includes(chunkRes.status)) {
      throw publishError(502, `TikTok chunk transfer failed (HTTP ${chunkRes.status}).`);
    }
  }

  const crpNote =
    typeof input.durationSec === 'number' && input.durationSec > 0 && input.durationSec <= 60
      ? ' Note: videos ≤60s are not Creator Rewards Program eligible.'
      : '';

  const status: PublishReceipt['status'] =
    effectiveMode === 'direct_public' ? 'published' : effectiveMode === 'direct_private' ? 'private' : 'draft';

  const baseMessage =
    effectiveMode === 'inbox_draft'
      ? 'Delivered to TikTok App Inbox as a draft — open TikTok to review captions & publish.'
      : effectiveMode === 'direct_private'
        ? 'Uploaded directly to TikTok as Private (SELF_ONLY).'
        : 'Published directly to TikTok.';

  return {
    id: `tt_${randomUUID().slice(0, 8)}`,
    platform: 'TikTok',
    platformId: 'tiktok',
    externalPostId: publishId,
    status,
    message: `${baseMessage}${crpNote}`,
    publishedAt: new Date().toISOString(),
  };
}
