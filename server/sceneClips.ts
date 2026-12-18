import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SceneClip } from '../src/types/media';
import { providerError, providerFetch, requireCredential } from './providerClient';
import { trackProviderCall } from './providerLog';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';

export interface StoredClip extends SceneClip {
  taskId: string;
  filename: string;
}

export const RUNWAY_API = 'https://api.dev.runwayml.com/v1';

const MAX_CLIP_BYTES = 48 * 1024 * 1024;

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

export async function downloadClipOutput(
  output: string, filename: string, code: string, taskId: string,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; dataDir?: string } = {},
) {
  const source = new URL(output);
  if (source.protocol !== 'https:' || source.username || source.password || source.port ||
      !/(?:^|\.)(?:cloudfront\.net|runwayml\.com|runwaycdn\.com)$/i.test(source.hostname)) {
    throw providerError(502, 'The clip output host is outside the supported Runway delivery domains.');
  }
  const response = await trackProviderCall({ provider: 'runway', operation: 'clip_download' }, () => providerFetch('Runway clip delivery', source.href, { signal: opts.signal, fetchImpl: opts.fetchImpl }), () => ({ taskId }));
  const reader = response.body?.getReader();
  if (!reader) throw providerError(502, 'Runway returned an empty clip.');
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
      if (opts.signal?.aborted) throw Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_CLIP_BYTES) throw providerError(502, 'The clip exceeds the studio download size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const body = Buffer.concat(chunks);
  if (body.subarray(4, 8).toString() !== 'ftyp') throw providerError(502, 'Runway did not return an MP4 clip.');
  const target = resolveArtifactFilePath(code, filename, opts.dataDir);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, body, { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
