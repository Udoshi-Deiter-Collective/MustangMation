import {
  parseReferenceUrl,
  type ReferenceLinkPreviewResponse,
  type ReferencePlatform,
} from '../src/utils/scriptReferences';
import { getCredential } from './adminSettings';

const MAX_OEMBED_BYTES = 128 * 1024;
const MAX_THUMBNAIL_BYTES = 512 * 1024;
const OEMBED_TIMEOUT_MS = 6000;
const THUMBNAIL_TIMEOUT_MS = 5000;

const THUMBNAIL_HOST_ALLOWLIST: Record<ReferencePlatform, RegExp> = {
  youtube: /^(?:i\d*\.ytimg\.com|img\.youtube\.com)$/i,
  tiktok: /(?:^|\.)(?:tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|tiktokv\.com|musical\.ly|byteoversea\.com|ibytedtos\.com)$/i,
  instagram: /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/i,
};

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function isAllowedThumbnailUrl(raw: string, platform: ReferencePlatform): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password || parsed.port) return false;
  return THUMBNAIL_HOST_ALLOWLIST[platform].test(parsed.hostname.toLowerCase());
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks, total);
}

async function fetchThumbnailDataUrl(
  rawUrl: string,
  platform: ReferencePlatform,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  if (!isAllowedThumbnailUrl(rawUrl, platform)) return undefined;
  try {
    const response = await fetchImpl(rawUrl, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(THUMBNAIL_TIMEOUT_MS),
      headers: { Accept: 'image/webp,image/jpeg,image/png' },
    });
    if (!response.ok) return undefined;
    const rawMime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!ALLOWED_IMAGE_MIMES.has(mime)) return undefined;
    const bytes = await readBoundedBytes(response, MAX_THUMBNAIL_BYTES);
    if (!bytes || bytes.length === 0) return undefined;
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

export interface FetchLinkPreviewOptions {
  fetchImpl?: typeof fetch;
  instagramToken?: string;
}

export async function fetchReferenceLinkPreview(
  rawUrl: string,
  options: FetchLinkPreviewOptions = {},
): Promise<ReferenceLinkPreviewResponse> {
  const parsed = parseReferenceUrl(rawUrl);
  if (!parsed) {
    throw Object.assign(
      new Error('Paste a valid YouTube, TikTok, or Instagram video/post URL.'),
      { statusCode: 400 },
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let endpoint: string;
  const headers: Record<string, string> = { Accept: 'application/json' };

  if (parsed.platform === 'youtube') {
    endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(parsed.url)}`;
  } else if (parsed.platform === 'tiktok') {
    endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(parsed.url)}`;
  } else {
    const token =
      options.instagramToken !== undefined
        ? options.instagramToken.trim()
        : (process.env.META_OEMBED_TOKEN?.trim() || getCredential('instagramAccessToken')?.trim() || '');
    if (!token) {
      return { ...parsed, metadataFetched: false };
    }
    endpoint = `https://graph.facebook.com/v22.0/instagram_oembed?url=${encodeURIComponent(parsed.url)}`;
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS),
      headers,
    });
    if (!response.ok) {
      return { ...parsed, metadataFetched: false };
    }
    const bytes = await readBoundedBytes(response, MAX_OEMBED_BYTES);
    if (!bytes) {
      return { ...parsed, metadataFetched: false };
    }
    const payload = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    const title = cleanString(payload.title, 300);
    const author = cleanString(payload.author_name, 120);
    const rawThumb = typeof payload.thumbnail_url === 'string' ? payload.thumbnail_url.trim() : '';
    const thumbnailDataUrl = rawThumb
      ? await fetchThumbnailDataUrl(rawThumb, parsed.platform, fetchImpl)
      : undefined;

    return {
      ...parsed,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      metadataFetched: Boolean(title || author || thumbnailDataUrl),
    };
  } catch {
    return { ...parsed, metadataFetched: false };
  }
}
