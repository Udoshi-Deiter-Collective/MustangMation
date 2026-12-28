import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import { getLogger } from './logger';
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
  /** Leading silence removed from a saved voiceover (pre-roll excluded); captions shift earlier by this much. 0 for per-scene synthesis. */
  leadTrimSec: number;
}

export type AudioPlacement =
  | { kind: 'per-scene'; scenes: { sceneNumber: number; startSec: number; speechSec: number; speed: number }[] }
  /** Generated clips: where the narrator speaks in each scene, already on the master timeline. */
  | { kind: 'clips'; scenes: { sceneNumber: number; startSec: number; endSec: number }[] }
  | { kind: 'saved'; leadTrimSec: number; speed: number; voicedStartSec: number; voicedEndSec: number };

/** Atempo factor renderSceneVoice applies: 1 when the speech fits its slot, otherwise a 2% overshoot so it does. */
export function sceneSpeed(speechSec: number, slotSec: number): number {
  if (slotSec <= 0 || speechSec <= slotSec) return 1;
  return (speechSec / slotSec) * 1.02;
}

/** Speed fitVoiceover applies to a trimmed saved voiceover (1 when it already fits). */
export function fitSpeed(sourceSec: number, durationSec: number): number {
  const targetSec = durationSec - NARRATION_TAIL_SEC;
  return sourceSec <= targetSec ? 1 : sourceSec / targetSec;
}

// -45 dB, the same floor silencedetect uses for lead trim.
const VOICED_FLOOR = 0.0056;

/** First and last voiced sample of the mixed narration, in master seconds. */
function voicedSpan(voice: Float32Array): { startSec: number; endSec: number } {
  let first = -1;
  let last = -1;
  for (let i = 0; i < voice.length; i++) {
    if (Math.abs(voice[i]) >= VOICED_FLOOR) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first < 0 ? { startSec: 0, endSec: 0 } : { startSec: first / SAMPLE_RATE, endSec: (last + 1) / SAMPLE_RATE };
}

export const LOUDNORM_TARGET = 'I=-14:TP=-1.5:LRA=11';
// Keeps a breath of pre-roll so the first consonant is not clipped.
const LEAD_PREROLL_SEC = 0.1;

export interface LoudnormMeasurement {
  input_i: number;
  input_tp: number;
  input_lra: number;
  input_thresh: number;
  target_offset: number;
}

/** Parses the last JSON block of loudnorm's print_format=json stderr. Returns null unless every field is a finite number. */
export function parseLoudnormJson(stderr: string): LoudnormMeasurement | null {
  const blocks = stderr.match(/\{[^{}]*\}/g);
  if (!blocks) return null;
  try {
    const raw = JSON.parse(blocks[blocks.length - 1]) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const key of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset']) {
      const value = Number(raw[key]);
      if (typeof raw[key] === 'undefined' || !Number.isFinite(value)) return null;
      out[key] = value;
    }
    return out as unknown as LoudnormMeasurement;
  } catch {
    return null;
  }
}

export async function measureLeadTrim(file: string, signal?: AbortSignal): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=n=-45dB:d=0.05', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 20000, maxBuffer: DECODE_BUFFER, signal });
  const start = /silence_start: (-?[\d.]+)/.exec(stderr);
  const end = /silence_end: ([\d.]+)/.exec(stderr);
  if (!start || !end || Number(start[1]) > 0.01) return 0;
  const silenceEnd = Number(end[1]);
  return Number.isFinite(silenceEnd) ? Math.max(0, silenceEnd - LEAD_PREROLL_SEC) : 0;
}

function audioError(statusCode: number, message: string) {
  // Fixed text with no paths or provider output, so the job may show it instead of "see the server log".
  return Object.assign(new Error(message), { statusCode, safeMessage: true });
}

/**
 * Decodes a saved or generated voiceover and, when it runs past the storyboard, speeds it up so the whole
 * narration is heard. Truncating it would silently drop the closing lines (send trigger, loop CTA).
 *
 * `timelineSpeed` is the tempo a narration timeline already chose. It is applied as is: fitting the file's length again
 * would count silence after the last word and move every word off the timeline's times.
 */
export async function fitVoiceover(
  file: string, durationSec: number, signal?: AbortSignal, timelineSpeed?: number,
): Promise<{ pcm: Buffer; timing: NarrationTiming }> {
  const leadTrimSec = await measureLeadTrim(file, signal);
  // -ss after -i is sample-accurate; the trimmed length drives the fit and the too-long check.
  const trim = leadTrimSec > 0 ? ['-ss', leadTrimSec.toFixed(3)] : [];
  const { stdout: full } = await run('ffmpeg', ['-v', 'error', '-i', file, ...trim, ...PCM_OUTPUT, 'pipe:1'],
    { encoding: 'buffer', timeout: 20000, maxBuffer: DECODE_BUFFER, signal });
  const sourceSec = full.length / 2 / SAMPLE_RATE;
  const speed = timelineSpeed ?? fitSpeed(sourceSec, durationSec);
  if (speed === 1) return { pcm: full, timing: { sourceSec, speed: 1, leadTrimSec } };
  if (timelineSpeed === undefined && speed > MAX_NARRATION_SPEEDUP) {
    throw audioError(422, `The voiceover runs ${sourceSec.toFixed(1)} s against a ${durationSec.toFixed(1)} s storyboard, ` +
      `too long to fit without rushing the delivery. Shorten the narration or regenerate the voiceover, then render again.`);
  }
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-i', file, ...trim, '-af', `atempo=${speed.toFixed(5)}`, ...PCM_OUTPUT, 'pipe:1',
  ], { encoding: 'buffer', timeout: 20000, maxBuffer: DECODE_BUFFER, signal });
  return { pcm: stdout, timing: { sourceSec, speed, leadTrimSec } };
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

async function renderSceneVoice(scene: StoryboardScene, cwd: string, signal?: AbortSignal): Promise<{ pcm: Buffer; speechSec: number; speed: number }> {
  const speech = await synthesizePcm(scene.voiceover, cwd, signal);
  const speechSec = speech.length / 2 / SAMPLE_RATE;
  const slotSamples = Math.floor((scene.endSec - scene.startSec) * SAMPLE_RATE);
  if (speech.length / 2 <= slotSamples) return { pcm: speech, speechSec, speed: 1 };

  await writeFile(path.join(cwd, 'speech.pcm'), speech);
  const total = sceneSpeed(speechSec, slotSamples / SAMPLE_RATE);
  let speed = total;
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
  return { pcm: stdout, speechSec, speed: total };
}

/** Where a saved voiceover lands on the master without mixing (used by the timing API before any render). */
export async function measureSavedPlacement(file: string, durationSec: number, signal?: AbortSignal): Promise<Extract<AudioPlacement, { kind: 'saved' }>> {
  const fitted = await fitVoiceover(file, durationSec, signal);
  const voice = new Float32Array(Math.round(durationSec * SAMPLE_RATE));
  for (let i = 0; i < Math.min(voice.length, fitted.pcm.length / 2); i++) voice[i] = fitted.pcm.readInt16LE(i * 2) / 32768;
  const span = voicedSpan(voice);
  return { kind: 'saved', leadTrimSec: fitted.timing.leadTrimSec, speed: fitted.timing.speed, voicedStartSec: span.startSec, voicedEndSec: span.endSec };
}

export async function renderMasterAudio(params: {
  scenes: StoryboardScene[];
  durationSec: number;
  workDir: string;
  savedVoiceover?: string;
  /** Tempo of the saved voiceover when a narration timeline sets it; otherwise the take is fitted to `durationSec`. */
  narrationSpeed?: number;
  /** Narration already placed on the master timeline (generated clips); used instead of a voiceover. */
  clipNarration?: { voice: Float32Array; voiced: { sceneNumber: number; startSec: number; endSec: number }[] };
  needDryNarration?: boolean;
  signal?: AbortSignal;
}): Promise<{ audioPath: string; dryNarration?: Buffer; narrationTiming?: NarrationTiming; placement: AudioPlacement }> {
  const { scenes, durationSec, workDir, savedVoiceover, signal } = params;
  const sampleCount = Math.round(durationSec * SAMPLE_RATE);
  const { clipNarration } = params;
  const voice = clipNarration ? clipNarration.voice.slice(0, sampleCount) : new Float32Array(sampleCount);
  let narrationTiming: NarrationTiming | undefined;
  const sceneSlots: Extract<AudioPlacement, { kind: 'per-scene' }>['scenes'] = [];
  if (clipNarration) {
    // Already placed.
  } else if (savedVoiceover) {
    const fitted = await fitVoiceover(savedVoiceover, durationSec, signal, params.narrationSpeed);
    narrationTiming = fitted.timing;
    for (let sample = 0; sample < Math.min(sampleCount, fitted.pcm.length / 2); sample++) {
      voice[sample] = fitted.pcm.readInt16LE(sample * 2) / 32768;
    }
  } else {
    for (const scene of scenes) {
      if (!scene.voiceover.trim()) continue;
      const { pcm, speechSec, speed } = await renderSceneVoice(scene, workDir, signal);
      sceneSlots.push({ sceneNumber: scene.sceneNumber, startSec: scene.startSec, speechSec, speed });
      const start = Math.round(scene.startSec * SAMPLE_RATE);
      const end = Math.min(Math.round(scene.endSec * SAMPLE_RATE), sampleCount);
      for (let sample = start; sample < Math.min(end, start + pcm.length / 2); sample++) {
        voice[sample] = pcm.readInt16LE((sample - start) * 2) / 32768;
      }
    }
  }

  const span = voicedSpan(voice);
  const placement: AudioPlacement = clipNarration
    ? { kind: 'clips', scenes: clipNarration.voiced }
    : narrationTiming
    ? { kind: 'saved', leadTrimSec: narrationTiming.leadTrimSec, speed: narrationTiming.speed, voicedStartSec: span.startSec, voicedEndSec: span.endSec }
    : { kind: 'per-scene', scenes: sceneSlots };
  const mixed = Buffer.allocUnsafe(sampleCount * 2);
  const dry = params.needDryNarration ? Buffer.allocUnsafe(sampleCount * 2) : undefined;
  const stepSamples = Math.round((30 / MUSIC_BPM) * SAMPLE_RATE);
  const ducked = Math.pow(10, -18 / 20);
  const accents = new Float32Array(sampleCount);
  for (const scene of scenes) {
    if (!scene.comicEffect) continue;
    const start = Math.round((scene.startSec + (scene===scenes[0] ? 2.6 : 0.45)) * SAMPLE_RATE);
    const zap = scene.comicEffect === 'ZAP!';
    const impact = /POW|BOOM/.test(scene.comicEffect);
    for (let i = 0; i < SAMPLE_RATE * 0.3 && start+i < sampleCount; i++) {
      const t = i / SAMPLE_RATE;
      const hz = zap ? 1150 : impact ? 160 : 340;
      accents[start+i] = 0.085 * Math.sin(2*Math.PI*hz*t*(1-1.5*t))
        * Math.min(1,t*100) * Math.exp(-16*t);
    }
  }
  let envelope = 0;
  for (let sample = 0; sample < sampleCount; sample++) {
    const speech = voice[sample] ?? 0;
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
    const value = Math.max(-1, Math.min(1, speech * 0.85 + bed + accents[sample]));
    mixed.writeInt16LE(Math.round(value * 32767), sample * 2);
  }

  const pcmPath = path.join(workDir, 'mix.pcm');
  const audioPath = path.join(workDir, 'mix.wav');
  await writeFile(pcmPath, mixed);
  await normalizeLoudness(pcmPath, audioPath, signal);
  return { audioPath, dryNarration: dry && pcmToWav(dry, SAMPLE_RATE), narrationTiming, placement };
}

/** Two-pass linear loudnorm: single-pass dynamic mode measured about -15.8 LUFS, outside the -14 +/- 1 gate. */
async function normalizeLoudness(pcmPath: string, audioPath: string, signal?: AbortSignal): Promise<void> {
  const base = ['-v', 'error', ...PCM_INPUT, '-i', pcmPath];
  let measured: LoudnormMeasurement | null = null;
  try {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', ...PCM_INPUT, '-i', pcmPath,
      '-af', `loudnorm=${LOUDNORM_TARGET}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8', timeout: 30000, maxBuffer: DECODE_BUFFER, signal });
    measured = parseLoudnormJson(stderr);
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  if (!measured) {
    getLogger().warn('loudnorm measurement unavailable; falling back to single-pass normalisation');
    await run('ffmpeg', [...base, '-af', `loudnorm=${LOUDNORM_TARGET}`, '-ar', String(SAMPLE_RATE), '-ac', '1', audioPath], { timeout: 30000, signal });
    return;
  }
  const filter = `loudnorm=${LOUDNORM_TARGET}:measured_I=${measured.input_i.toFixed(2)}:measured_TP=${measured.input_tp.toFixed(2)}` +
    `:measured_LRA=${measured.input_lra.toFixed(2)}:measured_thresh=${measured.input_thresh.toFixed(2)}:offset=${measured.target_offset.toFixed(2)}:linear=true`;
  await run('ffmpeg', [...base, '-af', filter, '-ar', String(SAMPLE_RATE), '-ac', '1', audioPath], { timeout: 30000, signal });
}
