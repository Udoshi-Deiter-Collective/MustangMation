/**
 * Where a master's picture comes from: one generated film, joined scene clips, or the drawn graphics.
 *
 * A generated film is used rather than scene clips unless the editor chose the clips. Choosing drawn graphics in Stage 4
 * overrides both.
 */
import type { ProductionRun } from '../../src/types/pipeline';
import type { VisualsStatus } from '../../src/types/provenance';
import type { Sql } from '../db/pool';
import { clipsBlockedReason, sceneClipSet, type ClipSet } from './clips';
import { wholeVideo, type WholeVideo } from './wholeVideo';

export interface Visuals {
  mode: VisualsStatus['mode'];
  clips: ClipSet;
  video: WholeVideo;
}

const VIDEO_STALE = 'The scenes, style or characters changed after the video was made. Generate the video again in Stage 3, or choose another picture in Stage 4.';

export async function visualsFor(sql: Sql, topicCode: string, run: ProductionRun): Promise<Visuals> {
  const [clips, video] = await Promise.all([sceneClipSet(sql, topicCode, run), wholeVideo(sql, topicCode, run)]);
  const { visualSource, useSceneClips } = run.stage4 ?? {};
  const prefersClips = useSceneClips === true && clips.mode === 'clips';
  const mode = video.selected && visualSource !== 'studio' && !prefersClips ? 'video' : clips.mode;
  return { mode, clips, video };
}

/** Why the master cannot be made yet; null when it can. */
export function visualsBlockedReason({ mode, clips, video }: Visuals): string | null {
  if (mode === 'video') return video.current ? null : VIDEO_STALE;
  return mode === 'clips' ? clipsBlockedReason(clips) : null;
}

export function visualsStatus(visuals: Visuals): VisualsStatus {
  return { mode: visuals.mode, clips: visuals.clips.views, videoTakes: visuals.video.takes, blockedReason: visualsBlockedReason(visuals) };
}
