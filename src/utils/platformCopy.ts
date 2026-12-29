import type { PublishPlatformId } from '../types/admin';
import type { PublishingPackage, Stage5PublishOutput } from '../types/pipeline';
import { emptyTelemetry } from './telemetryRows';
import { requiredLine } from '../campaign/direction';

export const POST_LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};
export const POST_CHANNELS = Object.keys(POST_LABELS) as PublishPlatformId[];

// These are the adapter limits used by both supported transports.
export function postLimit(id: PublishPlatformId) {
  return id === 'youtube' ? 5000 : 2200;
}
export function captionFor(pkg: PublishingPackage, id: PublishPlatformId) {
  switch (id) {
    case 'youtube':
      return pkg.youtubeShorts.description;
    case 'tiktok':
      return pkg.tiktok.caption;
    case 'instagram':
      return pkg.instagramReels.caption;
    case 'facebook':
      return pkg.facebookReels.caption;
  }
}
export function setCaption(pkg: PublishingPackage, id: PublishPlatformId, caption: string): PublishingPackage {
  switch (id) {
    case 'youtube':
      return { ...pkg, youtubeShorts: { ...pkg.youtubeShorts, description: caption } };
    case 'tiktok':
      return { ...pkg, tiktok: { ...pkg.tiktok, caption } };
    case 'instagram':
      return { ...pkg, instagramReels: { ...pkg.instagramReels, caption } };
    case 'facebook':
      return { ...pkg, facebookReels: { ...pkg.facebookReels, caption } };
  }
}
export function sharedCaption(pkg: PublishingPackage, caption: string) {
  return POST_CHANNELS.reduce((next, id) => setCaption(next, id, caption), pkg);
}
export function publishText(pkg: PublishingPackage, id: PublishPlatformId) {
  const copy = captionFor(pkg, id).trim();
  const link = id === 'youtube' && pkg.youtubeShorts.relatedVideoLink.trim();
  return link ? [copy, 'Related: ' + link].filter(Boolean).join('\n\n') : copy;
}
export function postIssue(pkg: PublishingPackage, id: PublishPlatformId, required = '') {
  const limit = postLimit(id);
  const length = publishText(pkg, id).length;
  if (id === 'youtube' && !pkg.youtubeShorts.title.trim()) return 'Give the YouTube post a title.';
  if (id === 'tiktok' && !length) return 'Give the TikTok post a caption.';
  if (id === 'youtube' && pkg.youtubeShorts.title.trim().length > 100)
    return 'Shorten the YouTube title to 100 characters.';
  if (length > limit) return 'Shorten the ' + POST_LABELS[id] + ' post by ' + (length - limit) + ' characters.';
  if (required && !captionFor(pkg, id).includes(required))
    return 'Restore the required wording for ' + POST_LABELS[id] + '.';
  return '';
}

/** Seed editable channel copy only from public messaging, without the private planning notes. */
export function draftPosts(title: string, copy: string, brief = '', slotDay = 1): Stage5PublishOutput {
  const text = copy.trim() || title.trim();
  const required = requiredLine(brief);
  const caption = required && !text.includes(required) ? text + '\n' + required : text;
  return {
    generatedAt: new Date().toISOString(),
    package: {
      tiktok: { caption, pinnedComment: '' },
      youtubeShorts: { title: title.trim(), description: caption, relatedVideoLink: '' },
      instagramReels: { caption, coverFrameSpec: 'Opening frame' },
      facebookReels: { caption, fastTrackSlotDay: Math.min(30, Math.max(1, slotDay)) },
    },
    telemetry: emptyTelemetry(),
    feedbackActions: [],
  };
}
