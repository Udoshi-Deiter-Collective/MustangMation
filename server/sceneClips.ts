import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SceneClip } from '../src/types/media';
import { isPublicHttpUrl, resolvesPublicly, type AddressResolver } from './linkCheck';
import { providerError, providerFetch, requireCredential } from './providerClient';
import { trackProviderCall, type ProviderName } from './providerLog';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';

export interface StoredClip extends SceneClip {
  taskId: string;
  filename: string;
}

export const RUNWAY_API = 'https://api.dev.runwayml.com/v1';

const MAX_CLIP_BYTES = 48 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 90_000;

function identity(topicCode: string, sceneNumber: number, dataDir?: string) {
  if (!Number.isInteger(sceneNumber) || sceneNumber < 1 || sceneNumber > 32) {
    throw providerError(400, 'Choose a valid storyboard scene.');
  }
  const code = assertSafeTopicCode(topicCode);
  return { code, file: path.join(getTopicRenderDir(code, dataDir), '.clips', `scene-${sceneNumber}.json`) };
}

async function readClip(file: string): Promise<StoredClip | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function saveClip(file: string, clip: StoredClip) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(clip), { flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function runwayHeaders() {
  return {
    Authorization: `Bearer ${requireCredential('runway', 'Runway')}`,
    'X-Runway-Version': '2024-11-06',
    'Content-Type': 'application/json',
  };
}

export async function readClipMetadata(topicCode: string, sceneNumber: number, dataDir?: string): Promise<StoredClip | null> {
  return readClip(identity(topicCode, sceneNumber, dataDir).file);
}

export async function writeClipMetadata(topicCode: string, sceneNumber: number, clip: StoredClip, dataDir?: string): Promise<void> {
  await saveClip(identity(topicCode, sceneNumber, dataDir).file, clip);
}

/** The paid result is still at the provider when its delivery breaks off, so fetching it again is safe and free. */
async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, label: string, signal?: AbortSignal) {
  try {
    return await reader.read();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw providerError(502, `The download from ${label} was interrupted. Retry to download it again; it is not charged again.`, { category: 'failed', retryable: true });
  }
}

const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 3;
const RUNWAY_HOSTS = /(?:^|\.)(?:cloudfront\.net|runwayml\.com|runwaycdn\.com)$/i;

/**
 * Streams a finished video to its artifact file. Runway's delivery hosts are known; the other providers do not publish
 * theirs, so any public https address they return is accepted, but never a private one. A redirect has to pass the same check.
 */
export async function downloadClipOutput(
  output: string, filename: string, code: string, taskId: string,
  opts: {
    signal?: AbortSignal; fetchImpl?: typeof fetch; dataDir?: string; maxBytes?: number; timeoutMs?: number;
    from?: { provider: ProviderName; label: string };
    /** Test seam: replaces the DNS lookup. */
    lookup?: AddressResolver;
  } = {},
) {
  const { maxBytes = MAX_CLIP_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS } = opts;
  const { provider, label } = opts.from ?? { provider: 'runway' as const, label: 'Runway' };
  const isPublic = async (hostname: string): Promise<boolean> => {
    if (!isPublicHttpUrl(`https://${hostname}/`)) return false;
    try {
      return await resolvesPublicly(hostname, opts.lookup);
    } catch {
      throw providerError(502, `The download from ${label} could not be reached. Retry to download it again; it is not charged again.`, { category: 'unreachable', retryable: true });
    }
  };
  const accept = async (address: string, base?: string): Promise<string> => {
    const source = URL.parse(address, base);
    if (!source || source.protocol !== 'https:' || source.username || source.password || source.port ||
        !(provider === 'runway' ? RUNWAY_HOSTS.test(source.hostname) : await isPublic(source.hostname))) {
      throw providerError(502, `The clip output host is outside the supported ${label} delivery domains.`);
    }
    return source.href;
  };
  const fetchFrom = (address: string) => trackProviderCall({ provider, operation: 'clip_download' }, () => providerFetch(`${label} clip delivery`, address, {
    signal: opts.signal, fetchImpl: opts.fetchImpl, timeoutMs, redirect: 'manual', passStatuses: REDIRECTS,
  }), () => ({ taskId }));
  let address = await accept(output);
  let response = await fetchFrom(address);
  for (let hop = 0; REDIRECTS.includes(response.status); hop += 1) {
    const next = response.headers.get('location');
    if (!next || hop >= MAX_REDIRECTS) throw providerError(502, `${label} did not return a download. Try again.`, { category: 'failed', retryable: true });
    address = await accept(next, address);
    response = await fetchFrom(address);
  }
  const reader = response.body?.getReader();
  if (!reader) throw providerError(502, `${label} returned an empty clip.`);
  const target = resolveArtifactFilePath(code, filename, opts.dataDir);
  const temporary = `${target}.${randomUUID()}.tmp`;
  let size = 0;
  let head = Buffer.alloc(0);
  try {
    const file = await open(temporary, 'wx');
    try {
      while (true) {
        if (opts.signal?.aborted) throw Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
        const { done, value } = await readChunk(reader, label, opts.signal);
        if (done) break;
        size += value.length;
        if (size > maxBytes) throw providerError(502, 'The clip exceeds the studio download size limit.');
        if (head.length < 8) head = Buffer.concat([head, value.subarray(0, 8)]);
        await file.writeFile(value);
      }
    } finally {
      await file.close();
      await reader.cancel().catch(() => {});
    }
    if (head.subarray(4, 8).toString() !== 'ftyp') throw providerError(502, `${label} did not return an MP4 clip.`);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
