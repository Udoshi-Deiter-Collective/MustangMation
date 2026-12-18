import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import { pcmToWav } from './providerClient';
import { MUSIC_BPM, PLUCK_NOTES } from '../src/utils/audioScore';

const run = promisify(execFile);
const SAMPLE_RATE = 48000;
const PCM_OUTPUT = ['-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le'];
const PCM_INPUT = ['-f', 's16le', '-ac', '1', '-ar', String(SAMPLE_RATE)];
// Above ~15% faster, speech starts to sound rushed; past that the script must be shortened instead.
const MAX_NARRATION_SPEEDUP = 1.15;
// Leave a short tail so the last word is not clipped by the final frame.
const NARRATION_TAIL_SEC = 0.15;
const DECODE_BUFFER = 16 * 1024 * 1024;

export interface NarrationTiming {
  /** Length of the supplied voiceover before fitting. */
  sourceSec: number;
  /** atempo factor applied; 1 when the voiceover already fits. */
  speed: number;
}

function audioError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Decodes a saved or generated voiceover and, when it runs past the storyboard, speeds it up so the whole
 * narration is heard. Truncating it would silently drop the closing lines (send trigger, loop CTA).
 */
async function fitVoiceover(file: string, durationSec: number, signal?: AbortSignal): Promise<{ pcm: Buffer; timing: NarrationTiming }> {
  const { stdout: full } = await run('ffmpeg', ['-v', 'error', '-i', file, ...PCM_OUTPUT, 'pipe:1'],
    { encoding: 'buffer', timeout: 20000, maxBuffer: DECODE_BUFFER, signal });
  const sourceSec = full.length / 2 / SAMPLE_RATE;
  const targetSec = durationSec - NARRATION_TAIL_SEC;
  if (sourceSec <= targetSec) return { pcm: full, timing: { sourceSec, speed: 1 } };

  const speed = sourceSec / targetSec;
  if (speed > MAX_NARRATION_SPEEDUP) {
    throw audioError(422, `The voiceover runs ${sourceSec.toFixed(1)} s against a ${durationSec.toFixed(1)} s storyboard, ` +
      `too long to fit without rushing the delivery. Shorten the narration or regenerate the voiceover, then render again.`);
  }
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-i', file, '-af', `atempo=${speed.toFixed(5)}`, ...PCM_OUTPUT, 'pipe:1',
  ], { encoding: 'buffer', timeout: 20000, maxBuffer: DECODE_BUFFER, signal });
  return { pcm: stdout, timing: { sourceSec, speed } };
}

async function synthesizePcm(text: string, cwd: string, signal?: AbortSignal): Promise<Buffer> {
  await writeFile(path.join(cwd, 'narration.txt'), text.trim());
  const { stdout: speech } = await run('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'flite=textfile=narration.txt:voice=slt',
    ...PCM_OUTPUT, 'pipe:1',
  ], { cwd, encoding: 'buffer', timeout: 15000, maxBuffer: 8 * 1024 * 1024, signal });

  return speech;
}

export async function synthesizeLocalSpeech(text: string, opts: { signal?: AbortSignal } = {}): Promise<Buffer> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-voice-'));
  try {
    return pcmToWav(await synthesizePcm(text, workDir, opts.signal), SAMPLE_RATE);
  } finally {
    await rm(workDir, { force: true, recursive: true });
  }
}

async function renderSceneVoice(scene: StoryboardScene, cwd: string, signal?: AbortSignal): Promise<Buffer> {
  const speech = await synthesizePcm(scene.voiceover, cwd, signal);
  const slotSamples = Math.floor((scene.endSec - scene.startSec) * SAMPLE_RATE);
  if (speech.length / 2 <= slotSamples) return speech;

  await writeFile(path.join(cwd, 'speech.pcm'), speech);
  let speed = (speech.length / 2 / slotSamples) * 1.02;
  const tempo: string[] = [];
  while (speed > 2) {
    tempo.push('atempo=2');
    speed /= 2;
  }
  tempo.push(`atempo=${speed.toFixed(5)}`);
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', ...PCM_INPUT, '-i', 'speech.pcm', '-af', tempo.join(','),
    ...PCM_OUTPUT, 'pipe:1',
  ], { cwd, encoding: 'buffer', timeout: 15000, maxBuffer: 8 * 1024 * 1024, signal });
  return stdout;
}

export async function renderMasterAudio(params: {
  scenes: StoryboardScene[];
  durationSec: number;
  workDir: string;
  savedVoiceover?: string;
  needDryNarration?: boolean;
  signal?: AbortSignal;
}): Promise<{ audioPath: string; dryNarration?: Buffer; narrationTiming?: NarrationTiming }> {
  const { scenes, durationSec, workDir, savedVoiceover, signal } = params;
  const sampleCount = Math.round(durationSec * SAMPLE_RATE);
  const voice = new Float32Array(sampleCount);
  let narrationTiming: NarrationTiming | undefined;
  if (savedVoiceover) {
    const fitted = await fitVoiceover(savedVoiceover, durationSec, signal);
    narrationTiming = fitted.timing;
    for (let sample = 0; sample < Math.min(sampleCount, fitted.pcm.length / 2); sample++) {
      voice[sample] = fitted.pcm.readInt16LE(sample * 2) / 32768;
    }
  } else {
    for (const scene of scenes) {
      if (!scene.voiceover.trim()) continue;
      const pcm = await renderSceneVoice(scene, workDir, signal);
      const start = Math.round(scene.startSec * SAMPLE_RATE);
      const end = Math.min(Math.round(scene.endSec * SAMPLE_RATE), sampleCount);
      for (let sample = start; sample < Math.min(end, start + pcm.length / 2); sample++) {
        voice[sample] = pcm.readInt16LE((sample - start) * 2) / 32768;
      }
    }
  }

  const mixed = Buffer.allocUnsafe(sampleCount * 2);
  const dry = params.needDryNarration ? Buffer.allocUnsafe(sampleCount * 2) : undefined;
  const stepSamples = Math.round((30 / MUSIC_BPM) * SAMPLE_RATE);
  const ducked = Math.pow(10, -18 / 20);
  let envelope = 0;
  for (let sample = 0; sample < sampleCount; sample++) {
    const speech = voice[sample];
    dry?.writeInt16LE(Math.round(speech * 32767), sample * 2);
    envelope = Math.max(Math.abs(speech), envelope * 0.99985);
    const step = Math.floor(sample / stepSamples);
    const noteTime = (sample % stepSamples) / SAMPLE_RATE;
    const frequency = PLUCK_NOTES[step % PLUCK_NOTES.length];
    const phase = (frequency * noteTime) % 1;
    const triangle = 1 - 4 * Math.abs(phase - 0.5);
    const pluck = triangle * Math.min(noteTime / 0.015, 1) * Math.exp(-17 * noteTime);
    const bedGain = 1 - (1 - ducked) * Math.min(envelope * 18, 1);
    const bed = (0.13 * pluck + 0.018 * Math.sin(2 * Math.PI * 130.815 * sample / SAMPLE_RATE)) * bedGain;
    const value = Math.max(-1, Math.min(1, speech * 0.85 + bed));
    mixed.writeInt16LE(Math.round(value * 32767), sample * 2);
  }

  const pcmPath = path.join(workDir, 'mix.pcm');
  const audioPath = path.join(workDir, 'mix.wav');
  await writeFile(pcmPath, mixed);
  await run('ffmpeg', [
    '-v', 'error', ...PCM_INPUT, '-i', pcmPath, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11',
    '-ar', String(SAMPLE_RATE), '-ac', '1', audioPath,
  ], { timeout: 30000, signal });
  return { audioPath, dryNarration: dry && pcmToWav(dry, SAMPLE_RATE), narrationTiming };
}
