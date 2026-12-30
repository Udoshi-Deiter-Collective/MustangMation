/**
 * One generated film for a whole storyboard: which models can make it in a single pass, what it costs, and the prompt.
 *
 * Shared by Stage 3 and the server so the page refuses exactly what the server would, before anything is paid for.
 */
import type { StoryboardScene } from '../types/pipeline';
import type { NarrationTimeline, TimingSource } from './narrationTimeline';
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
  /** Illustrated models film the storyboard from text; presenter models make one image speak the narration. */
  kind: 'illustrated' | 'presenter';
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

const MUSE = { kind: 'illustrated', label: 'Muse Video 2', minSec: 4, maxSec: 30, quality: '720p', promptMax: 32_000, promptUnit: 'characters', note: 'Rated highest in blind comparisons, and among the cheapest. Up to 30 seconds; enlarged from 720p.' } as const;
const PIXVERSE = { kind: 'illustrated', label: 'PixVerse V7', minSec: 3, maxSec: 60, quality: '1080p', promptMax: 20_000, promptUnit: 'characters', note: 'The only one that covers 62 to 68 second masters in one pass: it films 60 seconds, slowed slightly to fit.' } as const;
const HAPPYWAN = { kind: 'illustrated', label: 'HappyWan', minSec: 2, maxSec: 45, quality: '1080p', promptMax: 25_000, promptUnit: 'characters', note: 'Full 1080p with room for detailed scene descriptions. Up to 45 seconds.' } as const;
const KLING = { kind: 'illustrated', label: 'Kling 4.5 Preview', minSec: 3, maxSec: 45, quality: '1080p', promptMax: 52_000, promptUnit: 'characters', note: 'The newest Kling, still a preview. Full 1080p, up to 45 seconds.' } as const;

/** From each provider's own model and price pages, December 2026, in order of preference. */
export const VIDEO_MODELS = {
  muse_video_2: { ...MUSE, provider: 'runway', usdPerSec: 0.08 },
  higgsfield_muse_video_2: { ...MUSE, provider: 'higgsfield', usdPerSec: 0.08 },
  fal_muse_video_2: { ...MUSE, provider: 'fal', usdPerSec: 0.08 },
  fal_pixverse_v7: { ...PIXVERSE, provider: 'fal', usdPerSec: 0.14208 },
  pixverse_v7: {
    ...PIXVERSE, provider: 'runway', usdPerSec: 0.14208, promptMax: 2048, promptUnit: 'bytes',
    note: 'The only one that covers 62 to 68 second masters in one pass: it films 60 seconds, slowed slightly to fit. Runway accepts short scene descriptions only; fal.ai runs the same model with room for long ones.',
  },
  google_omni: {
    provider: 'omni', kind: 'illustrated', label: 'Google Omni 1.2', minSec: 3, maxSec: 30, usdPerSec: 0.0695, quality: '720p', promptMax: 20_000, promptUnit: 'characters',
    note: 'Continues its own film in steps: up to 15 seconds first, then one or two more. It looks back 10 seconds each time, so details can drift more than in a true single pass. Google does not say how it bills the added steps: past 15 seconds, the cost could be more than twice the estimate.',
  },
  happywan: { ...HAPPYWAN, provider: 'runway', usdPerSec: 0.2 },
  higgsfield_happywan: { ...HAPPYWAN, provider: 'higgsfield', usdPerSec: 0.2 },
  fal_happywan: { ...HAPPYWAN, provider: 'fal', usdPerSec: 0.2 },
  higgsfield_kling_4_5: { ...KLING, provider: 'higgsfield', usdPerSec: 0.197 },
  fal_kling_4_5: { ...KLING, provider: 'fal', usdPerSec: 0.246 },
  fal_seedance_2_6: {
    // Billed per token: 720 x 1280 x 24 / 1024 tokens a second at $0.0234 per 1,000.
    provider: 'fal', kind: 'illustrated', label: 'Seedance 2.6', minSec: 4, maxSec: 30, usdPerSec: 0.50544, quality: '720p', promptMax: 20_000, promptUnit: 'characters',
    note: 'ByteDance\'s best model for fast action, and by far the most expensive here. Up to 30 seconds.',
  },
  openart_muse_video_2: { ...MUSE, provider: 'openart', usdPerSec: null },
  openart_pixverse_v7: { ...PIXVERSE, provider: 'openart', usdPerSec: null },
  openart_happywan: { ...HAPPYWAN, provider: 'openart', usdPerSec: null },
  openart_kling_4_5: { ...KLING, provider: 'openart', usdPerSec: null },
  fal_heygen_avatar_6_turbo: {
    kind: 'presenter', provider: 'fal', label: 'HeyGen Avatar 6 Turbo', minSec: 4, maxSec: 120, usdPerSec: 0.05, quality: '1080p', promptMax: 1_200, promptUnit: 'characters',
    note: 'The lower-cost talking presenter, in 1080p. HeyGen does not publish its longest video; the 120 second limit here is unconfirmed.',
  },
  fal_omnihuman_v2: {
    // No prompt is sent to it, so it has no prompt limit to keep.
    kind: 'presenter', provider: 'fal', label: 'OmniHuman v2', minSec: 4, maxSec: 300, usdPerSec: 0.105, quality: 'size not published', promptMax: 0, promptUnit: 'characters',
    note: 'A talking presenter for up to 300 seconds, at about twice the price. ByteDance does not publish the size of the finished video.',
  },
} as const satisfies Record<string, VideoModel>;

export type VideoModelId = keyof typeof VIDEO_MODELS;
/** The models one provider runs, so each adapter's table is checked for completeness. */
export type VideoModelOf<P extends VideoProviderId> = { [K in VideoModelId]: (typeof VIDEO_MODELS)[K]['provider'] extends P ? K : never }[VideoModelId];
export type PresenterModelId = { [K in VideoModelId]: (typeof VIDEO_MODELS)[K]['kind'] extends 'presenter' ? K : never }[VideoModelId];
/** The illustrated models. Presenter models need other inputs, so they are listed apart in PRESENTER_MODEL_IDS. */
export const VIDEO_MODEL_IDS = (Object.keys(VIDEO_MODELS) as VideoModelId[]).filter((id) => !isPresenterModelId(id));
export const PRESENTER_MODEL_IDS = (Object.keys(VIDEO_MODELS) as VideoModelId[]).filter(isPresenterModelId);

export function isVideoModelId(value: unknown): value is VideoModelId {
  return typeof value === 'string' && Object.hasOwn(VIDEO_MODELS, value);
}

export function isPresenterModelId(value: unknown): value is PresenterModelId {
  return isVideoModelId(value) && (VIDEO_MODELS[value] as VideoModel).kind === 'presenter';
}

/** How far the picture may be slowed to fill the storyboard; more than this starts to look like slow motion. */
export const MAX_VIDEO_STRETCH = 1.15;

/** How far a shot may land from where the current timing puts it before the film counts as out of sync. */
export const MAX_SHOT_DRIFT_SEC = 1.5;

export const NO_ONE_PASS_MODEL = 'No connected model films this length in one pass, and clips are never joined. Use Presenter, or the drawn graphics.';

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
export interface VideoContent { panelRevision?:string; style: string; characters: string; shots: VideoShot[]; totalSec: number }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Each scene runs until the next one starts, as it does in the finished video. With a voiceover take's timeline the
 * times and the length are the narration's; without one they are the storyboard's planned times.
 */
export function videoShots(
  scenes: readonly StoryboardScene[], timeline?: Pick<NarrationTimeline, 'scenes' | 'durationSec'>,
): Pick<VideoContent, 'shots' | 'totalSec'> {
  const spoken = new Map(timeline?.scenes.map((s) => [s.sceneNumber, s.startSec]));
  const ordered = scenes
    .map((scene) => ({ ...scene, startSec: spoken.get(scene.sceneNumber) ?? scene.startSec }))
    .sort((a, b) => a.startSec - b.startSec || a.sceneNumber - b.sceneNumber);
  const totalSec = timeline?.durationSec ?? ordered.reduce((max, s) => Math.max(max, s.endSec), 0);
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

/** The timing a film was made for: its shots without their text. */
export interface FilmTiming { shots: Pick<VideoShot, 'sceneNumber' | 'fromSec' | 'toSec'>[]; totalSec: number }
export type FilmSync = { inSync: true } | { inSync: false; reason: string };

const SYNC_EPSILON = 1e-6;

/** Whether a film made for one timing still fits another, so a small re-timing never costs a new video. */
export function filmSync(madeFor: FilmTiming, now: Pick<VideoContent, 'shots' | 'totalSec'>, filmSec: number): FilmSync {
  const sameScenes = madeFor.shots.length === now.shots.length && madeFor.shots.every((shot, i) => shot.sceneNumber === now.shots[i].sceneNumber);
  if (!sameScenes) return { inSync: false, reason: 'The video was made for other scenes, or for another scene order.' };
  // The render stretches the whole film evenly to the new length (fitFilm), so its cuts move in the same proportion.
  const scale = now.totalSec / madeFor.totalSec;
  const worst = madeFor.shots.reduce(
    (max, shot, i) => Math.max(max, Math.abs(shot.fromSec * scale - now.shots[i].fromSec), Math.abs(shot.toSec * scale - now.shots[i].toSec)), 0,
  );
  if (!(worst <= MAX_SHOT_DRIFT_SEC + SYNC_EPSILON)) {
    return { inSync: false, reason: `The shots in the video are up to ${clock(worst)} seconds away from the current timing.` };
  }
  const stretch = Math.max(now.totalSec / filmSec, filmSec / now.totalSec);
  if (!(filmSec > 0 && stretch <= MAX_VIDEO_STRETCH + SYNC_EPSILON)) {
    return { inSync: false, reason: `The video runs ${clock(filmSec)} seconds and must fill ${clock(now.totalSec)} seconds, which is too far to stretch.` };
  }
  return { inSync: true };
}

/** Several providers read @name as a reference to an attached picture, and none is attached. */
export const promptText = (text: string): string => plainColours(oneLine(text)).replace(/@/g, '');
export const clock = (sec: number): string => String(Math.round(sec * 10) / 10);

/** Said once, for every provider: what must hold in each shot. The captions and cards the studio adds cover the middle of the frame. */
export const FILM_CONSISTENCY = 'Every person, object and place looks identical every time it returns. Every shot, people included, keeps exactly this visual style from start to finish; styles never mix.';
export const FILM_RULES = 'The picture fills the frame. Faces stay in the upper third of the frame, never in the middle, where captions go. Shots change with clean cuts, never a dissolve. Nobody talks to camera. No text, captions, numbers, logos, watermarks, borders or split screens.';

/** `seconds` is the length of the video being made; shot times are moved onto its clock, so they land right once it is stretched. */
export function buildVideoPrompt(content: VideoContent, seconds: number): string {
  const { style, characters, shots, totalSec } = content;
  const at = (sec: number): string => clock((sec * seconds) / totalSec);
  return [
    `One ${seconds}-second vertical 9:16 film in ${shots.length} shots, all in this visual style: ${promptText(style)}`,
    FILM_CONSISTENCY,
    ...(characters.trim() ? [`Characters: ${promptText(characters)} Anyone else looks clearly different from them.`] : []),
    ...shots.map((s) => `[${at(s.fromSec)}-${at(s.toSec)}s] ${promptText(s.action)}`),
    FILM_RULES,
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

/** Google Omni films in steps rather than in one pass, so it is offered only after every other model. */
const PREFERRED_MODEL_IDS: readonly VideoModelId[] = [
  ...VIDEO_MODEL_IDS.filter((id) => id !== 'google_omni'), ...VIDEO_MODEL_IDS.filter((id) => id === 'google_omni'),
];

/** The provider an Admin video route names; null for "one-pass", which leaves the choice to the studio. */
export function videoRouteProvider(route: string | undefined): VideoProviderId | null {
  return VIDEO_PROVIDER_IDS.find((id) => route === `one-pass-${id}`) ?? null;
}

/**
 * The first model that can film this storyboard, among the connected providers when any is connected.
 * The Admin's provider comes first as long as it is connected.
 */
export function defaultVideoModel(content: VideoContent, ready: VideoProviderReadiness, preferred: VideoProviderId | null = null): VideoModelId {
  const usable = PREFERRED_MODEL_IDS.filter(isReady(ready));
  const own = usable.filter((id) => VIDEO_MODELS[id].provider === preferred);
  const connected = own.length > 0 ? own : usable;
  const choices = connected.length > 0 ? connected : PREFERRED_MODEL_IDS;
  return choices.find((id) => fits(id, content)) ?? choices.find((id) => videoSeconds(id, content.totalSec) !== null) ?? choices[0];
}

/** Why this model cannot make this storyboard, in words for the editor; null when it can. */
export function videoProblem(model: VideoModelId, content: VideoContent, ready: VideoProviderReadiness): string | null {
  const { label, maxSec, provider } = VIDEO_MODELS[model];
  if (content.shots.length === 0) return 'The storyboard has no scenes.';
  if (!VIDEO_PROVIDER_IDS.some((id) => ready[id])) return 'No video provider is connected yet. An admin can connect one in Admin, under AI & Media.';
  if (!ready[provider]) return `${VIDEO_PROVIDERS[provider].label} is not connected. An admin can connect it in Admin, under AI & Media.`;
  const others = PREFERRED_MODEL_IDS.filter((id) => id !== model && isReady(ready)(id));
  const other = others.find((id) => fits(id, content));
  const seconds = videoSeconds(model, content.totalSec);
  if (seconds === null) {
    // A model that covers the length is worth choosing even if the text must be shortened for it afterwards.
    const longer = other ?? others.find((id) => videoSeconds(id, content.totalSec) !== null);
    const next = longer ? `Choose ${videoModelName(longer)} instead.` : NO_ONE_PASS_MODEL;
    return `${label} makes at most ${maxSec} seconds in one pass, and this video is ${clock(content.totalSec)} seconds. ${next}`;
  }
  const empty = content.shots.filter((s) => !s.action).map((s) => s.sceneNumber);
  if (empty.length > 0) return `Describe the visual action for scene ${empty.join(', ')} first.`;
  const over = promptOverrun(model, buildVideoPrompt(content, seconds));
  if (over === 0) return null;
  return `The scene descriptions, style and characters are about ${over} characters too long for ${videoModelName(model)}. Shorten the visual actions${other ? `, or choose ${videoModelName(other)}` : ''}.`;
}

/** Shown before a presenter video is made (D-20). */
export const PRESENTER_UPLOAD_NOTICE = 'To make a presenter video, the narration audio and the presenter image are uploaded to fal.ai. They are deleted when fal.ai finishes the video; if the job is interrupted or deletion fails, they expire within 24 hours. Until then anyone with the link could open them.';

/** Connected presenter models, in order of preference. */
export function presenterModels(ready: VideoProviderReadiness): PresenterModelId[] {
  return PRESENTER_MODEL_IDS.filter(isReady(ready));
}

/** What a presenter video is made from. The narration values are null until there is a voiceover with word timings. */
export interface PresenterInputs { narrationSec: number | null; timingSource: TimingSource | null; hasImage: boolean }

/** Why this model cannot make the presenter video, in words for the editor; null when it can. The video is exactly as long as the narration. */
export function presenterProblem(model: PresenterModelId, { narrationSec, timingSource, hasImage }: PresenterInputs, ready: VideoProviderReadiness): string | null {
  const { label, minSec, maxSec, provider } = VIDEO_MODELS[model];
  if (!ready[provider]) return `${VIDEO_PROVIDERS[provider].label} is not connected. An admin can connect it in Admin, under AI & Media.`;
  if (narrationSec === null || timingSource === null) return 'Generate the voiceover first: the presenter is lip-synced to it.';
  if (!hasImage) return 'Upload a presenter image.';
  if (narrationSec >= minSec && narrationSec <= maxSec) return null;
  const longer = narrationSec > maxSec ? presenterModels(ready).find((id) => VIDEO_MODELS[id].maxSec >= narrationSec) : undefined;
  return `${label} makes ${minSec} to ${maxSec} seconds, and this narration is ${clock(narrationSec)} seconds.${longer ? ` Choose ${videoModelName(longer)} instead.` : ''}`;
}
