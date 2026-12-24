/**
 * Assembles generated clips into one picture track and one narration track on the storyboard's timeline.
 *
 * A clip is at least as long as its scene. Its quiet start is trimmed so the narrator comes in on time, it is sped up
 * slightly when the narrator would otherwise run past the scene, and only then cut to the exact frame.
 */
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import { MAX_VIDEO_STRETCH } from '../src/utils/wholeVideo';
import { measureSpeechOnset } from './fileQa';

const run = promisify(execFile);
const SAMPLE_RATE = 48000;
const FPS = 30;
const WIDTH = 1080;
const HEIGHT = 1920;
const DECODE_BUFFER = 16 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 20_000;
const ENCODE_TIMEOUT_MS = 90_000;
const FILM_ENCODE_TIMEOUT_MS = 180_000;
/** A held last frame or a cut ending shorter than this is not noticeable. */
const LENGTH_NOTE_SEC = 0.5;
/** Above ~15% faster, speech starts to sound rushed (same limit as a saved voiceover). */
export const MAX_CLIP_SPEEDUP = 1.15;
const LEAD_PREROLL_SEC = 0.1;
const TAIL_SEC = 0.1;
/** The opening line must start within 0.33 s, so the first scene may hold its last frame this long to make room. */
const FIRST_SCENE_HOLD_SEC = 0.8;
/** Where the opening line lands: inside 0.33 s with margin, holding the last frame no longer than that needs. */
const FIRST_LINE_SEC = 0.2;
/** An overrun shorter than this is a breath, not a word. */
const CUT_NOTE_SEC = 0.15;
const WINDOW_SAMPLES = SAMPLE_RATE / 50;
const EDGE_FADE_SAMPLES = SAMPLE_RATE / 200;

export interface ClipSource { sceneNumber: number; path: string }
export interface VoicedScene { sceneNumber: number; startSec: number; endSec: number }
export interface ClipMediaInfo { durationSec: number; hasAudio: boolean }

const clipError = (statusCode: number, message: string): Error => Object.assign(new Error(message), { statusCode, safeMessage: true });

export async function probeClip(file: string, signal?: AbortSignal): Promise<ClipMediaInfo> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_entries', 'format=duration:stream=codec_type', file],
      { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, signal });
    const info = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    const durationSec = Number(info.format?.duration);
    if (!Number.isFinite(durationSec) || durationSec <= 0 || !info.streams?.some((s) => s.codec_type === 'video')) throw new Error('no video stream');
    return { durationSec, hasAudio: info.streams.some((s) => s.codec_type === 'audio') };
  } catch (err) {
    if (signal?.aborted) throw err;
    throw clipError(422, 'The studio could not read the generated video. Generate it again.');
  }
}

/**
 * Where someone speaks in a clip. Clips carry continuous background sound, so the floor follows the clip's own level
 * (18 dB under its loud parts) instead of treating anything audible as speech.
 */
export function speechSpan(pcm: Float32Array): { startSec: number; endSec: number } | null {
  const levels: number[] = [];
  for (let at = 0; at < pcm.length; at += WINDOW_SAMPLES) {
    const end = Math.min(pcm.length, at + WINDOW_SAMPLES);
    let sum = 0;
    for (let i = at; i < end; i++) sum += pcm[i] * pcm[i];
    levels.push(Math.sqrt(sum / Math.max(1, end - at)));
  }
  if (levels.length === 0) return null;
  const loud = [...levels].sort((a, b) => a - b)[Math.floor((levels.length - 1) * 0.9)];
  const floor = Math.max(0.0056, loud * 0.126);
  const first = levels.findIndex((l) => l >= floor);
  if (first < 0) return null;
  let last = levels.length - 1;
  while (levels[last] < floor) last -= 1;
  return { startSec: (first * WINDOW_SAMPLES) / SAMPLE_RATE, endSec: Math.min(pcm.length, (last + 1) * WINDOW_SAMPLES) / SAMPLE_RATE };
}

export interface ClipFit { startSec: number; speed: number; cutSec: number }

export function fitClip(input: { clipSec: number; slotSec: number; speech: { startSec: number; endSec: number } | null; first: boolean }): ClipFit {
  const { clipSec, slotSec, speech, first } = input;
  if (!speech) return { startSec: 0, speed: 1, cutSec: 0 };
  const spare = Math.max(0, clipSec - slotSec) + (first ? FIRST_SCENE_HOLD_SEC : 0);
  const startSec = Math.min(Math.max(0, speech.startSec - (first ? FIRST_LINE_SEC : LEAD_PREROLL_SEC)), spare);
  const needed = Math.min(clipSec, speech.endSec + TAIL_SEC) - startSec;
  const speed = Math.min(MAX_CLIP_SPEEDUP, Math.max(1, needed / slotSec));
  return { startSec, speed, cutSec: Math.max(0, (speech.endSec - startSec) / speed - slotSec) };
}

/** Whole frames each scene fills. A scene runs until the next one starts, so gaps in the storyboard are covered. */
export function sceneFrames(scenes: readonly StoryboardScene[], frameCount: number): { scene: StoryboardScene; from: number; to: number }[] {
  const ordered = [...scenes].sort((a, b) => a.startSec - b.startSec || a.sceneNumber - b.sceneNumber);
  return ordered.map((scene, i) => ({
    scene,
    from: i === 0 ? 0 : Math.min(frameCount, Math.round(scene.startSec * FPS)),
    to: i === ordered.length - 1 ? frameCount : Math.min(frameCount, Math.round(ordered[i + 1].startSec * FPS)),
  })).filter((s) => s.to > s.from);
}

function toFloat(pcm: Buffer): Float32Array {
  const out = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

async function decode(file: string, filters: string[], signal?: AbortSignal): Promise<Float32Array> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', ...(filters.length ? ['-af', filters.join(',')] : []),
    '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'], { encoding: 'buffer', timeout: PROBE_TIMEOUT_MS, maxBuffer: DECODE_BUFFER, signal });
  return toFloat(stdout);
}

interface PlacedClip { sceneNumber: number; path: string; from: number; to: number; fit: ClipFit }

export interface ClipNarration {
  /** Narration and scene sound on the master timeline. */
  voice: Float32Array;
  voiced: VoicedScene[];
  placed: PlacedClip[];
  notes: string[];
}

export async function placeClipNarration(input: {
  scenes: readonly StoryboardScene[]; clips: readonly ClipSource[]; frameCount: number; signal?: AbortSignal;
}): Promise<ClipNarration> {
  const { scenes, frameCount, signal } = input;
  const byScene = new Map(input.clips.map((c) => [c.sceneNumber, c.path]));
  const voice = new Float32Array(Math.round((frameCount / FPS) * SAMPLE_RATE));
  const voiced: VoicedScene[] = [];
  const placed: PlacedClip[] = [];
  const notes: string[] = [];
  for (const [index, { scene, from, to }] of sceneFrames(scenes, frameCount).entries()) {
    const file = byScene.get(scene.sceneNumber);
    if (!file) throw clipError(409, `Scene ${scene.sceneNumber} has no video clip. Generate it in Stage 3, then render again.`);
    const slotSec = (to - from) / FPS;
    const media = await probeClip(file, signal);
    const source = media.hasAudio ? await decode(file, [], signal) : new Float32Array(0);
    const heard = scene.voiceover.trim() ? speechSpan(source) : null;
    // Wind or a crowd can be as loud as quiet speech. The opening line is timed by QA, so find it the way QA does.
    const onset = heard && index === 0 ? await measureSpeechOnset(file, { signal }) : null;
    const speech = heard && onset !== null && onset > heard.startSec && onset < heard.endSec ? { ...heard, startSec: onset } : heard;
    const fit = fitClip({ clipSec: media.durationSec, slotSec, speech, first: index === 0 });
    placed.push({ sceneNumber: scene.sceneNumber, path: file, from, to, fit });
    if (scene.voiceover.trim() && !speech) notes.push(`Scene ${scene.sceneNumber}: no narration was heard in its clip. Listen to it, and generate it again if the line is missing.`);
    else if (fit.cutSec > CUT_NOTE_SEC) notes.push(`Scene ${scene.sceneNumber}: its sound runs ${fit.cutSec.toFixed(1)} s past the scene and was cut. Check the last words; shorten the line or lengthen the scene if one is missing.`);
    if (!media.hasAudio) continue;

    const audio = fit.startSec === 0 && fit.speed === 1
      ? source
      : await decode(file, [`atrim=start=${fit.startSec.toFixed(3)}`, 'asetpts=PTS-STARTPTS', `atempo=${fit.speed.toFixed(5)}`], signal);
    const at = Math.round((from / FPS) * SAMPLE_RATE);
    const length = Math.min(audio.length, Math.round(slotSec * SAMPLE_RATE), voice.length - at);
    for (let i = 0; i < length; i++) {
      // A few milliseconds of fade at each join, so cuts do not click.
      const edge = Math.min(1, (i + 1) / EDGE_FADE_SAMPLES, (length - i) / EDGE_FADE_SAMPLES);
      voice[at + i] = audio[i] * edge;
    }
    // While the last frame is held, the background sound trimmed from the start carries on under it.
    const slotEnd = Math.min(at + Math.round(slotSec * SAMPLE_RATE), voice.length);
    const lead = index === 0 ? Math.min(slotEnd - at - length, Math.round(fit.startSec * SAMPLE_RATE)) : 0;
    for (let i = 0; i < lead; i++) {
      voice[at + length + i] = source[i] * Math.min(1, (i + 1) / EDGE_FADE_SAMPLES, (lead - i) / EDGE_FADE_SAMPLES);
    }
    if (speech) {
      const onMaster = (sec: number): number => from / FPS + Math.min(slotSec, Math.max(0, (sec - fit.startSec) / fit.speed));
      voiced.push({ sceneNumber: scene.sceneNumber, startSec: onMaster(speech.startSec), endSec: onMaster(speech.endSec) });
    }
  }
  return { voice, voiced, placed, notes };
}

/** One silent 1080x1920, 30 fps picture track, exactly as many frames as the storyboard. */
export async function assembleClipVideo(placed: readonly PlacedClip[], workDir: string, signal?: AbortSignal): Promise<string> {
  const parts: string[] = [];
  for (const [index, clip] of placed.entries()) {
    const name = `clip-${index}.mp4`;
    const frames = clip.to - clip.from;
    const filter = [
      `trim=start=${clip.fit.startSec.toFixed(3)}`, `setpts=(PTS-STARTPTS)/${clip.fit.speed.toFixed(5)}`, `fps=${FPS}`,
      `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase`, `crop=${WIDTH}:${HEIGHT}`, 'setsar=1', 'format=yuv420p',
      // Holds the last frame if the clip came back a little short; -frames:v makes the cut.
      `tpad=stop_mode=clone:stop_duration=${Math.ceil(frames / FPS) + 1}`,
    ].join(',');
    await run('ffmpeg', ['-v', 'error', '-i', clip.path, '-map', '0:v:0', '-an', '-vf', filter, '-frames:v', String(frames),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-threads', '4', '-video_track_timescale', '15360', path.join(workDir, name)],
    { timeout: ENCODE_TIMEOUT_MS, signal });
    parts.push(`file '${name}'`);
  }
  const list = path.join(workDir, 'clips.txt');
  await writeFile(list, `${parts.join('\n')}\n`);
  const output = path.join(workDir, 'clips.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '1', '-i', list, '-c', 'copy', output], { timeout: ENCODE_TIMEOUT_MS, signal });
  return output;
}

/** How a generated film is retimed to the storyboard: one even change of speed, so every shot moves by the same proportion. */
export function fitFilm(filmSec: number, targetSec: number): { stretch: number; note: string | null } {
  const stretch = Math.min(MAX_VIDEO_STRETCH, Math.max(1 / MAX_VIDEO_STRETCH, targetSec / filmSec));
  const gap = targetSec - filmSec * stretch;
  if (gap > LENGTH_NOTE_SEC) return { stretch, note: `The generated video is ${gap.toFixed(1)} s too short for the storyboard, so its last frame is held at the end.` };
  if (gap < -LENGTH_NOTE_SEC) return { stretch, note: `The generated video is ${(-gap).toFixed(1)} s too long for the storyboard, so its ending was cut.` };
  return { stretch, note: null };
}

/** One silent 1080x1920, 30 fps picture track from a generated film, exactly as many frames as the storyboard. */
export async function filmPictureTrack(film: string, frameCount: number, workDir: string, signal?: AbortSignal): Promise<{ path: string; note: string | null }> {
  const targetSec = frameCount / FPS;
  const { stretch, note } = fitFilm((await probeClip(film, signal)).durationSec, targetSec);
  const output = path.join(workDir, 'film.mp4');
  const filter = [
    `setpts=(PTS-STARTPTS)*${stretch.toFixed(6)}`, `fps=${FPS}`,
    `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${WIDTH}:${HEIGHT}`, 'setsar=1', 'format=yuv420p',
    `tpad=stop_mode=clone:stop_duration=${Math.ceil(targetSec)}`,
  ].join(',');
  await run('ffmpeg', ['-v', 'error', '-i', film, '-map', '0:v:0', '-an', '-vf', filter, '-frames:v', String(frameCount),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-threads', '4', output], { timeout: FILM_ENCODE_TIMEOUT_MS, signal });
  return { path: output, note };
}
