import { BRAND_LOGO_FILE } from '../src/video/brand';
/**
 * The draw-and-encode step of a master, behind one interface (D-06).
 *
 * Audio, caption words, file QA and storage are the same for every engine and stay in server/headlessRenderer.ts. This
 * file must never import the Remotion renderer package statically: its encoder is reached through a lazy loader, so a
 * canvas render does not load it.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { CaptionWord } from '../src/types/media';
import type { StoryboardScene, VideoFormat } from '../src/types/pipeline';
import { renderVideoFrame } from '../src/utils/canvasRenderer';
import type { NarrationTimeline } from '../src/utils/narrationTimeline';
import { registerBrandFonts } from './brandFonts';
import { assembleClipVideo, filmPictureTrack, type ClipNarration } from './clipMedia';
import { LAYOUT_SAMPLE_EVERY_N_FRAMES, type FontStatus } from './fileQa';
import { recordTextBoxes, type LayoutSample } from './frameLayout';
import { getLogger } from './logger';
import { getCorrelationId } from './requestContext';

const WIDTH = 1080;
const HEIGHT = 1920;
export const FPS = 30;

export const RENDER_ENGINES = ['canvas', 'remotion', 'compositor'] as const;
export type RenderEngine = (typeof RENDER_ENGINES)[number];

/** Engines that draw on the voiceover's word timings and record where they put the text. */
export type NarrationEngine = Exclude<RenderEngine, 'canvas'>;
export const isNarrationEngine = (engine: unknown): engine is NarrationEngine => engine === 'remotion' || engine === 'compositor';

export interface PictureEncodeInput {
  /** Carry the timeline's times when there is one. */
  scenes: StoryboardScene[];
  /** Null when the storyboard's planned times are the clock (canvas only). */
  timeline: NarrationTimeline | null;
  title: string;
  format: VideoFormat;
  frameCount: number;
  captionWords: CaptionWord[] | undefined;
  includeBrandMark: boolean;
  /** The loudness-normalised mix. */
  audioPath: string;
  /** One film used as the picture; its sound is never used. */
  videoPath: string | null;
  /** Scene clips placed on the timeline, for masters joined from clips (canvas only). */
  clips?: ClipNarration['placed'];
  workDir: string;
  signal?: AbortSignal;
  timeoutMs: number;
  /** Whole percent of frames done; called only when the value changes. */
  onProgress?: (pct: number) => void;
}

export interface PictureEncodeResult {
  masterPath: string;
  layout: LayoutSample[];
  fonts: FontStatus;
  /** Resolved caption pages and figure boxes; absent for the canvas encoder. */
  captionLayout?: unknown;
  /** What had to be done to the film to make it fit, in words for the editor. */
  pictureNote?: string;
}

export type MasterEncoder = (input: PictureEncodeInput) => Promise<PictureEncodeResult>;

export function abortError(): Error {
  return Object.assign(new Error('The render was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

export function renderError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode, safeMessage: true });
}

interface EncodeOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  onProgress?: (pct: number) => void;
  /** A finished picture track; the frames are then transparent overlays drawn on top of it. */
  baseVideo?: string;
  /** Slower presets look better at the same bitrate. */
  preset?: 'ultrafast' | 'veryfast';
}

export async function encodeFrames(frames: Iterable<Buffer>, audioPath: string, outputPath: string, frameCount: number, opts: EncodeOptions) {
  const { signal, onProgress, timeoutMs } = opts;
  if (signal?.aborted) throw abortError();
  const { baseVideo } = opts;
  // Canvas pixels are premultiplied, so the overlay must not multiply by alpha again.
  const picture = baseVideo
    ? ['-i', baseVideo, '-filter_complex', '[2:v][0:v]overlay=alpha=premultiplied:eof_action=repeat,setsar=1[v]', '-map', '[v]', '-map', '1:a:0', '-frames:v', String(frameCount)]
    : ['-map', '0:v:0', '-map', '1:a:0', '-frames:v', String(frameCount), '-vf', 'setsar=1'];
  const ffmpeg = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${WIDTH}x${HEIGHT}`,
    '-framerate', String(FPS), '-i', 'pipe:0', '-i', audioPath,
    ...picture, '-c:v', 'libx264', '-preset', opts.preset ?? 'ultrafast', '-threads', '4',
    '-pix_fmt', 'yuv420p', '-b:v', '6000k', '-minrate', '6000k', '-maxrate', '6000k',
    '-bufsize', '6000k', '-x264-params', 'nal-hrd=cbr:filler=1',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', outputPath,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  // Child-process callbacks may run outside the request's async context, so capture the ID now.
  const correlationId = getCorrelationId();
  let errors = '';
  // Set when we killed FFmpeg ourselves, so the exit is reported as a cancel/timeout rather than an FFmpeg failure.
  let terminated: Error | null = null;
  ffmpeg.stderr.setEncoding('utf8').on('data', (text: string) => {
    errors = (errors + text).slice(-4096);
  });
  const status = new Promise<void>((resolve, reject) => {
    ffmpeg.once('error', reject);
    ffmpeg.once('close', (code) => {
      if (terminated) reject(terminated);
      else if (code === 0) resolve();
      else {
        // stderr names temp paths and codec internals: keep it in the server log, not the response.
        getLogger().error({ correlationId, ffmpegExitCode: code ?? 'terminated', ffmpegStderr: errors.trim() }, 'FFmpeg render failed');
        reject(renderError(500, 'The render failed in FFmpeg. Details are in the server log.'));
      }
    });
  });
  const terminate = (error: Error): void => {
    if (terminated) return;
    terminated = error;
    ffmpeg.kill('SIGKILL');
  };
  const timeout = setTimeout(() => {
    const seconds = Math.round(timeoutMs / 1000);
    terminate(Object.assign(
      renderError(504, `The render took longer than ${seconds} seconds and was stopped. Try again; if it keeps happening, raise RENDER_TIMEOUT_SECONDS.`),
      { code: 'TIMED_OUT', retryable: true },
    ));
  }, timeoutMs);
  const onAbort = (): void => terminate(abortError());
  signal?.addEventListener('abort', onAbort, { once: true });

  let fed = 0;
  let lastPct = -1;
  function* counted() {
    for (const frame of frames) {
      if (signal?.aborted) return;
      yield frame;
      fed += 1;
      const pct = Math.min(100, Math.floor((fed * 100) / frameCount));
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress?.(pct);
      }
    }
  }
  try {
    const results = await Promise.allSettled([pipeline(Readable.from(counted()), ffmpeg.stdin), status]);
    if (terminated) throw terminated;
    for (const result of results.reverse()) {
      if (result.status === 'rejected') throw result.reason;
    }
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
    ffmpeg.kill('SIGKILL');
  }
}

/** The canvas and FFmpeg renderer: every frame is drawn here and piped to FFmpeg. */
export const canvasEncoder: MasterEncoder = async (input) => {
  const { scenes, title, frameCount, captionWords, audioPath, videoPath, clips, workDir, signal } = input;
  const footage = Boolean(clips) || videoPath !== null;
  // Fonts must be registered before the first draw; the load proof goes into the QA report (QA-05).
  const fonts = registerBrandFonts();
  const canvas = createCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const recorder = recordTextBoxes(context);
  const layout: LayoutSample[] = [];
  const logo = input.includeBrandMark
    ? await loadImage(fileURLToPath(new URL('../public/' + BRAND_LOGO_FILE, import.meta.url)))
    : undefined;
  function* frames() {
    for (let frame = 0; frame < frameCount; frame++) {
      const sampled = frame % LAYOUT_SAMPLE_EVERY_N_FRAMES === 0;
      recorder.boxes.length = 0;
      renderVideoFrame(sampled ? recorder.ctx : context, {
        scenes, topicTitle: title, timeSec: frame / FPS, overlay: 'none', includeBrandMark: Boolean(logo),
        captionWords, overlayOnly: footage,
        brandLogoImg: logo as unknown as HTMLImageElement | undefined,
      });
      // Bounded memory: every third frame, at most 200 boxes per sample (T-05-07-03).
      if (sampled) layout.push({ timeSec: frame / FPS, boxes: recorder.boxes.slice(0, 200) });
      yield Buffer.from(canvas.data());
    }
  }

  const masterPath = path.join(workDir, 'master.mp4');
  const film = videoPath ? await filmPictureTrack(videoPath, frameCount, workDir, signal) : null;
  const baseVideo = clips ? await assembleClipVideo(clips, workDir, signal) : film?.path;
  await encodeFrames(frames(), audioPath, masterPath, frameCount, { signal, timeoutMs: input.timeoutMs, onProgress: input.onProgress, baseVideo });
  return { masterPath, layout, fonts, ...(film?.note ? { pictureNote: film.note } : {}) };
};

let loadRemotionEncoder: (() => Promise<MasterEncoder>) | null = null;

/** Sets how the Remotion encoder is loaded; null removes it. */
export function setRemotionEncoderLoader(loader: (() => Promise<MasterEncoder>) | null): void {
  loadRemotionEncoder = loader;
}

// Registered here, so every process that submits or runs renders has it. A missing bundle is refused at submit too.
setRemotionEncoderLoader(async () => {
  const [{ bundlePath }, { remotionEncoder: encode }] = await Promise.all([import('./remotion/bundlePath'), import('./remotion/renderer')]);
  try {
    bundlePath();
  } catch (err) {
    throw renderError(503, err instanceof Error ? err.message : 'The video bundle is missing.');
  }
  return encode;
});

async function remotionEncoder(timeline: NarrationTimeline | null | 'pending'): Promise<MasterEncoder> {
  if (!loadRemotionEncoder) throw renderError(503, 'The Remotion renderer is not available in this build. Set RENDER_ENGINE=canvas.');
  if (!timeline) {
    throw renderError(400, 'The Remotion renderer needs a voiceover take with word timings. Generate the voiceover, or set RENDER_ENGINE=canvas.');
  }
  return loadRemotionEncoder();
}

/**
 * Refuses what `encoderFor(engine)` would refuse, so a caller can find out before it pays for narration or captions.
 * `pending` is a take that is still being made, so its timeline cannot be judged yet.
 */
export async function assertEncoderReady(engine: RenderEngine, timeline: NarrationTimeline | null | 'pending'): Promise<void> {
  if (engine === 'remotion') await remotionEncoder(timeline);
  if (engine === 'compositor' && !timeline) {
    throw renderError(400, 'This video needs a voiceover with word timings. Generate the voiceover, then render again.');
  }
}

/** The chosen engine's encoder. An engine that cannot run throws; it is never replaced by the other one. */
export function encoderFor(engine: RenderEngine): MasterEncoder {
  if (engine === 'canvas') return canvasEncoder;
  if (engine === 'compositor') return async (input) => (await import('./compositorEncoder')).compositorEncoder(input);
  return async (input) => (await remotionEncoder(input.timeline))(input);
}
