import type { PublishPlatformId, PublishTransport, PublishingAccountConfig } from '../types/admin';
import type { PublishReceipt } from '../types/pipeline';

export interface PublishDefaults {
  youtube: PublishingAccountConfig['youtubeDefaultPrivacy'];
  tiktok: PublishingAccountConfig['tiktokDefaultMode'];
}

export interface NextStep {
  text: string;
  link?: { href: string; label: string };
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function joinNames(names: string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What is left to do before people can see this upload; null once it is live, or when it failed. */
export function receiptNextStep(receipt: PublishReceipt): NextStep | null {
  if (receipt.status === 'published' || receipt.status === 'failed') return null;
  if (receipt.platformId === 'youtube') {
    const link = YOUTUBE_ID.test(receipt.externalPostId)
      ? { href: `https://studio.youtube.com/video/${receipt.externalPostId}/edit`, label: 'Open in YouTube Studio' }
      : undefined;
    return { text: 'Check there are no copyright claims, then set Visibility to Public.', link };
  }
  if (receipt.platformId === 'tiktok') {
    return receipt.status === 'draft'
      ? { text: 'Open the TikTok app, find the draft in your Inbox, check the caption, then post it.' }
      : { text: 'Open the video in the TikTok app and change who can watch it to Everyone.' };
  }
  return { text: `Open ${receipt.platform} and publish the draft.` };
}

const STATE_WORDS: Record<PublishReceipt['status'], string> = {
  unlisted_checking: 'unlisted', private: 'private', draft: 'in drafts', published: 'live', failed: 'not uploaded',
};

/** One sentence naming what is live and what is not, so "uploaded" is never read as "public". */
export function publishSummary(receipts: readonly PublishReceipt[]): { message: string; pending: PublishReceipt[] } {
  const live = receipts.filter((r) => r.status === 'published').map((r) => r.platform);
  const pending = receipts.filter((r) => receiptNextStep(r) !== null);
  const parts = [
    ...(live.length > 0 ? [`Live on ${joinNames(live)}.`] : []),
    ...(pending.length > 0 ? [`Not public yet: ${joinNames(pending.map((r) => `${r.platform} (${STATE_WORDS[r.status]})`))}.`] : []),
  ];
  return { message: parts.join(' ') || 'Nothing was published.', pending };
}

/** Platforms whose newest upload was not public. The studio cannot see changes made on the platform afterwards. */
export function notPublicWhenUploaded(receipts: readonly PublishReceipt[] = []): PublishReceipt[] {
  const newest = new Map<PublishPlatformId, PublishReceipt>();
  for (const receipt of receipts) {
    if (receipt.status === 'failed') continue;
    const known = newest.get(receipt.platformId);
    if (!known || Date.parse(receipt.publishedAt) > Date.parse(known.publishedAt)) newest.set(receipt.platformId, receipt);
  }
  return [...newest.values()].filter((r) => receiptNextStep(r) !== null);
}

/** Where a publish from Stage 5 will land, following the same defaults as the server's publishers. */
export function publishDestination(
  platformId: PublishPlatformId, defaults: PublishDefaults | undefined, transport: PublishTransport | undefined,
): { label: string; isPublic: boolean } | null {
  if (platformId === 'instagram' || platformId === 'facebook') return { label: 'Goes public right away', isPublic: true };
  if (!defaults) return null;
  if (platformId === 'youtube') {
    return { label: defaults.youtube === 'private' ? 'Uploads as Private' : 'Uploads as Unlisted. You make it public in YouTube Studio', isPublic: false };
  }
  if (defaults.tiktok === 'direct_public') return { label: 'Goes public right away', isPublic: true };
  if (defaults.tiktok === 'direct_private' && transport !== 'zernio') return { label: 'Posts as Private', isPublic: false };
  return { label: 'Goes to your TikTok drafts. You post it from the app', isPublic: false };
}
