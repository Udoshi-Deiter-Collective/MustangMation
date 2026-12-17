import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { PublishReceipt } from '../../src/types/pipeline';
import { getCredential, getPublishingConfig } from '../adminSettings';
import { assertTrustedUploadUrl, publishError, safeJson, type FetchLike, type PlatformPublishInput } from './types';

const GOOGLE_UPLOAD_HOST_RE = /(?:^|\.)googleapis\.com$/i;

export interface YouTubeOAuthTokens {
  accessToken: string;
  expiresIn?: number;
}

export async function exchangeYouTubeAccessToken(fetchFn: FetchLike = fetch): Promise<YouTubeOAuthTokens> {
  const clientId = getCredential('youtubeClientId');
  const clientSecret = getCredential('youtubeClientSecret');
  const refreshToken = getCredential('youtubeRefreshToken');
  if (!clientId || !clientSecret || !refreshToken) {
    throw publishError(
      400,
      'YouTube requires OAuth Client ID, Client Secret, and Refresh Token in Admin → Publishing Platforms.',
    );
  }

  let response: Response;
  try {
    response = await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
    });
  } catch {
    throw publishError(502, 'Could not reach Google OAuth to refresh the YouTube token.');
  }

  const body = await safeJson<{ access_token?: string; expires_in?: number; error?: string }>(response);
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw publishError(
      401,
      'Google rejected the YouTube OAuth credentials or refresh token. Re-authorize in Admin → Publishing Platforms.',
    );
  }
  if (!response.ok || !body?.access_token) {
    throw publishError(502, `Google OAuth returned HTTP ${response.status} while refreshing the YouTube token.`);
  }
  return { accessToken: body.access_token, expiresIn: body.expires_in };
}

export async function publishToYouTube(
  input: PlatformPublishInput,
  fetchFn: FetchLike = fetch,
): Promise<PublishReceipt> {
  const { accessToken } = await exchangeYouTubeAccessToken(fetchFn);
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

  const privacyStatus: 'unlisted' | 'private' | 'public' =
    input.mode === 'publish'
      ? 'public'
      : input.mode === 'draft'
        ? 'private'
        : input.mode === 'unlisted'
          ? 'unlisted'
          : config.youtubeDefaultPrivacy;

  const title = (input.pkg.youtubeShorts.title || `MustangMation ${input.topicCode}`).trim().slice(0, 100);
  const descriptionParts = [input.pkg.youtubeShorts.description?.trim() || ''];
  if (input.pkg.youtubeShorts.relatedVideoLink?.trim()) {
    descriptionParts.push(`Related: ${input.pkg.youtubeShorts.relatedVideoLink.trim()}`);
  }
  const description = descriptionParts.filter(Boolean).join('\n\n').slice(0, 5000);

  let initRes: Response;
  try {
    initRes = await fetchFn(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(fileBuffer.length),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify({
          snippet: {
            title,
            description,
            categoryId: '27',
          },
          status: {
            privacyStatus,
            selfDeclaredMadeForKids: false,
          },
        }),
      },
    );
  } catch {
    throw publishError(502, 'Could not reach YouTube Data API to initiate the upload.');
  }

  if (initRes.status === 401 || initRes.status === 403) {
    throw publishError(401, 'YouTube rejected the OAuth token or youtube.upload scope. Check Admin.');
  }
  if (initRes.status === 429) {
    throw publishError(429, 'YouTube Data API daily quota limit reached.');
  }
  if (!initRes.ok) {
    throw publishError(502, `YouTube upload initialization failed (HTTP ${initRes.status}).`);
  }

  const rawLocation = initRes.headers.get('location') ?? initRes.headers.get('Location');
  if (!rawLocation) {
    throw publishError(502, 'YouTube did not return a resumable upload Location header.');
  }
  const uploadUrl = assertTrustedUploadUrl(rawLocation, GOOGLE_UPLOAD_HOST_RE, 'YouTube');

  let uploadRes: Response;
  try {
    uploadRes = await fetchFn(uploadUrl, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(fileBuffer.length),
      },
      body: new Uint8Array(fileBuffer),
    });
  } catch {
    throw publishError(502, 'YouTube video upload timed out or dropped before completion.');
  }

  if (!uploadRes.ok) {
    throw publishError(502, `YouTube video transfer failed (HTTP ${uploadRes.status}).`);
  }

  const uploaded = await safeJson<{ id?: string }>(uploadRes);
  const videoId = uploaded?.id?.trim();
  if (!videoId) {
    throw publishError(502, 'YouTube completed the transfer without returning a video ID.');
  }

  const status: PublishReceipt['status'] =
    privacyStatus === 'public' ? 'published' : privacyStatus === 'private' ? 'private' : 'unlisted_checking';

  const message =
    privacyStatus === 'unlisted'
      ? 'Uploaded as Unlisted for YouTube copyright & Content ID check before going public.'
      : privacyStatus === 'private'
        ? 'Uploaded as Private in YouTube Studio.'
        : 'Published live to YouTube Shorts.';

  return {
    id: `yt_${randomUUID().slice(0, 8)}`,
    platform: 'YouTube Shorts',
    platformId: 'youtube',
    externalPostId: videoId,
    status,
    url: `https://youtube.com/shorts/${encodeURIComponent(videoId)}`,
    message,
    publishedAt: new Date().toISOString(),
  };
}
