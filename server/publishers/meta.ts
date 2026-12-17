import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { PublishReceipt } from '../../src/types/pipeline';
import { getCredential, getPublishingConfig } from '../adminSettings';
import { assertTrustedUploadUrl, publishError, safeJson, type FetchLike, type PlatformPublishInput } from './types';

const META_UPLOAD_HOST_RE = /(?:^|\.)(?:facebook\.com|fbcdn\.net|instagram\.com)$/i;
const NUMERIC_ID_RE = /^\d{5,32}$/;

export interface MetaPollOptions {
  maxAttempts?: number;
  intervalMs?: number;
}

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

export async function publishToInstagramReels(
  input: PlatformPublishInput,
  fetchFn: FetchLike = fetch,
  pollOptions: MetaPollOptions = {},
): Promise<PublishReceipt> {
  const token = getCredential('instagramAccessToken');
  const config = getPublishingConfig();
  const igUserId = config.instagramUserId.trim();
  const version = config.metaGraphVersion || 'v21.0';

  if (!token || !NUMERIC_ID_RE.test(igUserId)) {
    throw publishError(
      400,
      'Instagram Reels requires an Instagram Graph Access Token and numeric Professional Account ID in Admin → Publishing Platforms.',
    );
  }

  let fileBuffer: Buffer;
  try {
    fileBuffer = await fs.readFile(input.filePath);
  } catch {
    throw publishError(404, 'Master video file could not be read from disk.');
  }
  if (fileBuffer.length === 0) {
    throw publishError(400, 'Master video file is empty.');
  }

  // Step 1: Initialize resumable Reels container
  let createRes: Response;
  try {
    createRes = await fetchFn(`https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(igUserId)}/media`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        media_type: 'REELS',
        upload_type: 'resumable',
        caption: (input.pkg.instagramReels.caption || '').trim().slice(0, 2200),
        share_to_feed: true,
      }),
    });
  } catch {
    throw publishError(502, 'Could not reach Meta Graph API to create the Instagram Reels container.');
  }

  const created = await safeJson<{ id?: string; uri?: string }>(createRes);
  if (createRes.status === 401 || createRes.status === 403) {
    throw publishError(401, 'Meta rejected the Instagram access token or permissions (needs instagram_content_publish).');
  }
  if (createRes.status === 429) {
    throw publishError(429, 'Instagram Graph API publishing rate limit reached.');
  }
  if (!createRes.ok || !created?.id || !created?.uri) {
    throw publishError(502, `Instagram Reels container creation failed (HTTP ${createRes.status}).`);
  }

  const containerId = created.id.trim();
  const uploadUrl = assertTrustedUploadUrl(created.uri.trim(), META_UPLOAD_HOST_RE, 'Instagram');

  // Step 2: Upload binary MP4 to rupload endpoint
  let uploadRes: Response;
  try {
    uploadRes = await fetchFn(uploadUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: {
        Authorization: `OAuth ${token}`,
        offset: '0',
        file_size: String(fileBuffer.length),
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(fileBuffer),
    });
  } catch {
    throw publishError(502, 'Instagram Reels video upload timed out or dropped.');
  }
  if (!uploadRes.ok) {
    throw publishError(502, `Instagram Reels binary upload failed (HTTP ${uploadRes.status}).`);
  }

  // Step 3: Poll container status until FINISHED
  const maxAttempts = pollOptions.maxAttempts ?? 15;
  const intervalMs = pollOptions.intervalMs ?? 2_000;
  let ready = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let statusRes: Response;
    try {
      statusRes = await fetchFn(
        `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(containerId)}?fields=status_code`,
        {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { Authorization: `Bearer ${token}` },
        },
      );
    } catch {
      throw publishError(502, 'Lost contact with Meta Graph API while checking Instagram Reels processing.');
    }
    const statusBody = await safeJson<{ status_code?: string }>(statusRes);
    const code = statusBody?.status_code?.toUpperCase();
    if (code === 'FINISHED' || code === 'PUBLISHED') {
      ready = true;
      break;
    }
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw publishError(422, `Instagram rejected the uploaded video during processing (${code}). Check MP4 codec/aspect ratio.`);
    }
    if (attempt + 1 < maxAttempts) {
      await sleep(intervalMs);
    }
  }
  if (!ready) {
    throw publishError(504, 'Instagram Reels processing did not finish in time. Try publishing again shortly.');
  }

  // Step 4: Publish container
  let publishRes: Response;
  try {
    publishRes = await fetchFn(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ creation_id: containerId }),
      },
    );
  } catch {
    throw publishError(502, 'Could not reach Meta Graph API to publish the Instagram Reel.');
  }
  const published = await safeJson<{ id?: string }>(publishRes);
  if (!publishRes.ok || !published?.id) {
    throw publishError(502, `Instagram Reels media_publish failed (HTTP ${publishRes.status}).`);
  }

  return {
    id: `ig_${randomUUID().slice(0, 8)}`,
    platform: 'Instagram Reels',
    platformId: 'instagram',
    externalPostId: published.id.trim(),
    status: 'published',
    message: 'Published to Instagram Reels and shared to feed.',
    publishedAt: new Date().toISOString(),
  };
}

export async function publishToFacebookReels(
  input: PlatformPublishInput,
  fetchFn: FetchLike = fetch,
): Promise<PublishReceipt> {
  const token = getCredential('facebookPageAccessToken');
  const config = getPublishingConfig();
  const pageId = config.facebookPageId.trim();
  const version = config.metaGraphVersion || 'v21.0';

  if (!token || !NUMERIC_ID_RE.test(pageId)) {
    throw publishError(
      400,
      'Facebook Reels requires a Facebook Page Access Token and numeric Page ID in Admin → Publishing Platforms.',
    );
  }

  let fileBuffer: Buffer;
  try {
    fileBuffer = await fs.readFile(input.filePath);
  } catch {
    throw publishError(404, 'Master video file could not be read from disk.');
  }
  if (fileBuffer.length === 0) {
    throw publishError(400, 'Master video file is empty.');
  }

  const baseUrl = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(pageId)}/video_reels`;

  // Step 1: Start upload session
  let startRes: Response;
  try {
    startRes = await fetchFn(baseUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ upload_phase: 'start' }),
    });
  } catch {
    throw publishError(502, 'Could not reach Meta Graph API to start the Facebook Reels upload.');
  }

  const started = await safeJson<{ video_id?: string; upload_url?: string }>(startRes);
  if (startRes.status === 401 || startRes.status === 403) {
    throw publishError(401, 'Meta rejected the Facebook Page token or permissions (needs pages_manage_posts).');
  }
  if (startRes.status === 429) {
    throw publishError(429, 'Facebook Graph API rate limit reached.');
  }
  if (!startRes.ok || !started?.video_id || !started?.upload_url) {
    throw publishError(502, `Facebook Reels upload start failed (HTTP ${startRes.status}).`);
  }

  const videoId = started.video_id.trim();
  const uploadUrl = assertTrustedUploadUrl(started.upload_url.trim(), META_UPLOAD_HOST_RE, 'Facebook');

  // Step 2: Upload binary MP4
  let uploadRes: Response;
  try {
    uploadRes = await fetchFn(uploadUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: {
        Authorization: `OAuth ${token}`,
        offset: '0',
        file_size: String(fileBuffer.length),
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(fileBuffer),
    });
  } catch {
    throw publishError(502, 'Facebook Reels video upload timed out or dropped.');
  }
  if (!uploadRes.ok) {
    throw publishError(502, `Facebook Reels binary upload failed (HTTP ${uploadRes.status}).`);
  }

  // Step 3: Finish upload & publish (or save draft)
  const isDraft = input.mode === 'draft';
  let finishRes: Response;
  try {
    finishRes = await fetchFn(baseUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        upload_phase: 'finish',
        video_id: videoId,
        video_state: isDraft ? 'DRAFT' : 'PUBLISHED',
        description: (input.pkg.facebookReels.caption || '').trim().slice(0, 2200),
      }),
    });
  } catch {
    throw publishError(502, 'Could not reach Meta Graph API to finalize the Facebook Reel.');
  }

  if (!finishRes.ok) {
    throw publishError(502, `Facebook Reels publish finish failed (HTTP ${finishRes.status}).`);
  }

  return {
    id: `fb_${randomUUID().slice(0, 8)}`,
    platform: 'Facebook Reels',
    platformId: 'facebook',
    externalPostId: videoId,
    status: isDraft ? 'draft' : 'published',
    url: `https://www.facebook.com/reel/${encodeURIComponent(videoId)}`,
    message: isDraft ? 'Saved as a Facebook Reels draft.' : 'Published to Facebook Reels.',
    publishedAt: new Date().toISOString(),
  };
}
