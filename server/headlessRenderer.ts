import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getLogger } from './logger';
import { getCorrelationId } from './requestContext';
import { parseGraphicLabels } from '../src/data/visualTemplates';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { CaptionWord, MasterRenderResult } from '../src/types/media';
import type { CaptionTimings, Stage3StoryboardOutput, StoryboardScene, VideoFormat } from '../src/types/pipeline';
import { FORMAT_WINDOWS, timedScenes, type NarrationTimeline } from '../src/utils/narrationTimeline';
import { renderVideoFrame } from '../src/utils/canvasRenderer';
import { getProductionSettings } from './adminSettings';
import { jobConfig } from './jobs/config';
import { runStage4TtsSynthesis } from './pipelineService';
import { providerError, requireCredential, transcribeCaptions } from './providerClient';
import { wavDurationSec } from './jobs/handlers/tts';
import { assembleClipVideo, filmPictureTrack, placeClipNarration, type ClipSource } from './clipMedia';
import { renderMasterAudio } from './headlessAudio';
import {
  computeCaptionBaseline, effectiveCaptionWords, providerBaselineReusable, renderCaptionBasis, takeReproducible,
  timelineBaseline, timelineCaptionBasis, type CaptionBaseline,
} from './captionTimings';
import { detectMediaBinaries, finalizeMasterArtifact } from './mediaEngine';
import { registerBrandFonts } from './brandFonts';
import { LAYOUT_SAMPLE_EVERY_N_FRAMES, type FontStatus } from './fileQa';
import { recordTextBoxes, type LayoutSample } from './frameLayout';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';
import { markIdempotencySpent } from './idempotencySpend';

// Only these fields feed a render; edits to anything else mid-render must not discard it.
export const RENDER_INPUT_FIELDS = ['format', 'videoStyle', 'stage3.scenes', 'stage4.audioDirection', 'stage4.ttsGeneratedAt', 'stage4.ttsProvider', 'stage4.captionTimings', 'stage4.visualSource', 'stage4.useSceneClips', 'stage4.videoStyle', 'stage3.characters'];
export const RUN_CHANGED_MESSAGE = 'The run changed during rendering. Render the current storyboard to update its QA status.';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;

export type RenderStep = 'narration' | 'captions' | 'encoding' | 'qa_checks';

export interface HeadlessRenderOptions {
  topicCode: string;
  title: string;
  format: VideoFormat;
  storyboard?: Stage3StoryboardOutput;
  includeBrandMark?: boolean;
  voiceoverProvider?: MasterRenderResult['voiceoverProvider'];
  dataDir?: string;
  signal?: AbortSignal;
  onStep?: (step: RenderStep) => void | Promise<void>;
  /** Whole percent of frames fed to FFmpeg; called only when the value changes. */
  onProgress?: (pct: number) => void;
  timeoutMs?: number;
  /** The active voiceover version file; null forces local/provider synthesis. Never an implicit fixed-name lookup. */
  voiceoverPath: string | null;
  /**
   * Awaited right after each paid provider call returns, so the job records spent_at before doing anything else and a
   * crash in the following local work can never rerun (and pay for) that call again (WR-03).
   */
  markSpent?: () => Promise<void>;
  /** Voiceover and caption routing frozen when the job was submitted; defaults to the current Admin routing. */
  routing?: { voiceover: 'studio' | 'gemini' | 'elevenlabs'; captions: 'studio' | 'deepgram' | 'elevenlabs' };
  /** Generated clips to assemble the master from, one per scene; they also supply the narration. */
  clips?: (ClipSource & { versionId: number })[] | null;
  /** One generated film used as the picture. Its sound is dropped: narration and music are made as for drawn graphics. */
  videoPath?: string | null;
  outputFilename?: string;
  failedFilename?: string;
  /** Stored caption timings: a current provider baseline is reused (no paid call) and current editor edits are drawn. */
  captionTimings?: CaptionTimings;
  /** The active voiceover take, for the caption basis. */
  voiceoverVersion?: { id: number; fingerprint: string | null } | null;
  /** The saved take's timeline (D-01): it sets the length, the scene cuts and the caption words. Not used with `clips`. */
  timeline?: NarrationTimeline;
}

/** Render result plus internal caption-timing facts; the job handler strips these before storing the master record. */
export type HeadlessRenderResult = MasterRenderResult & {
  captionTimings?: CaptionTimings;
  captionWordsUsed?: CaptionWord[];
  /** Brand fonts as registered for this render; stored on the version so Re-run QA judges the file's fonts. */
  fontStatus?: FontStatus;
};

function abortError(): Error {
  return Object.assign(new Error('The render was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

function renderError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode, safeMessage: true });
}

/** Everything about a storyboard that does not depend on how long the master will be. */
export function approvedScenes(storyboard: Stage3StoryboardOutput | undefined): StoryboardScene[] {
  if (storyboard?.verificationStatus !== 'approved' || !Array.isArray(storyboard.scenes) || !storyboard.scenes.length) {
    throw renderError(400, 'Approve a storyboard before rendering a master.');
  }
  const scenes = storyboard.scenes;
  if (scenes.length > 32 || scenes.some((scene) =>
    !scene || !Number.isFinite(scene.startSec) || !Number.isFinite(scene.endSec) ||
    scene.startSec < 0 || scene.endSec <= scene.startSec ||
    typeof scene.voiceover !== 'string' || scene.voiceover.length > 650 ||
    typeof scene.kineticText !== 'string' || scene.kineticText.length > 160 ||
    !Array.isArray(scene.highlightWords) || scene.highlightWords.some((word) => typeof word !== 'string')
  )) {
    throw renderError(400, 'Storyboard contains invalid scene timing or caption fields.');
  }
  if (scenes.some((scene) => parseGraphicLabels(scene.graphicLabels) === null)) {
    throw renderError(400, 'Storyboard contains invalid on-screen labels. Use short text in the template label fields.');
  }
  if (!scenes.some((scene) => scene.voiceover.trim())) {
    throw renderError(400, 'Add narration to the storyboard before rendering.');
  }
  return scenes;
}

/**
 * With a timeline the narration is the clock: its length is judged against the format, and the returned scenes are
 * copies carrying its times. The planned times only have to be well formed (D-17).
 */
export function validateStoryboard(storyboard: Stage3StoryboardOutput | undefined, format: VideoFormat, timeline?: NarrationTimeline) {
  const scenes = approvedScenes(storyboard);
  const duration = timeline ? timeline.durationSec : Math.max(...scenes.map((scene) => scene.endSec));
  const { minSec: min, maxSec: max } = FORMAT_WINDOWS[format];
  if (duration < min || duration > max) {
    throw renderError(400, `${timeline ? 'Narration' : 'Storyboard'} duration is ${duration.toFixed(2)}s. This format requires ${min}–${max}s.`);
  }
  return { scenes: timeline ? timedScenes(scenes, timeline) : scenes, frameCount: Math.round(duration * FPS) };
}

interface EncodeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (pct: number) => void;
  /** A finished picture track; the frames are then transparent overlays drawn on top of it. */
  baseVideo?: string;
}

async function encodeFrames(frames: Iterable<Buffer>, audioPath: string, outputPath: string, frameCount: number, opts: EncodeOptions = {}) {
  const { signal, onProgress } = opts;
  const timeoutMs = opts.timeoutMs ?? jobConfig().renderTimeoutMs;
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
    ...picture, '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '4',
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

export async function renderHeadlessMaster(options: HeadlessRenderOptions): Promise<HeadlessRenderResult> {
  const { topicCode, title, format, storyboard, includeBrandMark, dataDir } = options;
  const timeline = options.clips ? undefined : options.timeline;
  if (timeline && !(options.voiceoverPath && options.voiceoverVersion)) throw renderError(400, 'Generate a voiceover before rendering on the narration clock.');
  const { scenes, frameCount } = validateStoryboard(storyboard, format, timeline);
  const code = assertSafeTopicCode(topicCode);
  const capabilities = await detectMediaBinaries();
  if (!capabilities.ffmpegAvailable || !capabilities.ffprobeAvailable) {
    throw renderError(503, 'Install FFmpeg and FFprobe to render a master.');
  }

  const { signal, onStep } = options;
  const topicDir = getTopicRenderDir(code, dataDir);

  let workDir: string | undefined;
  try {
    if (signal?.aborted) throw abortError();
    workDir = await mkdtemp(path.join(topicDir, '.render-'));
    await onStep?.('narration');
    const clips = options.clips ?? null;
    const videoPath = clips ? null : options.videoPath ?? null;
    const footage = clips !== null || videoPath !== null;
    const savedVoiceover = clips ? undefined : options.voiceoverPath ?? undefined;
    const clipVersionIds = clips ? clips.map((c) => c.versionId) : null;
    const routing = options.routing ?? getProductionSettings().routing;
    const basis = timeline && options.voiceoverVersion
      ? timelineCaptionBasis({ scenes, voiceover: options.voiceoverVersion })
      : renderCaptionBasis({
        scenes,
        voiceover: savedVoiceover && options.voiceoverVersion
          ? { id: options.voiceoverVersion.id, fingerprint: options.voiceoverVersion.fingerprint, provider: options.voiceoverProvider ?? '' }
          : null,
        routing, clipVersionIds,
      });
    // A clip's narration is a stored file, so it is the same take on every render, like a saved voiceover.
    const fixedTake = Boolean(savedVoiceover) || clips !== null;
    const reuseProviderBaseline = providerBaselineReusable({
      stored: options.captionTimings, basis, captionsRoute: routing.captions, hasSavedVoiceover: fixedTake, voiceRoute: routing.voiceover,
    });
    // A timed take or a stored transcript needs no credential; every other provider route fails fast before any paid voice call.
    if (!timeline && routing.captions !== 'studio' && !reuseProviderBaseline) {
      requireCredential(routing.captions, routing.captions === 'deepgram' ? 'Deepgram' : 'ElevenLabs');
    }
    let narration = savedVoiceover;
    let voiceoverProvider = clips ? undefined : savedVoiceover ? options.voiceoverProvider : routing.voiceover;
    if (!clips && !narration && routing.voiceover !== 'studio') {
      // purpose 'job': no SDK-level retries inside a job; the job's own pre-spend retry policy is the only one.
      const generated = await runStage4TtsSynthesis({
        text: scenes.map((scene) => scene.voiceover).join(' '), signal, provider: routing.voiceover, purpose: 'job',
      });
      markIdempotencySpent();
      await options.markSpent?.();
      const audio = Buffer.from(generated.audioBase64, 'base64');
      // FFmpeg cannot probe headerless or non-WAV audio; say so instead of failing later with a generic error (P2 WR-07).
      if (generated.mimeType !== 'audio/wav' || wavDurationSec(audio) === null) {
        throw providerError(502, `The voice provider returned audio the studio cannot use (${generated.mimeType}). Try again, or choose another voice provider in Admin.`, {
          category: 'failed', retryable: false, possiblyAccepted: true,
        });
      }
      narration = path.join(workDir, 'generated.wav');
      await writeFile(narration, audio);
      voiceoverProvider = generated.provider;
    }
    const clipNarration = clips ? await placeClipNarration({ scenes, clips, frameCount, signal }) : undefined;
    const { audioPath, dryNarration, narrationTiming, placement } = await renderMasterAudio({
      scenes,
      durationSec: frameCount / FPS,
      workDir,
      savedVoiceover: narration,
      narrationSpeed: timeline?.speed,
      clipNarration,
      needDryNarration: !timeline && routing.captions !== 'studio',
      signal,
    });
    if (signal?.aborted) throw abortError();
    await onStep?.('captions');
    let baseline: CaptionBaseline;
    if (timeline) {
      baseline = timelineBaseline(timeline);
    } else if (routing.captions === 'studio') {
      baseline = await computeCaptionBaseline({
        scenes, placement, voiceoverPath: narration ?? null,
        voiceoverIsStudio: Boolean(savedVoiceover) && voiceoverProvider === 'studio',
        captionsRoute: routing.captions, stored: options.captionTimings, basis, signal,
      });
    } else if (reuseProviderBaseline) {
      // Paid word timestamps are kept; nothing changed, so there is nothing to pay for again.
      baseline = { available: true, words: options.captionTimings?.baseline ?? [], source: 'provider', ...(options.captionTimings?.provider ? { provider: options.captionTimings.provider } : {}) };
    } else if (dryNarration) {
      const words = await transcribeCaptions(routing.captions, dryNarration, { signal });
      markIdempotencySpent();
      await options.markSpent?.();
      baseline = { available: true, words, source: 'provider', provider: routing.captions };
    } else {
      baseline = { available: false, reason: 'no_narration' };
    }
    const captionWords = effectiveCaptionWords(options.captionTimings, basis, baseline, {
      reproducible: takeReproducible({ hasSavedVoiceover: fixedTake, voiceRoute: routing.voiceover }),
    });

    // Fonts must be registered before the first draw; the load proof goes into the QA report (QA-05).
    const fonts = registerBrandFonts();
    const canvas = createCanvas(WIDTH, HEIGHT);
    const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    const recorder = recordTextBoxes(context);
    const layout: LayoutSample[] = [];
    const logo = includeBrandMark
      ? await loadImage(fileURLToPath(new URL('../public/assets/aistudio/mustangmation_0fe0acca.png', import.meta.url)))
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

    const temporaryMaster = path.join(workDir, 'master.mp4');
    await onStep?.('encoding');
    const film = videoPath ? await filmPictureTrack(videoPath, frameCount, workDir, signal) : null;
    const baseVideo = clipNarration ? await assembleClipVideo(clipNarration.placed, workDir, signal) : film?.path;
    await encodeFrames(frames(), audioPath, temporaryMaster, frameCount, { signal, timeoutMs: options.timeoutMs, onProgress: options.onProgress, baseVideo });
    if (signal?.aborted) throw abortError();
    await onStep?.('qa_checks');
    const result = await finalizeMasterArtifact({
      temporaryMaster, topicCode: code, format, dataDir, filename: options.outputFilename, failedFilename: options.failedFilename,
      measure: { source: 'studio-render', layout, fonts, signal, footage },
    });
    if (signal?.aborted) {
      // Cancelled after the master was renamed into place: remove it, since a cancelled version keeps no file.
      await rm(resolveArtifactFilePath(code, result.filename, dataDir), { force: true });
      throw abortError();
    }
    // A finished master is irreversible work; later bookkeeping failures must not let a retry render (and pay) again.
    markIdempotencySpent();
    return {
      ...result,
      narration: clips ? 'generated-clips' : savedVoiceover ? 'saved-voiceover' : narration ? 'generated-voiceover' : 'local-synthesis',
      voiceoverProvider,
      captionProvider: routing.captions,
      ...(timeline?.source === 'estimated' ? { captionsEstimated: true } : {}),
      fontStatus: { loaded: [...fonts.loaded], missing: [...fonts.missing] },
      ...(narrationTiming ? { narrationTiming } : {}),
      ...(clipNarration?.notes.length ? { clipNotes: clipNarration.notes } : film?.note ? { clipNotes: [film.note] } : {}),
      ...(baseline.available ? {
        captionTimings: {
          basis,
          baselineSource: baseline.source,
          // A timeline's words are stored on the take itself.
          ...(baseline.source === 'provider' && !timeline ? { provider: baseline.provider, baseline: baseline.words } : {}),
        },
        captionWordsUsed: captionWords,
      } : {}),
    };
  } finally {
    if (workDir) await rm(workDir, { force: true, recursive: true });
  }
}
