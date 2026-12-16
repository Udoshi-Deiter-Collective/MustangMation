import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SceneClip } from '../src/types/media';
import { getProductionSettings } from './adminSettings';
import { providerError, providerFetch, requireCredential } from './providerClient';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';

interface StoredClip extends SceneClip {
  taskId: string;
  filename: string;
}

const locks = new Set<string>();
const MAX_CLIP_BYTES = 48 * 1024 * 1024;

function identity(topicCode: string, sceneNumber: number) {
  if (!Number.isInteger(sceneNumber) || sceneNumber < 1 || sceneNumber > 32) {
    throw providerError(400, 'Choose a valid storyboard scene.');
  }
  const code = assertSafeTopicCode(topicCode);
  return { code, file: path.join(getTopicRenderDir(code), '.clips', `scene-${sceneNumber}.json`) };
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

function runwayHeaders() {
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
    const response = await providerFetch('Runway', 'https://api.dev.runwayml.com/v1/text_to_video', {
      method: 'POST',
      headers: runwayHeaders(),
      body: JSON.stringify({
        model: provider === 'veo' ? 'veo3.1_fast' : 'gen4.5',
        ratio: '720:1280',
        duration: provider === 'veo' ? 4 : 5,
        promptText: prompt.trim().slice(0, 1000),
      }),
    });
    const { id } = await response.json() as { id?: string };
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

async function downloadOutput(output: string, filename: string, code: string) {
  const source = new URL(output);
  if (source.protocol !== 'https:' || source.username || source.password || source.port ||
      !/(?:^|\.)(?:cloudfront\.net|runwayml\.com|runwaycdn\.com)$/i.test(source.hostname)) {
    throw providerError(502, 'The clip output host is outside the supported Runway delivery domains.');
  }
  const response = await providerFetch('Runway clip delivery', source.href, {});
  const reader = response.body?.getReader();
  if (!reader) throw providerError(502, 'Runway returned an empty clip.');
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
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
  const target = resolveArtifactFilePath(code, filename);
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
    const response = await providerFetch('Runway', `https://api.dev.runwayml.com/v1/tasks/${encodeURIComponent(clip.taskId)}`, { headers: runwayHeaders() });
    const progress = await response.json() as { status?: string; output?: string[] };
    if (progress.status === 'SUCCEEDED') {
      if (typeof progress.output?.[0] !== 'string') throw providerError(502, 'Runway did not return a clip download.');
      await downloadOutput(progress.output[0], clip.filename, code);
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
