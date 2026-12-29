/**
 * Read-only looks at a finished video for MCP agents: still frames, and the text the renderer recorded placing.
 * The file always comes from the studio's own artifact record; callers choose a topic, never a filename.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { z } from 'zod';
import { resolvedLayoutSchema, type Box, type ResolvedLayout } from '../src/video/props';
import type { Sql } from './db/pool';
import { SAFE_ZONE } from './fileQa';
import { parseFrameRate } from './mediaEngine';
import { activeVersion, type ArtifactVersionRecord } from './provenance/artifacts';
import { resolveArtifactFilePath } from './storage';

const run = promisify(execFile);
const TIMEOUT_MS = 30_000;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_INSPECTED_FRAMES = 8;
const DEFAULT_FRAME_COUNT = 4;
const MAX_OVERLAYS = 500;

const topicId = z.number().int().min(0);
const source = z.enum(['master', 'video']).default('master');

export const inspectFramesArgs = z.strictObject({
  topicId, source,
  times: z.array(z.number().min(0).max(3_600)).min(1).max(MAX_INSPECTED_FRAMES).optional(),
  frames: z.array(z.number().int().min(0).max(1_000_000)).min(1).max(MAX_INSPECTED_FRAMES).optional(),
  maxSize: z.number().int().min(128).max(1_920).default(640),
  includeImage: z.boolean().default(true),
}).refine((args) => !(args.times && args.frames), 'Give times or frames, not both.');

export const listOverlaysArgs = z.strictObject({ topicId, timeSec: z.number().min(0).max(3_600).optional() });

export type InspectFramesArgs = z.output<typeof inspectFramesArgs>;

export interface FrameSample { frame: number; sampleTimeSec: number; requestedTimeSec?: number }
export interface VideoFacts { width: number; height: number; fps: number; frameCount: number }

function refuse(message: string, statusCode: number, code: string): Error {
  return Object.assign(new Error(message), { statusCode, safeMessage: true, code });
}

const round = (n: number): number => Math.round(n * 1_000) / 1_000;

/** The pictures to take. Without times or frames, evenly spaced ones that avoid the very first and last. */
export function planSamples(args: Pick<InspectFramesArgs, 'times' | 'frames'>, video: VideoFacts): FrameSample[] {
  const { fps, frameCount } = video;
  const at = (frame: number, requestedTimeSec?: number): FrameSample => {
    if (frame >= frameCount) {
      throw refuse(`The video has ${frameCount} frames (0–${frameCount - 1}, ${round(frameCount / fps)} s); frame ${frame} is past its end.`, 400, 'VALIDATION');
    }
    return { frame, sampleTimeSec: round(frame / fps), ...(requestedTimeSec === undefined ? {} : { requestedTimeSec }) };
  };
  if (args.frames) return args.frames.map((frame) => at(frame));
  // Times are printed to the millisecond, so allow that much rounding to stay on the frame it was read from.
  if (args.times) return args.times.map((time) => at(Math.floor((time + 0.0006) * fps), time));
  return Array.from({ length: DEFAULT_FRAME_COUNT }, (_, i) => at(Math.floor(((i + 0.5) * frameCount) / DEFAULT_FRAME_COUNT)));
}

const probeSchema = z.object({
  streams: z.array(z.object({
    width: z.number().positive(), height: z.number().positive(),
    avg_frame_rate: z.string(), nb_frames: z.string().optional(), duration: z.string().optional(),
  })).min(1),
});

export async function readVideoFacts(file: string): Promise<VideoFacts> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate,nb_frames,duration', '-of', 'json', file,
  ], { timeout: TIMEOUT_MS });
  const [stream] = probeSchema.parse(JSON.parse(stdout)).streams;
  const fps = parseFrameRate(stream.avg_frame_rate);
  const frameCount = Number(stream.nb_frames) || Math.floor(Number(stream.duration) * fps);
  if (!(fps > 0) || !(frameCount > 0)) throw refuse('The length of this video could not be read.', 422, 'VIDEO_UNREADABLE');
  return { width: stream.width, height: stream.height, fps, frameCount };
}

async function jpegOf(file: string, sample: FrameSample, fps: number, maxSize: number): Promise<string> {
  // Half a frame early, so rounding in the file's timestamps cannot land on the next picture.
  const seek = Math.max(0, (sample.frame - 0.5) / fps);
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-ss', seek.toFixed(6), '-i', file, '-map', '0:v:0', '-an', '-frames:v', '1',
    '-vf', `scale=w='min(${maxSize},iw)':h='min(${maxSize},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
    '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1',
  ], { encoding: 'buffer', timeout: TIMEOUT_MS, maxBuffer: MAX_FRAME_BYTES });
  if (stdout.length === 0) throw refuse(`Frame ${sample.frame} could not be read from the video.`, 422, 'VIDEO_UNREADABLE');
  return stdout.toString('base64');
}

async function requireVersion(sql: Sql, topicCode: string, kind: 'master' | 'video'): Promise<ArtifactVersionRecord> {
  const version = await activeVersion(sql, topicCode, kind);
  if (version) return version;
  throw refuse(kind === 'master'
    ? 'This topic has no finished video yet. Render one with render_master_mp4 first.'
    : 'This topic has no generated AI video yet.', 404, 'NOT_FOUND');
}

const identify = (version: ArtifactVersionRecord) => ({ artifactVersionId: version.id, version: version.version, filename: version.filename });

export interface InspectedFrames {
  summary: ReturnType<typeof identify> & VideoFacts & { source: 'master' | 'video'; durationSec: number; samples: FrameSample[] };
  /** Base64 JPEGs in the order of `samples`; empty when only the measurements were asked for. */
  images: string[];
}

export async function inspectFrames(sql: Sql, topicCode: string, args: InspectFramesArgs, dataDir?: string): Promise<InspectedFrames> {
  const version = await requireVersion(sql, topicCode, args.source);
  const file = resolveArtifactFilePath(topicCode, version.filename, dataDir);
  if (!fs.existsSync(file)) throw refuse('The video file is missing from storage.', 404, 'NOT_FOUND');
  const facts = await readVideoFacts(file);
  const samples = planSamples(args, facts);
  const images: string[] = [];
  // One at a time: a call never runs more than one decoder beside the renders.
  if (args.includeImage) for (const sample of samples) images.push(await jpegOf(file, sample, facts.fps, args.maxSize));
  return {
    summary: { ...identify(version), source: args.source, ...facts, durationSec: round(facts.frameCount / facts.fps), samples },
    images,
  };
}

export interface Overlay {
  id: string;
  kind: 'caption' | 'stat' | 'title' | 'kinetic' | 'label' | 'note' | 'panel' | 'brand';
  text?: string;
  sceneNumber?: number;
  fontSize?: number;
  /** Null start and end: on screen for the whole video. */
  showFromSec: number | null;
  hideAtSec: number | null;
  box: Box;
  insideSafeZone: boolean;
}

const insideSafeZone = ({ x, y, w, h }: Box): boolean =>
  x >= SAFE_ZONE.x0 && x + w <= SAFE_ZONE.x1 && y >= SAFE_ZONE.y0 && y + h <= SAFE_ZONE.y1;

/** Everything the renderer placed over the picture. Ids are stable for one master. */
export function overlaysFrom(layout: ResolvedLayout): Overlay[] {
  const placed = (overlay: Omit<Overlay, 'insideSafeZone'>): Overlay => ({ ...overlay, insideSafeZone: insideSafeZone(overlay.box) });
  return [
    ...layout.captions.flatMap((page, p) => page.lines.map((line, l) => placed({
      id: `caption-${p + 1}-${l + 1}`, kind: 'caption', text: line.text, fontSize: line.fontSize,
      showFromSec: page.startSec, hideAtSec: page.endSec, box: line.box,
    }))),
    ...layout.stats.map(({ text, sceneNumber, fontSize, showFromSec, hideAtSec, box }, i) => placed({
      id: `stat-${i + 1}`, kind: 'stat', text, sceneNumber, fontSize, showFromSec, hideAtSec, box,
    })),
    ...layout.texts.map(({ kind, text, sceneNumber, fontSize, showFromSec, hideAtSec, box }, i) => placed({
      id: `text-${i + 1}`, kind, text, sceneNumber, fontSize, showFromSec, hideAtSec, box,
    })),
    ...layout.panels.map(({ sceneNumber, showFromSec, hideAtSec, box }, i) => placed({
      id: `panel-${i + 1}`, kind: 'panel', sceneNumber, showFromSec, hideAtSec, box,
    })),
    ...(layout.brandMark ? [placed({ id: 'brand', kind: 'brand', showFromSec: null, hideAtSec: null, box: layout.brandMark })] : []),
  ];
}

export const visibleAt = (overlay: Overlay, timeSec: number): boolean =>
  timeSec >= (overlay.showFromSec ?? 0) && timeSec < (overlay.hideAtSec ?? Infinity);

export async function listOverlays(sql: Sql, topicCode: string, timeSec?: number) {
  const version = await requireVersion(sql, topicCode, 'master');
  const stored = resolvedLayoutSchema.safeParse(version.details.captionLayout);
  if (!stored.success) {
    throw refuse('No text positions were recorded for this video. Uploaded videos and older renders have none; use inspect_frames to look at the picture.',
      409, 'LAYOUT_NOT_RECORDED');
  }
  const all = overlaysFrom(stored.data);
  const matching = timeSec === undefined ? all : all.filter((overlay) => visibleAt(overlay, timeSec));
  return {
    ...identify(version), ...(timeSec === undefined ? {} : { timeSec }), safeZone: SAFE_ZONE, total: matching.length,
    ...(matching.length > MAX_OVERLAYS ? { truncated: true } : {}), overlays: matching.slice(0, MAX_OVERLAYS),
  };
}
