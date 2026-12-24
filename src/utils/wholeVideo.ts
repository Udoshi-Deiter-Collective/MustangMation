/**
 * One generated film for a whole storyboard: which models can make it in a single pass, what it costs, and the prompt.
 *
 * Shared by Stage 3 and the server so the page refuses exactly what the server would, before anything is paid for.
 */
import type { StoryboardScene } from '../types/pipeline';
import { plainColours } from './videoClips';

export interface VideoModel {
  label: string;
  minSec: number;
  maxSec: number;
  /** Runway credits per second of output ($0.01 each), for the size requested; used for estimates only. */
  creditsPerSec: number;
  quality: string;
  promptMax: number;
  /** How the model counts its prompt limit. */
  promptUnit: 'characters' | 'bytes';
  note: string;
}

/** From Runway's model and pricing guides, December 2026, in order of preference. */
export const VIDEO_MODELS = {
  muse_video_2: {
    label: 'Muse Video 2', minSec: 4, maxSec: 30, creditsPerSec: 8, quality: '720p', promptMax: 32_000, promptUnit: 'characters',
    note: 'Rated highest in blind comparisons, and the cheapest. Up to 30 seconds; enlarged from 720p.',
  },
  pixverse_v7: {
    label: 'PixVerse V7', minSec: 3, maxSec: 60, creditsPerSec: 14.208, quality: '1080p', promptMax: 2048, promptUnit: 'bytes',
    note: 'The only one that makes 60 seconds in one pass. Needs short scene descriptions.',
  },
  happywan: {
    label: 'HappyWan', minSec: 2, maxSec: 45, creditsPerSec: 20, quality: '1080p', promptMax: 25_000, promptUnit: 'characters',
    note: 'Full 1080p with room for detailed scene descriptions. Up to 45 seconds.',
  },
} as const satisfies Record<string, VideoModel>;

export type VideoModelId = keyof typeof VIDEO_MODELS;
export const VIDEO_MODEL_IDS = Object.keys(VIDEO_MODELS) as VideoModelId[];

export function isVideoModelId(value: unknown): value is VideoModelId {
  return typeof value === 'string' && Object.hasOwn(VIDEO_MODELS, value);
}

/** How far the picture may be slowed to fill the storyboard; more than this starts to look like slow motion. */
export const MAX_VIDEO_STRETCH = 1.15;

/** Whole seconds to request, or null when the model cannot cover the storyboard in one pass. */
export function videoSeconds(model: VideoModelId, totalSec: number): number | null {
  const { minSec, maxSec } = VIDEO_MODELS[model];
  if (!Number.isFinite(totalSec) || totalSec <= 0 || totalSec > maxSec * MAX_VIDEO_STRETCH + 0.001) return null;
  return Math.min(maxSec, Math.max(minSec, Math.ceil(totalSec - 0.001)));
}

export function defaultVideoModel(totalSec: number): VideoModelId {
  return VIDEO_MODEL_IDS.find((id) => videoSeconds(id, totalSec) !== null) ?? VIDEO_MODEL_IDS[0];
}

export function estimateVideoCostUsd(model: VideoModelId, seconds: number): number {
  return Math.ceil(Number((seconds * VIDEO_MODELS[model].creditsPerSec).toFixed(3))) / 100;
}

export interface VideoShot { sceneNumber: number; fromSec: number; toSec: number; action: string }
export interface VideoContent { style: string; characters: string; shots: VideoShot[]; totalSec: number }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Each scene runs until the next one starts, as it does in the finished video. */
export function videoShots(scenes: readonly StoryboardScene[]): Pick<VideoContent, 'shots' | 'totalSec'> {
  const ordered = [...scenes].sort((a, b) => a.startSec - b.startSec || a.sceneNumber - b.sceneNumber);
  const totalSec = ordered.reduce((max, s) => Math.max(max, s.endSec), 0);
  return {
    totalSec,
    shots: ordered.map((scene, i) => ({
      sceneNumber: scene.sceneNumber,
      fromSec: i === 0 ? 0 : scene.startSec,
      toSec: ordered[i + 1]?.startSec ?? totalSec,
      action: oneLine(scene.visualAction ?? ''),
    })),
  };
}

/** Runway reads @name as a reference to an attached picture, and none is attached. */
const plain = (text: string): string => plainColours(oneLine(text)).replace(/@/g, '');
const clock = (sec: number): string => String(Math.round(sec * 10) / 10);

/** `seconds` is the length of the video being made; shot times are moved onto its clock, so they land right once it is stretched. */
export function buildVideoPrompt(content: VideoContent, seconds: number): string {
  const { style, characters, shots, totalSec } = content;
  const at = (sec: number): string => clock((sec * seconds) / totalSec);
  return [
    `One ${seconds}-second vertical 9:16 film in ${shots.length} shots, all in this visual style: ${plain(style)}`,
    'Every person, object and place looks identical every time it returns.',
    ...(characters.trim() ? [`Characters: ${plain(characters)} Anyone else looks clearly different from them.`] : []),
    ...shots.map((s) => `[${at(s.fromSec)}-${at(s.toSec)}s] ${plain(s.action)}`),
    'The picture fills the frame. Nobody talks to camera. No text, captions, numbers, logos, watermarks, borders or split screens.',
  ].join('\n');
}

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** How far the prompt is over the model's limit, in the unit it counts; 0 when it fits. */
export function promptOverrun(model: VideoModelId, prompt: string): number {
  const { promptMax, promptUnit } = VIDEO_MODELS[model];
  return Math.max(0, (promptUnit === 'bytes' ? utf8Length(prompt) : prompt.length) - promptMax);
}

/** Why this model cannot make this storyboard, in words for the editor; null when it can. */
export function videoProblem(model: VideoModelId, content: VideoContent): string | null {
  const { label, maxSec } = VIDEO_MODELS[model];
  if (content.shots.length === 0) return 'The storyboard has no scenes.';
  const seconds = videoSeconds(model, content.totalSec);
  if (seconds === null) return `${label} makes at most ${maxSec} seconds in one pass, and this storyboard is ${clock(content.totalSec)} seconds. Choose another model.`;
  const empty = content.shots.filter((s) => !s.action).map((s) => s.sceneNumber);
  if (empty.length > 0) return `Describe the visual action for scene ${empty.join(', ')} first.`;
  const over = promptOverrun(model, buildVideoPrompt(content, seconds));
  if (over === 0) return null;
  const other = VIDEO_MODEL_IDS.find((id) => {
    const sec = id === model ? null : videoSeconds(id, content.totalSec);
    return sec !== null && promptOverrun(id, buildVideoPrompt(content, sec)) === 0;
  });
  return `The scene descriptions, style and characters are about ${over} characters too long for ${label}. Shorten the visual actions${other ? `, or choose ${VIDEO_MODELS[other].label}` : ''}.`;
}
