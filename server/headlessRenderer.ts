import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getLogger } from './logger';
import { getCorrelationId } from './requestContext';
import { parseGraphicLabels } from '../src/data/visualTemplates';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { MasterRenderResult } from '../src/types/media';
import { buildStage4FromStoryboard, recordMasterRender } from '../src/utils/productionRun';
import type { ProductionRun, Stage3StoryboardOutput, VideoFormat } from '../src/types/pipeline';
import { renderVideoFrame } from '../src/utils/canvasRenderer';
import { getProductionSettings } from './adminSettings';
import { runStage4TtsSynthesis } from './pipelineService';
import { requireCredential, transcribeCaptions } from './providerClient';
import { renderMasterAudio } from './headlessAudio';
import { detectMediaBinaries, finalizeMasterArtifact } from './mediaEngine';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath } from './storage';
import { getSql } from './db/pool';
import { toStorageError } from './db/errors';
import { applyWriteBatch, readItem, recordRenderArtifact } from './db/workspaceRepository';
import { markIdempotencySpent } from './idempotencySpend';
import { diffItem, fieldsOf, stableEqual, stripStrippedFields } from '../src/utils/itemFields';

// Only these fields feed a render; edits to anything else mid-render must not discard it.
const RENDER_INPUT_FIELDS = ['format', 'stage3.scenes', 'stage4.audioDirection', 'stage4.ttsGeneratedAt', 'stage4.ttsProvider'];
const RUN_CHANGED_MESSAGE = 'The run changed during rendering. Render the current storyboard to update its QA status.';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const activeRenders = new Set<string>();

interface HeadlessRenderOptions {
  topicCode: string;
  title: string;
  format: VideoFormat;
  storyboard?: Stage3StoryboardOutput;
  includeBrandMark?: boolean;
  useSavedVoiceover?: boolean;
  voiceoverProvider?: MasterRenderResult['voiceoverProvider'];
  dataDir?: string;
}

function renderError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

function validateStoryboard(storyboard: Stage3StoryboardOutput | undefined, format: VideoFormat) {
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
  const duration = Math.max(...scenes.map((scene) => scene.endSec));
  const [min, max] = format === 'rapid-30s' ? [27, 32] : [62, 68];
  if (duration < min || duration > max) {
    throw renderError(400, `Storyboard duration is ${duration.toFixed(2)}s. This format requires ${min}–${max}s.`);
  }
  return { scenes, frameCount: Math.round(duration * FPS) };
}

async function encodeFrames(frames: Iterable<Buffer>, audioPath: string, outputPath: string, frameCount: number) {
  const ffmpeg = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${WIDTH}x${HEIGHT}`,
    '-framerate', String(FPS), '-i', 'pipe:0', '-i', audioPath,
    '-map', '0:v:0', '-map', '1:a:0', '-frames:v', String(frameCount),
    '-vf', 'setsar=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '4',
    '-pix_fmt', 'yuv420p', '-b:v', '6000k', '-minrate', '6000k', '-maxrate', '6000k',
    '-bufsize', '6000k', '-x264-params', 'nal-hrd=cbr:filler=1',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', outputPath,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  // Child-process callbacks may run outside the request's async context, so capture the ID now.
  const correlationId = getCorrelationId();
  let errors = '';
  ffmpeg.stderr.setEncoding('utf8').on('data', (text: string) => {
    errors = (errors + text).slice(-4096);
  });
  const status = new Promise<void>((resolve, reject) => {
    ffmpeg.once('error', reject);
    ffmpeg.once('close', (code) => {
      if (code === 0) resolve();
      else {
        // stderr names temp paths and codec internals: keep it in the server log, not the response.
        getLogger().error({ correlationId, ffmpegExitCode: code ?? 'terminated', ffmpegStderr: errors.trim() }, 'FFmpeg render failed');
        reject(renderError(500, 'The render failed in FFmpeg. Details are in the server log.'));
      }
    });
  });
  const timeout = setTimeout(() => ffmpeg.kill('SIGKILL'), 180000);
  try {
    const results = await Promise.allSettled([pipeline(Readable.from(frames), ffmpeg.stdin), status]);
    for (const result of results.reverse()) {
      if (result.status === 'rejected') throw result.reason;
    }
  } finally {
    clearTimeout(timeout);
    ffmpeg.kill();
  }
}

export async function renderHeadlessMaster(options: HeadlessRenderOptions): Promise<MasterRenderResult> {
  const { topicCode, title, format, storyboard, includeBrandMark, useSavedVoiceover, dataDir } = options;
  const { scenes, frameCount } = validateStoryboard(storyboard, format);
  const code = assertSafeTopicCode(topicCode);
  const capabilities = await detectMediaBinaries();
  if (!capabilities.ffmpegAvailable || !capabilities.ffprobeAvailable) {
    throw renderError(503, 'Install FFmpeg and FFprobe to render a master.');
  }

  const topicDir = getTopicRenderDir(code, dataDir);
  if (activeRenders.has(topicDir)) throw renderError(409, 'A master render for this topic is already running.');
  activeRenders.add(topicDir);

  let workDir: string | undefined;
  try {
    workDir = await mkdtemp(path.join(topicDir, '.render-'));
    const voicePath = resolveArtifactFilePath(code, `VID_${code}_voiceover.wav`, dataDir);
    const savedVoiceover = useSavedVoiceover !== false && existsSync(voicePath) ? voicePath : undefined;
    const { routing } = getProductionSettings();
    let narration = savedVoiceover;
    let voiceoverProvider = savedVoiceover ? options.voiceoverProvider : routing.voiceover;
    if (routing.captions !== 'studio') requireCredential(routing.captions, routing.captions === 'deepgram' ? 'Deepgram' : 'ElevenLabs');
    if (!narration && routing.voiceover !== 'studio') {
      const generated = await runStage4TtsSynthesis({ text: scenes.map((scene) => scene.voiceover).join(' ') });
      markIdempotencySpent();
      narration = path.join(workDir, 'generated.wav');
      await writeFile(narration, Buffer.from(generated.audioBase64, 'base64'));
      voiceoverProvider = generated.provider;
    }
    const { audioPath, dryNarration, narrationTiming } = await renderMasterAudio({
      scenes,
      durationSec: frameCount / FPS,
      workDir,
      savedVoiceover: narration,
      needDryNarration: routing.captions !== 'studio',
    });
    const captionWords = routing.captions !== 'studio' && dryNarration
      ? await transcribeCaptions(routing.captions, dryNarration)
      : undefined;
    if (captionWords) markIdempotencySpent();

    const canvas = createCanvas(WIDTH, HEIGHT);
    const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    const logo = includeBrandMark
      ? await loadImage(fileURLToPath(new URL('../public/assets/aistudio/mustangmation_0fe0acca.png', import.meta.url)))
      : undefined;
    function* frames() {
      for (let frame = 0; frame < frameCount; frame++) {
        renderVideoFrame(context, {
          scenes, topicTitle: title, timeSec: frame / FPS, overlay: 'none', includeBrandMark: Boolean(logo),
          captionWords,
          brandLogoImg: logo as unknown as HTMLImageElement | undefined,
        });
        yield Buffer.from(canvas.data());
      }
    }

    const temporaryMaster = path.join(workDir, 'master.mp4');
    await encodeFrames(frames(), audioPath, temporaryMaster, frameCount);
    const result = await finalizeMasterArtifact({ temporaryMaster, topicCode: code, format, dataDir });
    // A finished master is irreversible work; later bookkeeping failures must not let a retry render (and pay) again.
    markIdempotencySpent();
    return {
      ...result,
      narration: savedVoiceover ? 'saved-voiceover' : narration ? 'generated-voiceover' : 'local-synthesis',
      voiceoverProvider,
      captionProvider: routing.captions,
      ...(narrationTiming ? { narrationTiming } : {}),
    };
  } finally {
    try {
      if (workDir) await rm(workDir, { force: true, recursive: true });
    } finally {
      activeRenders.delete(topicDir);
    }
  }
}

export async function renderWorkspaceMaster(
  topic: { topicCode: string; title: string },
  run: ProductionRun,
  dataDir?: string,
) {
  const sql = getSql();
  const stored = await readItem(sql, 'run', run.topicId).catch((err: unknown) => { throw toStorageError(err); });
  if (!stored || stored.deleted || !stableEqual(stripStrippedFields('run', stored.value), stripStrippedFields('run', run))) {
    throw renderError(409, RUN_CHANGED_MESSAGE);
  }
  const result = await renderHeadlessMaster({
    ...topic,
    format: run.format,
    storyboard: run.stage3,
    includeBrandMark: run.stage4?.audioDirection.includeBrandMark ?? true,
    useSavedVoiceover: Boolean(run.stage4?.ttsGeneratedAt),
    voiceoverProvider: run.stage4?.ttsProvider,
    dataDir,
  });
  // The file exists on disk whether or not the run write-back succeeds, so record it first.
  await recordRenderArtifact(sql, { topicCode: topic.topicCode, source: 'studio-render', result });
  const stage4 = run.stage4 ?? buildStage4FromStoryboard(topic.topicCode, run.stage3!);
  const next: ProductionRun = { ...run, stage4: recordMasterRender(stage4, result), updatedAt: new Date().toISOString() };
  const base = fieldsOf('run', run.topicId, run);
  const response = await applyWriteBatch(sql, [{
    op: 'update', kind: 'run', id: run.topicId, baseVersion: stored.version,
    changes: diffItem('run', run.topicId, run, next),
    expect: RENDER_INPUT_FIELDS.map((field) => ({ field, base: base.get(field) })),
  }], { atomic: true });
  if (response.results.some((r) => r.status === 'conflict' || r.status === 'rejected')) {
    throw renderError(409, RUN_CHANGED_MESSAGE);
  }
  return result;
}
