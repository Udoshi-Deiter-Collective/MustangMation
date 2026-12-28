/**
 * Where a master's picture comes from: one generated film or the drawn graphics. The editor's `pictureKind` decides; runs
 * from before that field follow `visualSource`. Scene clips bought earlier are still listed, but no new master is joined
 * from them.
 */
import type { PictureKind, ProductionRun } from '../../src/types/pipeline';
import type { VisualsStatus } from '../../src/types/provenance';
import type { Sql } from '../db/pool';
import type { ArtifactVersionRecord } from './artifacts';
import { clipsBlockedReason, sceneClipSet, type ClipSet } from './clips';
import { videoBlockedReason, wholeVideo, type WholeVideo } from './wholeVideo';

export interface Visuals {
  mode: VisualsStatus['mode'];
  clips: ClipSet;
  video: WholeVideo;
  /** Set when the selected film is of the kind the editor did not choose. */
  wrongFilm: string | null;
}

type FilmKind = Exclude<PictureKind, 'drawn'>;

const WRONG_FILM: Record<FilmKind, string> = {
  illustrated: 'The picture is set to Illustrated, but the current film is a presenter video. Generate the video again, or choose Presenter.',
  presenter: 'The picture is set to Presenter, but the current film is an illustrated video. Generate the video again, or choose Illustrated.',
};

/** Films made before presenter videos existed carry no kind; all of them are illustrated. */
const filmKind = (film: ArtifactVersionRecord): FilmKind => (film.details.pictureKind === 'presenter' ? 'presenter' : 'illustrated');

export async function visualsFor(sql: Sql, topicCode: string, run: ProductionRun): Promise<Visuals> {
  const [clips, video] = await Promise.all([sceneClipSet(sql, topicCode, run), wholeVideo(sql, topicCode, run)]);
  const chosen = run.stage4?.pictureKind;
  const drawn = chosen === undefined ? run.stage4?.visualSource === 'studio' : chosen === 'drawn';
  // Never 'clips' (D-03, D-04): separately generated clips are not stitched, so `useSceneClips` and 'clips' are ignored.
  if(!video.selected && chosen && !drawn) return {mode:'studio',clips,video,wrongFilm:'Generate the selected video before rendering. Choose Slideshow explicitly to use still images.'};
  if (drawn || !video.selected) return { mode: 'studio', clips, video, wrongFilm: null };
  // A film of the other kind stays the mode and blocks the master: switching to the drawings would hide the mistake.
  const wrongFilm = chosen !== undefined && chosen !== 'drawn' && chosen !== filmKind(video.selected) ? WRONG_FILM[chosen] : null;
  return { mode: 'video', clips, video, wrongFilm };
}

/** Why the master cannot be made yet; null when it can. */
export function visualsBlockedReason({ mode, clips, video, wrongFilm }: Visuals): string | null {
  if(wrongFilm)return wrongFilm;
  if (mode === 'video') return wrongFilm ?? videoBlockedReason(video);
  return mode === 'clips' ? clipsBlockedReason(clips) : null;
}

export function visualsStatus(visuals: Visuals): VisualsStatus {
  return { mode: visuals.mode, clips: visuals.clips.views, videoTakes: visuals.video.takes, blockedReason: visualsBlockedReason(visuals) };
}
