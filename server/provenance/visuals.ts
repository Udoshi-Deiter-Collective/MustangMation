/**
 * Where a master's picture comes from: one generated film or the drawn graphics. Choosing drawn graphics in Stage 4
 * overrides the film. Scene clips bought earlier are still listed, but no new master is joined from them.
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
  // Never 'clips' (D-03, D-04): separately generated clips are not stitched, so `useSceneClips` and 'clips' are ignored.
  const mode = video.selected && run.stage4?.visualSource !== 'studio' ? 'video' : 'studio';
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
