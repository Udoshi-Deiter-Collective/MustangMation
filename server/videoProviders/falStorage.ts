/**
 * Files a fal.ai model reads as input. They go to fal's CDN, where anyone holding the link can open them until they
 * expire or are deleted, so the links are treated like secrets: never logged, never shown.
 *
 * Uploading is free and is not the paid call. https://fal.ai/docs/documentation/model-apis/fal-cdn
 */
import { logSwallowedError } from '../logger';
import { providerError, providerFetch, requireCredential } from '../providerClient';
import { trackProviderCall } from '../providerLog';

export const FAL_LABEL = 'fal.ai';
export const FAL_REST = 'https://rest.fal.ai';
export const FAL_UPLOAD_EXPIRY_SEC = 86_400;
const UPLOAD_TIMEOUT_MS = 180_000;
const DELETE_TIMEOUT_MS = 15_000;

export const falHeaders = (): Record<string, string> => ({ Authorization: `Key ${requireCredential('fal', FAL_LABEL)}`, 'Content-Type': 'application/json' });

export interface FalUpload { bytes: Buffer; contentType: string; fileName: string }

function safeLink(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw providerError(502, 'fal.ai did not return a usable upload address. Nothing was charged.', { category: 'failed', retryable: true });
  }
  return url.href;
}

/** Returns the link the model reads the file from. */
export async function uploadToFalCdn({ bytes, contentType, fileName }: FalUpload, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<string> {
  const lifecycle = JSON.stringify({ expiration_duration_seconds: FAL_UPLOAD_EXPIRY_SEC });
  return trackProviderCall({ provider: 'fal', operation: 'upload' }, async () => {
    const answer = await providerFetch(FAL_LABEL, `${FAL_REST}/storage/upload/initiate?storage_type=fal-cdn-v3`, {
      method: 'POST',
      // fal's own client sends the first name and its documentation gives the second; a file that never expires must not depend on which is right.
      headers: { ...falHeaders(), 'X-Fal-Object-Lifecycle': lifecycle, 'X-Fal-Object-Lifecycle-Preference': lifecycle },
      body: JSON.stringify({ content_type: contentType, file_name: fileName }), ...opts,
    });
    const { upload_url, file_url } = await answer.json() as { upload_url?: unknown; file_url?: unknown };
    const [target, link] = [safeLink(upload_url), safeLink(file_url)];
    // The upload address carries its own permission, so the account key is not sent to it.
    await providerFetch(FAL_LABEL, target, { method: 'PUT', headers: { 'Content-Type': contentType }, body: new Uint8Array(bytes), timeoutMs: UPLOAD_TIMEOUT_MS, ...opts });
    return link;
  });
}

/**
 * Best effort, and never throws: what cannot be deleted expires by itself. It takes no abort signal, because it also
 * cleans up after a cancelled job. The key needs fal's `assets:write` permission.
 */
export async function deleteFromFalCdn(urls: readonly string[], opts: { fetchImpl?: typeof fetch } = {}): Promise<{ deleted: boolean }> {
  const results = await Promise.all(urls.map(async (file_url) => {
    try {
      await trackProviderCall({ provider: 'fal', operation: 'upload_delete' }, () => providerFetch(FAL_LABEL, `${FAL_REST}/storage/files/delete`, {
        method: 'POST', headers: falHeaders(), body: JSON.stringify({ file_url }), timeoutMs: DELETE_TIMEOUT_MS, ...opts,
      }));
      return true;
    } catch (err) {
      logSwallowedError(err, 'a file uploaded to fal.ai could not be deleted; it expires within 24 hours');
      return false;
    }
  }));
  return { deleted: results.every(Boolean) };
}
