import { createHash, randomUUID } from 'node:crypto';
import type { PublishPlatformId } from '../../src/types/admin';
import type { PublishReceipt } from '../../src/types/pipeline';
import { getPublishingConfig } from '../adminSettings';
import { publishError, type FetchLike, type PlatformPublishInput } from './types';
import { redactZernioText, zernioRequest, type ZernioSession } from './zernioClient';

export interface ZernioPollOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

interface ZernioTarget {
  platform?: string;
  status?: string;
  platformPostId?: string;
  platformPostUrl?: string;
  errorMessage?: string;
  errorCategory?: string;
}

interface ZernioPost {
  _id?: string;
  status?: string;
  platforms?: ZernioTarget[];
}

interface PlatformPlan {
  content: string;
  platformSpecificData: Record<string, unknown>;
  status: PublishReceipt['status'];
  message: string;
}

const LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
};
const RECEIPT_PLATFORM: Record<PublishPlatformId, PublishReceipt['platform']> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};
const TERMINAL = new Set(['published', 'failed', 'cancelled']);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function planYouTube(input: PlatformPublishInput): PlatformPlan {
  const config = getPublishingConfig();
  const visibility: 'unlisted' | 'private' | 'public' =
    input.mode === 'publish'
      ? 'public'
      : input.mode === 'draft'
        ? 'private'
        : input.mode === 'unlisted'
          ? 'unlisted'
          : config.youtubeDefaultPrivacy;
  const title = (input.pkg.youtubeShorts.title || `MustangMation ${input.topicCode}`).trim().slice(0, 100);
  const parts = [input.pkg.youtubeShorts.description?.trim() || ''];
  if (input.pkg.youtubeShorts.relatedVideoLink?.trim()) parts.push(`Related: ${input.pkg.youtubeShorts.relatedVideoLink.trim()}`);
  const content = parts.filter(Boolean).join('\n\n').slice(0, 5000);
  return {
    content,
    platformSpecificData: { title, visibility, categoryId: '27', madeForKids: false },
    status: visibility === 'public' ? 'published' : visibility === 'private' ? 'private' : 'unlisted_checking',
    message:
      visibility === 'unlisted'
        ? 'Uploaded as Unlisted via Zernio for YouTube copyright & Content ID check before going public.'
        : visibility === 'private'
          ? 'Uploaded as Private via Zernio.'
          : 'Published live to YouTube Shorts via Zernio.',
  };
}

function planTikTok(input: PlatformPublishInput): PlatformPlan {
  const mode =
    input.mode === 'draft'
      ? 'inbox_draft'
      : input.mode === 'unlisted'
        ? 'direct_private'
        : input.mode === 'publish'
          ? 'direct_public'
          : getPublishingConfig().tiktokDefaultMode;
  const base = {
    allowComment: true,
    allowDuet: true,
    allowStitch: true,
    contentPreviewConfirmed: true,
    expressConsentGiven: true,
    commercialContentType: 'none',
  };
  const content = (input.pkg.tiktok.caption || `MustangMation ${input.topicCode}`).trim().slice(0, 2200);
  const crp =
    typeof input.durationSec === 'number' && input.durationSec > 0 && input.durationSec <= 60
      ? ' Note: videos ≤60s are not Creator Rewards Program eligible.'
      : '';
  if (mode === 'direct_public') {
    return {
      content,
      platformSpecificData: { ...base, privacyLevel: 'PUBLIC_TO_EVERYONE' },
      status: 'published',
      message: `Published to TikTok via Zernio.${crp}`,
    };
  }
  const message =
    mode === 'direct_private'
      ? 'TikTok-for-Business connections can only post videos publicly through Zernio, so this went to TikTok drafts instead.'
      : 'Sent to TikTok drafts via Zernio — open TikTok to review and publish.';
  return { content, platformSpecificData: { ...base, draft: true }, status: 'draft', message: `${message}${crp}` };
}

function planInstagram(input: PlatformPublishInput): PlatformPlan {
  if (input.mode === 'draft') {
    throw publishError(400, 'Instagram has no draft mode via Zernio. Publish without draft mode or use the direct Instagram API.');
  }
  return {
    content: input.pkg.instagramReels.caption.trim().slice(0, 2200),
    platformSpecificData: { shareToFeed: true },
    status: 'published',
    message: 'Published to Instagram Reels via Zernio.',
  };
}

function planFacebook(input: PlatformPublishInput): PlatformPlan {
  const draft = input.mode === 'draft';
  return {
    content: input.pkg.facebookReels.caption.trim().slice(0, 2200),
    platformSpecificData: { contentType: 'reel', ...(draft ? { facebookSettings: { draft: true } } : {}) },
    status: draft ? 'draft' : 'published',
    message: draft ? 'Saved as a Facebook Reels draft via Zernio.' : 'Published to Facebook Reels via Zernio.',
  };
}

function planFor(platformId: PublishPlatformId, input: PlatformPublishInput): PlatformPlan {
  switch (platformId) {
    case 'youtube':
      return planYouTube(input);
    case 'tiktok':
      return planTikTok(input);
    case 'instagram':
      return planInstagram(input);
    case 'facebook':
      return planFacebook(input);
  }
}

async function resolveAccountId(platformId: PublishPlatformId, fetchFn: FetchLike, session: ZernioSession): Promise<string> {
  const configured = session.connection.accountIds[platformId];
  if (configured) return configured;
  const label = LABELS[platformId];
  const active = (await session.listAccounts(fetchFn, platformId)).filter(
    (a) => a.platform === platformId && a.isActive !== false,
  );
  if (active.length === 0) throw publishError(400, `Connect a ${label} account in the Zernio dashboard, then try again.`);
  if (active.length > 1) {
    throw publishError(400, `There are several ${label} accounts in Zernio; choose one in Account → Zernio.`);
  }
  return active[0]._id;
}

function pickTarget(post: ZernioPost, platformId: PublishPlatformId): ZernioTarget | undefined {
  const targets = Array.isArray(post.platforms) ? post.platforms : [];
  return targets.find((t) => t.platform === platformId) ?? targets[0];
}

async function pollUntilTerminal(
  fetchFn: FetchLike, key: string, postId: string, platformId: PublishPlatformId, first: ZernioTarget | undefined, poll: ZernioPollOptions,
): Promise<ZernioTarget | undefined> {
  const intervalMs = poll.intervalMs ?? 5_000;
  const deadline = Date.now() + (poll.timeoutMs ?? 60_000);
  let target = first;
  while (!(target?.status && TERMINAL.has(target.status)) && Date.now() < deadline) {
    const body = await zernioRequest<{ post?: ZernioPost }>(
      fetchFn, key, `/posts/${encodeURIComponent(postId)}`, { method: 'GET' }, 'checking post status',
    );
    target = body.post ? pickTarget(body.post, platformId) : target;
    if (target?.status && TERMINAL.has(target.status)) break;
    await sleep(intervalMs);
  }
  return target;
}

function httpsUrlOrUndefined(raw: string | undefined): string | undefined {
  try {
    return raw && new URL(raw).protocol === 'https:' ? raw : undefined;
  } catch {
    return undefined;
  }
}

export async function publishViaZernio(
  platformId: PublishPlatformId,
  input: PlatformPublishInput,
  fetchFn: FetchLike,
  opts: { poll?: ZernioPollOptions; session: ZernioSession },
): Promise<PublishReceipt> {
  const key = opts.session.connection.apiKey;
  const label = LABELS[platformId];
  // Mode validation first: an invalid mode must not cost an upload.
  const plan = planFor(platformId, input);
  const accountId = await resolveAccountId(platformId, fetchFn, opts.session);
  const publicUrl = await opts.session.uploadMaster(input, fetchFn);

  const idempotencyKey = createHash('sha256').update(`${publicUrl}|${platformId}|${accountId}`).digest('hex');
  const created = await zernioRequest<{ post?: ZernioPost }>(
    fetchFn,
    key,
    '/posts',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: {
        content: plan.content,
        mediaItems: [{ type: 'video', url: publicUrl }],
        platforms: [{ platform: platformId, accountId, platformSpecificData: plan.platformSpecificData }],
        publishNow: true,
      },
    },
    `publishing to ${label}`,
  );
  const post = created.post;
  if (!post || typeof post._id !== 'string' || !post._id) throw publishError(502, 'Zernio did not return a post id.');
  const postId = post._id;

  const target = await pollUntilTerminal(fetchFn, key, postId, platformId, pickTarget(post, platformId), opts.poll ?? {});
  if (target?.status === 'failed' || target?.status === 'cancelled') {
    const reason = redactZernioText(target.errorMessage ?? target.errorCategory ?? 'unknown error', key);
    throw publishError(502, `Zernio could not publish to ${label}: ${reason}`);
  }

  const published = target?.status === 'published';
  const crp = plan.message.includes('Creator Rewards') ? ' Note: videos ≤60s are not Creator Rewards Program eligible.' : '';
  const message = published
    ? `${plan.message} Zernio post ${postId}.`
    : `Submitted via Zernio; still processing (Zernio post ${postId}).${crp}`;
  return {
    id: `zn_${randomUUID().slice(0, 8)}`,
    platform: RECEIPT_PLATFORM[platformId],
    platformId,
    externalPostId: target?.platformPostId?.trim() || postId,
    zernioPostId: postId,
    status: plan.status,
    url: published ? httpsUrlOrUndefined(target?.platformPostUrl) : undefined,
    message,
    publishedAt: new Date().toISOString(),
  };
}
