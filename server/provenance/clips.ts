/**
 * Which generated clip belongs to which scene, and whether it still shows what the storyboard says.
 *
 * A clip is judged on the storyboard content it was made from, not on the exact prompt text or model id: rewording our
 * prompt template or moving to a newer model must not tell editors to pay for every clip again.
 */
import type { ProductionRun, StoryboardScene } from '../../src/types/pipeline';
import type { SceneClipView, VisualsStatus } from '../../src/types/provenance';
import { clipSeconds } from '../../src/utils/videoClips';
import type { Sql } from '../db/pool';
import { resolveVisualStyle } from '../visualStyles';
import { listActiveClips, toVersionView, type ArtifactVersionRecord } from './artifacts';
import { normaliseNarration, sha256Canonical } from './revisions';

export const DEFAULT_NARRATOR = 'Conversational, sharp, 24-year-old gender-neutral narrator (a curious peer, not a lecturing professor).';

/** The style chosen for this video, else the account's default. The storyboard's own 2.5D look never applies. */
export async function videoStylePrompt(sql: Sql, run: ProductionRun): Promise<string> {
  return run.videoStyle?.prompt ?? run.stage4?.videoStyle?.prompt ?? (await resolveVisualStyle(sql)).prompt;
}

export function clipContent(run: ProductionRun, scene: StoryboardScene, style: string) {
  return {
    seconds: clipSeconds(scene),
    style: style.trim(),
    characters: (run.stage3?.characters ?? '').trim(),
    narrator: (run.stage4?.audioDirection?.voicePersona ?? DEFAULT_NARRATOR).trim(),
    narration: normaliseNarration(scene.voiceover ?? ''),
    action: normaliseNarration(scene.visualAction ?? ''),
    sound: normaliseNarration(scene.audioSfx ?? ''),
  };
}

export function clipContentRevision(run: ProductionRun, scene: StoryboardScene, style: string): string {
  return sha256Canonical({ v: 'clip-content-1', ...clipContent(run, scene, style) });
}

export interface ClipSet {
  /** `clips` = the master is assembled from generated video; `studio` = drawn graphics, as before. */
  mode: 'clips' | 'studio';
  /** Current generated clip per scene, in scene order. Only complete when `missing` and `stale` are empty. */
  usable: { sceneNumber: number; version: ArtifactVersionRecord }[];
  missing: number[];
  stale: number[];
  views: SceneClipView[];
}

/** Silent Runway and Veo clips are previews only; a video is assembled from Omni clips, which carry the narration. */
const isGeneratedVideo = (version: ArtifactVersionRecord): boolean => version.provider === 'omni';

export async function sceneClipSet(sql: Sql, topicCode: string, run: ProductionRun): Promise<ClipSet> {
  const scenes = [...(run.stage3?.scenes ?? [])].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const active = new Map((await listActiveClips(sql, topicCode)).map((v) => [v.sceneNumber, v]));
  const style = active.size > 0 ? await videoStylePrompt(sql, run) : '';
  const usable: ClipSet['usable'] = [];
  const missing: number[] = [];
  const stale: number[] = [];
  const views: SceneClipView[] = [];
  for (const scene of scenes) {
    const version = active.get(scene.sceneNumber);
    if (!version) {
      missing.push(scene.sceneNumber);
      continue;
    }
    let state: SceneClipView['state'] = 'preview';
    if (!isGeneratedVideo(version)) missing.push(scene.sceneNumber);
    else if (version.inputRevision === clipContentRevision(run, scene, style)) {
      state = 'current';
      usable.push({ sceneNumber: scene.sceneNumber, version });
    } else {
      state = 'stale';
      stale.push(scene.sceneNumber);
    }
    views.push({ sceneNumber: scene.sceneNumber, versionId: version.id, downloadUrl: toVersionView(version).downloadUrl, provider: version.provider, state });
  }
  const any = usable.length + stale.length > 0;
  return { mode: any && run.stage4?.visualSource !== 'studio' ? 'clips' : 'studio', usable, missing, stale, views };
}

const sceneList = (numbers: readonly number[]): string =>
  numbers.length === 1 ? `scene ${numbers[0]}` : `scenes ${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;

/** Why a video cannot be assembled yet; null when it can, or when the drawn graphics are used. */
export function clipsBlockedReason(set: ClipSet): string | null {
  if (set.mode !== 'clips' || (set.missing.length === 0 && set.stale.length === 0)) return null;
  const parts = [
    ...(set.missing.length ? [`${sceneList(set.missing)} ${set.missing.length === 1 ? 'has' : 'have'} no video clip`] : []),
    ...(set.stale.length ? [`${sceneList(set.stale)} ${set.stale.length === 1 ? 'is' : 'are'} out of date because the scene, style or characters changed`] : []),
  ];
  const text = parts.join(', and ');
  return `${text[0].toUpperCase()}${text.slice(1)}. Generate the video for ${set.missing.length + set.stale.length === 1 ? 'it' : 'them'} in Stage 3, or switch to drawn graphics.`;
}

export function visualsStatus(set: ClipSet): VisualsStatus {
  return { mode: set.mode, clips: set.views, blockedReason: clipsBlockedReason(set) };
}
