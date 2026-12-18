import { studioUserHeaders } from './studioRequest';
export interface StyleMedia {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';
  data: string;
}
export type ReferencePlatform = 'youtube' | 'tiktok' | 'instagram';
export const referencePlatforms = ['youtube', 'tiktok', 'instagram'] as const;
export const referenceLinkCount = 8;
export const referenceLinkNoteMaxLength = 500;
export interface ReferenceLink {
  id: string;
  url: string;
  platform: ReferencePlatform;
  videoId?: string;
  title?: string;
  author?: string;
  thumbnailDataUrl?: string;
  note: string;
  status: 'loading' | 'ready' | 'fallback';
}
export interface UploadedReferenceLink {
  url: string;
  platform: ReferencePlatform;
  title?: string;
  author?: string;
  note?: string;
}
export interface ScriptReferences { notes: string; media: StyleMedia[]; videoUris?: string[] }
export interface ReferenceDraft { notes: string; files: File[]; links?: ReferenceLink[] }
export const referenceTypes = ['text/plain', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'] as const;
export const referenceBytes = 20 * 1024 * 1024;
export const referenceCount = 16;
export const referenceNotesMaxLength = 32000;
export type ReferenceKind = 'image' | 'video' | 'text';
export interface UploadedReferences { notes: string; uploads: string[]; links?: UploadedReferenceLink[] }

export interface ParsedReferenceUrl {
  platform: ReferencePlatform;
  url: string;
  videoId?: string;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const TIKTOK_VIDEO_ID_RE = /^\d{10,25}$/;
const IG_SHORTCODE_RE = /^[A-Za-z0-9_-]{5,32}$/;

export function parseReferenceUrl(raw: string): ParsedReferenceUrl | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (host === 'youtu.be') {
    const id = segments[0];
    if (!id || !YOUTUBE_ID_RE.test(id)) return null;
    return { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, videoId: id };
  }

  if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
    if (segments[0] === 'watch') {
      const id = parsed.searchParams.get('v') ?? '';
      if (!YOUTUBE_ID_RE.test(id)) return null;
      return { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, videoId: id };
    }
    if ((segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live') && segments[1] && YOUTUBE_ID_RE.test(segments[1])) {
      const id = segments[1];
      const canonical = segments[0] === 'shorts'
        ? `https://www.youtube.com/shorts/${id}`
        : `https://www.youtube.com/watch?v=${id}`;
      return { platform: 'youtube', url: canonical, videoId: id };
    }
    return null;
  }

  if (host === 'tiktok.com' || host === 'www.tiktok.com' || host === 'm.tiktok.com') {
    // /@handle/video/1234567890
    if (segments.length >= 3 && segments[0].startsWith('@') && segments[1] === 'video' && TIKTOK_VIDEO_ID_RE.test(segments[2])) {
      const id = segments[2];
      return { platform: 'tiktok', url: `https://www.tiktok.com/${segments[0]}/video/${id}`, videoId: id };
    }
    // /v/1234567890 or /v/1234567890.html
    if (segments[0] === 'v' && segments[1]) {
      const id = segments[1].replace(/\.html$/i, '');
      if (TIKTOK_VIDEO_ID_RE.test(id)) {
        return { platform: 'tiktok', url: `https://www.tiktok.com/v/${id}`, videoId: id };
      }
    }
    // /t/shortcode
    if (segments[0] === 't' && segments[1] && /^[A-Za-z0-9_-]{6,24}$/.test(segments[1])) {
      return { platform: 'tiktok', url: `https://www.tiktok.com/t/${segments[1]}/` };
    }
    return null;
  }

  if ((host === 'vm.tiktok.com' || host === 'vt.tiktok.com') && segments[0] && /^[A-Za-z0-9_-]{6,24}$/.test(segments[0])) {
    return { platform: 'tiktok', url: `https://${host}/${segments[0]}/` };
  }

  if (host === 'instagram.com' || host === 'www.instagram.com' || host === 'm.instagram.com') {
    const kindIdx = segments[0] === 'reel' || segments[0] === 'reels' || segments[0] === 'p' || segments[0] === 'tv'
      ? 0
      : (segments[1] === 'reel' || segments[1] === 'reels' || segments[1] === 'p' ? 1 : -1);
    if (kindIdx === -1) return null;
    const rawKind = segments[kindIdx];
    const shortcode = segments[kindIdx + 1];
    if (!shortcode || !IG_SHORTCODE_RE.test(shortcode)) return null;
    const kind = rawKind === 'reels' ? 'reel' : rawKind;
    return { platform: 'instagram', url: `https://www.instagram.com/${kind}/${shortcode}/`, videoId: shortcode };
  }

  return null;
}

export function referencePlatformLabel(platform: ReferencePlatform): string {
  switch (platform) {
    case 'youtube':
      return 'YouTube';
    case 'tiktok':
      return 'TikTok';
    case 'instagram':
      return 'Instagram';
  }
}

export function referenceEmbedUrl(link: Pick<ReferenceLink, 'platform' | 'videoId'>): string | null {
  if (!link.videoId) return null;
  if (link.platform === 'youtube' && YOUTUBE_ID_RE.test(link.videoId)) {
    return `https://www.youtube-nocookie.com/embed/${link.videoId}`;
  }
  if (link.platform === 'tiktok' && TIKTOK_VIDEO_ID_RE.test(link.videoId)) {
    return `https://www.tiktok.com/embed/v2/${link.videoId}`;
  }
  return null;
}

export function classifyReferenceFile(file: Pick<File, 'name' | 'type'>): ReferenceKind | null {
  if (/\.txt$/i.test(file.name) || file.type === 'text/plain') return 'text';
  if (file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp') return 'image';
  if (file.type === 'video/mp4' || file.type === 'video/webm') return 'video';
  return null;
}

export function referenceExtensionLabel(file: Pick<File, 'name' | 'type'>): string {
  if (file.type === 'image/jpeg') return 'JPG';
  if (file.type === 'image/png') return 'PNG';
  if (file.type === 'image/webp') return 'WEBP';
  if (file.type === 'video/mp4') return 'MP4';
  if (file.type === 'video/webm') return 'WEBM';
  if (file.type === 'text/plain' || /\.txt$/i.test(file.name)) return 'TXT';
  const match = /\.([a-z0-9]+)$/i.exec(file.name);
  return match ? match[1].toUpperCase() : 'FILE';
}

export function formatReferenceBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

export function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export interface MergeReferenceResult {
  files: File[];
  addedCount: number;
  error: string;
}

export function mergeReferenceFiles(existing: File[], incoming: File[]): MergeReferenceResult {
  const next = [...existing];
  const seen = new Set(existing.map((f) => `${f.name}\0${f.size}\0${f.lastModified}`));
  const unsupported: string[] = [];
  const invalidSize: string[] = [];
  let duplicates = 0;
  let overflow = 0;
  let addedCount = 0;

  for (const file of incoming) {
    if (!classifyReferenceFile(file)) {
      unsupported.push(file.name);
      continue;
    }
    if (!file.size || file.size > referenceBytes) {
      invalidSize.push(file.name);
      continue;
    }
    const key = `${file.name}\0${file.size}\0${file.lastModified}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    if (next.length >= referenceCount) {
      overflow += 1;
      continue;
    }
    seen.add(key);
    next.push(file);
    addedCount += 1;
  }

  const issues: string[] = [];
  if (unsupported.length) {
    issues.push('Choose TXT, JPEG, PNG, WebP, MP4, or WebM files.');
  }
  if (invalidSize.length) {
    issues.push('Each sample must be nonempty and up to 20 MiB.');
  }
  if (overflow > 0) {
    issues.push(`Up to ${referenceCount} samples allowed (${overflow} skipped).`);
  }
  if (duplicates > 0) {
    issues.push(`${duplicates} duplicate ${duplicates === 1 ? 'file' : 'files'} already attached.`);
  }

  return { files: next, addedCount, error: issues.join(' ') };
}

export interface ReferenceLinkPreviewResponse extends ParsedReferenceUrl {
  title?: string;
  author?: string;
  thumbnailDataUrl?: string;
  metadataFetched: boolean;
}

export async function requestReferenceLinkPreview(url: string): Promise<ReferenceLinkPreviewResponse> {
  const endpoint = '/api/pipeline/script-reference/link-preview';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { ...studioUserHeaders(endpoint), 'X-Studio-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  if (!response.ok) {
    let message = `Could not inspect link (HTTP ${response.status}).`;
    try {
      const data = await response.json() as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // keep fallback message
    }
    throw new Error(message);
  }
  return await response.json() as ReferenceLinkPreviewResponse;
}

export async function prepareReferences(draft?: ReferenceDraft): Promise<UploadedReferences | undefined> {
  const links = draft?.links ?? [];
  if (!draft || (!draft.notes && !draft.files.length && !links.length)) return undefined;
  const uploads: string[] = [];
  const url = '/api/pipeline/script-reference';
  const headers = { ...studioUserHeaders(url), 'X-Studio-Request': '1', 'Content-Type': 'application/octet-stream' };
  for (const file of draft.files) {
    const mime = /\.txt$/i.test(file.name) ? 'text/plain' : file.type;
    const response = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Reference-Type': mime }, body: file });
    if (!response.ok) throw new Error('Could not upload ' + file.name + ' (HTTP ' + response.status + ').');
    uploads.push((await response.json()).id);
  }
  const uploadedLinks: UploadedReferenceLink[] = links.map((link) => ({
    url: link.url,
    platform: link.platform,
    ...(link.title ? { title: link.title.slice(0, 300) } : {}),
    ...(link.author ? { author: link.author.slice(0, 120) } : {}),
    ...(link.note.trim() ? { note: link.note.trim().slice(0, referenceLinkNoteMaxLength) } : {}),
  }));
  return { notes: draft.notes, uploads, ...(uploadedLinks.length ? { links: uploadedLinks } : {}) };
}
