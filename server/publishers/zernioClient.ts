import fs from 'node:fs/promises';
import path from 'node:path';
import { getCredential } from '../adminSettings';
import { assertTrustedUploadUrl, publishError, safeJson, type FetchLike, type PlatformPublishInput } from './types';

export const ZERNIO_API_BASE = 'https://zernio.com/api/v1';
const ZERNIO_UPLOAD_HOST_RE = /(?:^|\.)r2\.cloudflarestorage\.com$/i;
const ZERNIO_MEDIA_HOST_RE = /(?:^|\.)zernio\.com$/i;

export interface ZernioAccount {
  _id: string;
  platform: string;
  username?: string;
  displayName?: string;
  isActive?: boolean;
}

export interface ZernioSession {
  uploadMaster(input: PlatformPublishInput, fetchFn: FetchLike): Promise<string>;
  listAccounts(fetchFn: FetchLike, platform: string): Promise<ZernioAccount[]>;
}

export function requireZernioKey(): string {
  const key = getCredential('zernio');
  if (!key) throw publishError(400, 'Zernio publishing needs a Zernio API Key in Admin → Publishing Platforms.');
  return key;
}

/** Upstream text is untrusted: strip the key, collapse whitespace and cap the length before it reaches editors or logs. */
export function redactZernioText(raw: unknown, key: string): string {
  let text = String(raw);
  if (key) text = text.split(key).join('[redacted]');
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export interface ZernioRequestInit {
  method: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

function mapZernioHttpError(status: number, label: string, errorText: unknown, key: string): Error {
  if (status === 401) return publishError(401, 'Zernio rejected the API key. Update it in Admin → Publishing Platforms.');
  if (status === 402 || status === 403) {
    return publishError(403, `Zernio plan or quota does not allow this request (HTTP ${status}).`);
  }
  if (status === 429) return publishError(429, 'Zernio rate limit reached. Try again shortly.');
  if (status === 400 || status === 409 || status === 422) {
    return publishError(
      status === 409 ? 409 : 400,
      `Zernio rejected the request: ${redactZernioText(errorText ?? 'no details', key)}`,
    );
  }
  return publishError(502, `Zernio returned HTTP ${status} while ${label}.`);
}

/** Path-only on purpose: the Bearer key can then only ever be sent to ZERNIO_API_BASE. */
export async function zernioRequest<T>(
  fetchFn: FetchLike,
  requestPath: string,
  init: ZernioRequestInit,
  label: string,
): Promise<T> {
  if (!requestPath.startsWith('/')) throw new Error('Zernio request path must start with "/".');
  const key = requireZernioKey();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
    ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...init.headers,
  };
  let response: Response;
  try {
    response = await fetchFn(`${ZERNIO_API_BASE}${requestPath}`, {
      method: init.method,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw publishError(502, `Could not reach Zernio while ${label}.`);
  }
  const body = await safeJson<T & { error?: unknown }>(response);
  if (!response.ok) throw mapZernioHttpError(response.status, label, body?.error, key);
  if (body === null) throw publishError(502, `Zernio returned an unreadable response while ${label}.`);
  return body;
}

export async function listZernioAccounts(fetchFn: FetchLike, platform?: string): Promise<ZernioAccount[]> {
  const query = platform ? `?platform=${encodeURIComponent(platform)}` : '';
  const body = await zernioRequest<{ accounts?: unknown }>(fetchFn, `/accounts${query}`, { method: 'GET' }, 'listing accounts');
  if (!Array.isArray(body.accounts)) return [];
  return body.accounts.filter(
    (a): a is ZernioAccount =>
      !!a && typeof a === 'object' && typeof (a as ZernioAccount)._id === 'string' && typeof (a as ZernioAccount).platform === 'string',
  );
}

async function uploadMaster(input: PlatformPublishInput, fetchFn: FetchLike): Promise<string> {
  let buffer: Buffer;
  try {
    buffer = await fs.readFile(input.filePath);
  } catch {
    throw publishError(404, 'Master video file could not be read from disk.');
  }
  if (buffer.length === 0) throw publishError(400, 'Master video file is empty.');
  const filename = path.basename(input.filename).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128) || 'master.mp4';

  const presign = await zernioRequest<{ uploadUrl?: unknown; publicUrl?: unknown }>(
    fetchFn,
    '/media/presign',
    { method: 'POST', body: { filename, contentType: 'video/mp4', size: buffer.length } },
    'requesting an upload URL',
  );
  const uploadUrl = assertTrustedUploadUrl(String(presign.uploadUrl ?? ''), ZERNIO_UPLOAD_HOST_RE, 'Zernio');
  const publicUrl = assertTrustedUploadUrl(String(presign.publicUrl ?? ''), ZERNIO_MEDIA_HOST_RE, 'Zernio');

  let putRes: Response;
  try {
    // Presigned URL: no Authorization header, the key must not reach the storage host.
    putRes = await fetchFn(uploadUrl, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buffer.length) },
      body: new Uint8Array(buffer),
    });
  } catch {
    throw publishError(502, 'Zernio media upload timed out or dropped.');
  }
  if (!putRes.ok) throw publishError(502, `Zernio media upload failed (HTTP ${putRes.status}).`);
  return publicUrl;
}

/** Memoizes per call so the platforms of one publishEpisodeToAll share a single upload and account lookup. */
export function createZernioSession(): ZernioSession {
  const uploads = new Map<string, Promise<string>>();
  const accounts = new Map<string, Promise<ZernioAccount[]>>();
  return {
    uploadMaster(input, fetchFn) {
      let pending = uploads.get(input.filePath);
      if (!pending) {
        pending = uploadMaster(input, fetchFn);
        uploads.set(input.filePath, pending);
      }
      return pending;
    },
    listAccounts(fetchFn, platform) {
      let pending = accounts.get(platform);
      if (!pending) {
        pending = listZernioAccounts(fetchFn, platform);
        accounts.set(platform, pending);
      }
      return pending;
    },
  };
}
