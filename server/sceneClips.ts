import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SceneClip } from '../src/types/media';
import { getProductionSettings } from './adminSettings';
import { providerError, providerFetch, requireCredential } from './providerClient';
import { trackProviderCall } from './providerLog';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';

export interface StoredClip extends SceneClip {
  taskId: string;
  filename: string;
}

export const RUNWAY_API = 'https://api.dev.runwayml.com/v1';

const locks = new Set<string>();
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

function publicClip(clip: StoredClip): SceneClip {
  const { sceneNumber, provider, status, downloadUrl } = clip;
  return { sceneNumber, provider, status, downloadUrl };
}

export function runwayHeaders() {
  return {
    Authorization: `Bearer ${requireCredential('runway', 'Runway')}`,
    'X-Runway-Version': '2024-11-06',
    'Content-Type': 'application/json',
  };
}

export async function startSceneClip(topicCode: string, sceneNumber: number, prompt: string) {
  const { code, file } = identity(topicCode, sceneNumber);
  const provider = getProductionSettings().routing.sceneClips;
  if (provider === 'studio') throw providerError(400, 'Select a cloud scene clip provider in Admin.');
  if (typeof prompt !== 'string' || !prompt.trim()) throw providerError(400, 'Add a visual prompt to the scene.');
  if (locks.has(file)) throw providerError(409, 'This scene already has a request in progress.');
  locks.add(file);
  try {
    const existing = await readClip(file);
    if (existing?.status === 'pending') return publicClip(existing);
    const model = provider === 'veo' ? 'veo3.1_fast' : 'gen4.5';
    const { id } = await trackProviderCall({ provider: 'runway', operation: 'text_to_video', model }, async () => {
      const response = await providerFetch('Runway', `${RUNWAY_API}/text_to_video`, {
        method: 'POST',
        headers: runwayHeaders(),
        body: JSON.stringify({
          model,
          ratio: '720:1280',
          duration: provider === 'veo' ? 4 : 5,
          promptText: prompt.trim().slice(0, 1000),
        }),
      });
      return await response.json() as { id?: string };
    }, (r) => ({ taskId: r.id }));
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw providerError(502, 'Runway did not return a valid clip task.');
    const clip: StoredClip = {
      taskId: id, sceneNumber, provider, status: 'pending', filename: `VID_${code}_scene_${sceneNumber}_${id}.mp4`,
    };
    await saveClip(file, clip);
    return publicClip(clip);
  } finally {
    locks.delete(file);
  }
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

export async function getSceneClip(topicCode: string, sceneNumber: number, refresh = false) {
  const { code, file } = identity(topicCode, sceneNumber);
  const clip = await readClip(file);
  if (!clip || clip.status !== 'pending' || !refresh || locks.has(file)) return clip && publicClip(clip);

  locks.add(file);
  try {
    const progress = await trackProviderCall({ provider: 'runway', operation: 'task_status' }, async () => {
      const response = await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(clip.taskId)}`, { headers: runwayHeaders() });
      return await response.json() as { status?: string; output?: string[] };
    }, () => ({ taskId: clip.taskId }));
    if (progress.status === 'SUCCEEDED') {
      if (typeof progress.output?.[0] !== 'string') throw providerError(502, 'Runway did not return a clip download.');
      await downloadClipOutput(progress.output[0], clip.filename, code, clip.taskId);
      clip.status = 'ready';
      clip.downloadUrl = `/api/media/download/${encodeURIComponent(code)}/${encodeURIComponent(clip.filename)}`;
    } else if (progress.status === 'FAILED' || progress.status === 'CANCELLED') {
      clip.status = 'failed';
    }
    if (clip.status !== 'pending') await saveClip(file, clip);
    return publicClip(clip);
  } finally {
    locks.delete(file);
  }
}
