/**
 * One generated film for a whole storyboard: which models can make it in a single pass, what it costs, and the prompt.
 *
 * Shared by Stage 3 and the server so the page refuses exactly what the server would, before anything is paid for.
 */
import type { StoryboardScene } from '../types/pipeline';
import { plainColours } from './videoClips';

export interface VideoProvider { label: string; site: string; account: string }

/** Where a video can be made. Each needs its own account; Admin shows which are connected. */
export const VIDEO_PROVIDERS = {
  runway: { label: 'Runway', site: 'https://runwayml.com', account: 'Runway' },
  higgsfield: { label: 'Higgsfield', site: 'https://higgsfield.ai', account: 'Higgsfield' },
  fal: { label: 'fal.ai', site: 'https://fal.ai', account: 'fal.ai' },
  omni: { label: 'Google Omni', site: 'https://ai.google.dev', account: 'Google Gemini API' },
  openart: { label: 'OpenArt', site: 'https://openart.ai', account: 'OpenArt' },
} as const satisfies Record<string, VideoProvider>;

export type VideoProviderId = keyof typeof VIDEO_PROVIDERS;
export const VIDEO_PROVIDER_IDS = Object.keys(VIDEO_PROVIDERS) as VideoProviderId[];
export type VideoProviderReadiness = Record<VideoProviderId, boolean>;
export const NO_VIDEO_PROVIDERS: VideoProviderReadiness = { runway: false, higgsfield: false, fal: false, omni: false, openart: false };

export interface VideoModel {
  provider: VideoProviderId;
  label: string;
  minSec: number;
  maxSec: number;
  /** List price per second of output at the size requested; null when only the provider can say. Used for estimates only. */
  usdPerSec: number | null;
  quality: string;
  promptMax: number;
  /** How the model counts its prompt limit. */
  promptUnit: 'characters' | 'bytes';
  note: string;
}

const MUSE = { label: 'Muse Video 2', minSec: 4, maxSec: 30, quality: '720p', promptMax: 32_000, promptUnit: 'characters', note: 'Rated highest in blind comparisons, and among the cheapest. Up to 30 seconds; enlarged from 720p.' } as const;
const PIXVERSE = { label: 'PixVerse V7', minSec: 3, maxSec: 60, quality: '1080p', promptMax: 20_000, promptUnit: 'characters', note: 'The only one that makes 60 seconds in one pass.' } as const;
const HAPPYWAN = { label: 'HappyWan', minSec: 2, maxSec: 45, quality: '1080p', promptMax: 25_000, promptUnit: 'characters', note: 'Full 1080p with room for detailed scene descriptions. Up to 45 seconds.' } as const;
const KLING = { label: 'Kling 4.5 Preview', minSec: 3, maxSec: 45, quality: '1080p', promptMax: 52_000, promptUnit: 'characters', note: 'The newest Kling, still a preview. Full 1080p, up to 45 seconds.' } as const;

/** From each provider's own model and price pages, December 2026, in order of preference. */
export const VIDEO_MODELS = {
  muse_video_2: { ...MUSE, provider: 'runway', usdPerSec: 0.08 },
  higgsfield_muse_video_2: { ...MUSE, provider: 'higgsfield', usdPerSec: 0.08 },
  fal_muse_video_2: { ...MUSE, provider: 'fal', usdPerSec: 0.08 },
  fal_pixverse_v7: { ...PIXVERSE, provider: 'fal', usdPerSec: 0.14208 },
  pixverse_v7: {
    ...PIXVERSE, provider: 'runway', usdPerSec: 0.14208, promptMax: 2048, promptUnit: 'bytes',
    note: 'The only one that makes 60 seconds in one pass. Runway accepts short scene descriptions only; fal.ai runs the same model with room for long ones.',
  },
  google_omni: {
    provider: 'omni', label: 'Google Omni 1.2', minSec: 3, maxSec: 30, usdPerSec: 0.0695, quality: '720p', promptMax: 20_000, promptUnit: 'characters',
    note: 'Films up to 15 seconds, then continues its own film in one or two more steps. It looks back 10 seconds each time, so details can drift more than in a true single pass. Google does not say how it bills the added steps: past 15 seconds, the cost could be more than twice the estimate.',
  },
  happywan: { ...HAPPYWAN, provider: 'runway', usdPerSec: 0.2 },
  higgsfield_happywan: { ...HAPPYWAN, provider: 'higgsfield', usdPerSec: 0.2 },
  fal_happywan: { ...HAPPYWAN, provider: 'fal', usdPerSec: 0.2 },
  higgsfield_kling_4_5: { ...KLING, provider: 'higgsfield', usdPerSec: 0.197 },
  fal_kling_4_5: { ...KLING, provider: 'fal', usdPerSec: 0.246 },
  fal_seedance_2_6: {
    // Billed per token: 720 x 1280 x 24 / 1024 tokens a second at $0.0234 per 1,000.
    provider: 'fal', label: 'Seedance 2.6', minSec: 4, maxSec: 30, usdPerSec: 0.50544, quality: '720p', promptMax: 20_000, promptUnit: 'characters',
    note: 'ByteDance\'s best model for fast action, and by far the most expensive here. Up to 30 seconds.',
  },
  openart_muse_video_2: { ...MUSE, provider: 'openart', usdPerSec: null },
  openart_pixverse_v7: { ...PIXVERSE, provider: 'openart', usdPerSec: null },
  openart_happywan: { ...HAPPYWAN, provider: 'openart', usdPerSec: null },
  openart_kling_4_5: { ...KLING, provider: 'openart', usdPerSec: null },
} as const satisfies Record<string, VideoModel>;

export type VideoModelId = keyof typeof VIDEO_MODELS;
/** The models one provider runs, so each adapter's table is checked for completeness. */
export type VideoModelOf<P extends VideoProviderId> = { [K in VideoModelId]: (typeof VIDEO_MODELS)[K]['provider'] extends P ? K : never }[VideoModelId];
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

/** Rounded up to a whole cent; null when only the provider knows the price. */
export function estimateVideoCostUsd(model: VideoModelId, seconds: number): number | null {
  const { usdPerSec } = VIDEO_MODELS[model];
  return usdPerSec === null ? null : Math.ceil(Number((seconds * usdPerSec * 100).toFixed(3))) / 100;
}

/** "Muse Video 2 on Runway", because several providers run the same model. */
export function videoModelName(model: VideoModelId): string {
  const { label, provider } = VIDEO_MODELS[model];
  return provider === 'omni' ? label : `${label} on ${VIDEO_PROVIDERS[provider].label}`;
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

/** Several providers read @name as a reference to an attached picture, and none is attached. */
export const promptText = (text: string): string => plainColours(oneLine(text)).replace(/@/g, '');
export const clock = (sec: number): string => String(Math.round(sec * 10) / 10);

/** `seconds` is the length of the video being made; shot times are moved onto its clock, so they land right once it is stretched. */
export function buildVideoPrompt(content: VideoContent, seconds: number): string {
  const { style, characters, shots, totalSec } = content;
  const at = (sec: number): string => clock((sec * seconds) / totalSec);
  return [
    `One ${seconds}-second vertical 9:16 film in ${shots.length} shots, all in this visual style: ${promptText(style)}`,
    'Every person, object and place looks identical every time it returns.',
    ...(characters.trim() ? [`Characters: ${promptText(characters)} Anyone else looks clearly different from them.`] : []),
    ...shots.map((s) => `[${at(s.fromSec)}-${at(s.toSec)}s] ${promptText(s.action)}`),
    'The picture fills the frame. Nobody talks to camera. No text, captions, numbers, logos, watermarks, borders or split screens.',
  ].join('\n');
}

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** How far the prompt is over the model's limit, in the unit it counts; 0 when it fits. */
export function promptOverrun(model: VideoModelId, prompt: string): number {
  const { promptMax, promptUnit } = VIDEO_MODELS[model];
  return Math.max(0, (promptUnit === 'bytes' ? utf8Length(prompt) : prompt.length) - promptMax);
}

/** Whether the model can film this storyboard with its prompt as it stands. */
function fits(model: VideoModelId, content: VideoContent): boolean {
  const seconds = videoSeconds(model, content.totalSec);
  return seconds !== null && promptOverrun(model, buildVideoPrompt(content, seconds)) === 0;
}

const isReady = (ready: VideoProviderReadiness) => (id: VideoModelId): boolean => ready[VIDEO_MODELS[id].provider];

/** The first model that can film this storyboard, among the connected providers when any is connected. */
export function defaultVideoModel(content: VideoContent, ready: VideoProviderReadiness): VideoModelId {
  const connected = VIDEO_MODEL_IDS.filter(isReady(ready));
  const choices = connected.length > 0 ? connected : VIDEO_MODEL_IDS;
  return choices.find((id) => fits(id, content)) ?? choices.find((id) => videoSeconds(id, content.totalSec) !== null) ?? choices[0];
}

/** Why this model cannot make this storyboard, in words for the editor; null when it can. */
export function videoProblem(model: VideoModelId, content: VideoContent, ready: VideoProviderReadiness): string | null {
  const { label, maxSec, provider } = VIDEO_MODELS[model];
  if (content.shots.length === 0) return 'The storyboard has no scenes.';
  if (!VIDEO_PROVIDER_IDS.some((id) => ready[id])) return 'No video provider is connected yet. An admin can connect one in Admin, under AI & Media.';
  if (!ready[provider]) return `${VIDEO_PROVIDERS[provider].label} is not connected. An admin can connect it in Admin, under AI & Media.`;
  const other = VIDEO_MODEL_IDS.filter(isReady(ready)).find((id) => id !== model && fits(id, content));
  const seconds = videoSeconds(model, content.totalSec);
  if (seconds === null) {
    const next = other ? `Choose ${videoModelName(other)} instead.` : 'No connected provider makes one this long.';
    return `${label} makes at most ${maxSec} seconds in one pass, and this storyboard is ${clock(content.totalSec)} seconds. ${next}`;
  }
  const empty = content.shots.filter((s) => !s.action).map((s) => s.sceneNumber);
  if (empty.length > 0) return `Describe the visual action for scene ${empty.join(', ')} first.`;
  const over = promptOverrun(model, buildVideoPrompt(content, seconds));
  if (over === 0) return null;
  return `The scene descriptions, style and characters are about ${over} characters too long for ${videoModelName(model)}. Shorten the visual actions${other ? `, or choose ${videoModelName(other)}` : ''}.`;
}
