/**
 * The one generated film a master can use as its picture, and whether it still shows what the storyboard says.
 *
 * Two separate questions. The content (style, characters, the scenes and their actions) is compared by hash. The timing
 * is compared by drift: a new voiceover take moves every shot a little, and that must not cost a new film. Neither
 * looks at the narration text, the prompt wording or the model.
 */
import {artDirection} from '../../src/utils/artDirection';
import fs from 'node:fs';
import { z } from 'zod';
import type { ProductionRun } from '../../src/types/pipeline';
import type { VideoTakeView } from '../../src/types/provenance';
import type { NarrationTimeline } from '../../src/utils/narrationTimeline';
import { narrationStaleMessage } from '../../src/utils/provenanceCopy';
import { filmSync, videoShots, type FilmTiming, type VideoContent } from '../../src/utils/wholeVideo';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import { timelineForTake } from '../narrationClock';
import { resolveArtifactFilePath } from '../storage';
import { activateVersion, activeVersion, getVersion, listVersions, toVersionView, type ArtifactVersionRecord } from './artifacts';
import { narrationCheck, usableVoiceover } from './chain';
import { videoStylePrompt } from './clips';
import { sha256Canonical } from './revisions';

/** The voiceover take that sets the picture's timing, if there is one. */
export interface TakeClock {
  /** The take a master would use; null when there is none, or when the editor skipped an outdated one. */
  voiceover: ArtifactVersionRecord | null;
  /** Null without a take, for a take made before word timings were stored, and whenever `problem` is set. */
  timeline: NarrationTimeline | null;
  /** Why the take cannot time this video, in words for the editor. */
  problem: string | null;
  /** Scenes reworded since the take was made: its word times describe text that is no longer in the script. */
  changedScenes: number[];
}

export async function takeClock(sql: Sql, topicCode: string, run: ProductionRun): Promise<TakeClock> {
  const voiceover = usableVoiceover(run, await activeVersion(sql, topicCode, 'voiceover'));
  const timed = voiceover ? timelineForTake(run.stage3?.scenes ?? [], run.format, voiceover.details) : null;
  if (!voiceover || !timed) return { voiceover, timeline: null, problem: null, changedScenes: [] };
  const { current, changedScenes } = narrationCheck(run, voiceover);
  if (!current) {
    return { voiceover, timeline: null, problem: `${narrationStaleMessage(changedScenes)} Generate the voiceover again.`, changedScenes };
  }
  return 'problem' in timed
    ? { voiceover, timeline: null, problem: timed.problem, changedScenes: [] }
    : { voiceover, timeline: timed, problem: null, changedScenes: [] };
}

/** With a timeline the shot times are the narration's; without one, the storyboard's. */
export async function videoContent(sql: Sql, run: ProductionRun, timeline?: NarrationTimeline | null): Promise<VideoContent> {
  return {
    style: run.stage3?.scenes.some(s=>s.panel) && (run.videoStyle || run.stage4?.videoStyle)
      ? artDirection(run.videoStyle ?? run.stage4?.videoStyle)
      : (await videoStylePrompt(sql, run)).trim(),
    ...(run.stage3?.scenes.some(s=>s.panel) ? {panelRevision:sha256Canonical(run.stage3.scenes.map(s=>[s.panel?.id,s.motionDirection,s.camera,...(s.motionVersion?[s.motionVersion]:[])]))} : {}),
    characters: (run.stage3?.characters ?? '').trim(),
    ...videoShots(run.stage3?.scenes ?? [], timeline ?? undefined),
  };
}

/** What the film shows, without when: a new voiceover take never changes it. */
export function videoContentRevision({ style, characters, shots, panelRevision }: VideoContent): string {
  return sha256Canonical({ v: 'whole-video-2', ...(panelRevision?{panelRevision}:{}), style, characters, shots: shots.map((s) => [s.sceneNumber, s.action]) });
}

/**
 * The first form of the revision, with the shot times in it. Films bought before `whole-video-2` are recognised by it,
 * and a video job's fingerprint still uses it, so a job for other times is never mistaken for one already bought.
 */
export function legacyVideoContentRevision(content: VideoContent): string {
  return sha256Canonical({ v: 'whole-video-1', ...content });
}

const filmTimingSchema = z.object({
  shots: z.array(z.object({ sceneNumber: z.number(), fromSec: z.number(), toSec: z.number() })).min(1),
  totalSec: z.number().positive(),
  filmSec: z.number().positive(),
});

export interface FilmSyncView { inSync: boolean; reason: string | null }

export interface WholeVideo {
  /** The selected take; null when no video has been generated. */
  selected: ArtifactVersionRecord | null;
  /** Whether the selected take can be used as the picture. */
  current: boolean;
  /**
   * The selected take against the current timing. Null when that cannot be judged: no film, a film made before its shot
   * times were recorded, other scenes than the storyboard's, a voiceover that cannot time this video, or a presenter
   * film, which follows its take exactly.
   */
  sync: FilmSyncView | null;
  takes: VideoTakeView[];
}

export const NO_VIDEO: WholeVideo = { selected: null, current: false, sync: null, takes: [] };

const PRESENTER_CHANGED = 'The voiceover or the presenter image changed after the presenter video was made. Generate it again, or choose another picture in Stage 4.';
const VIDEO_CHANGED = 'The scenes, style or characters changed after the video was made. Generate the video again in Stage 3, or choose another picture in Stage 4.';

/** Why the selected film cannot be used, telling an edited storyboard apart from a film that no longer fits the timing. */
export function videoBlockedReason(video: WholeVideo): string | null {
  if (!video.selected || video.current) return null;
  if (isPresenterFilm(video.selected)) return PRESENTER_CHANGED;
  return video.sync?.reason
    ? `${video.sync.reason} Generate the video again in Stage 3, or choose another picture in Stage 4.`
    : VIDEO_CHANGED;
}

const sameTiming = (a: FilmTiming, b: FilmTiming): boolean => a.totalSec === b.totalSec && a.shots.length === b.shots.length
  && a.shots.every((s, i) => s.sceneNumber === b.shots[i].sceneNumber && s.fromSec === b.shots[i].fromSec && s.toSec === b.shots[i].toSec);

const isPresenterFilm = (film: ArtifactVersionRecord): boolean => film.details.pictureKind === 'presenter';

/**
 * A presenter's lips fit one take and one face, so it is current for exactly those. The storyboard is not in it, drift
 * does not apply, and accepting an out-of-sync film (`videoSyncAccepted`) cannot make another voice fit.
 */
function presenterCurrent({ details }: ArtifactVersionRecord, { run, clock }: Now): boolean {
  const image = run.stage4?.presenterImage;
  return clock.voiceover !== null && details.voiceoverVersionId === clock.voiceover.id && image !== undefined && details.imageHash === image.sha256;
}

interface Now { run: ProductionRun; clock: TakeClock; content: VideoContent; revision: string; legacyRevision: string }

function judgeFilm(film: ArtifactVersionRecord, now: Now): Pick<WholeVideo, 'current' | 'sync'> {
  if (isPresenterFilm(film)) return { current: presenterCurrent(film, now), sync: null };
  const { run, clock, content, revision, legacyRevision } = now;
  const made = filmTimingSchema.safeParse(film.details);
  if (!made.success) return { current: film.inputRevision === revision || film.inputRevision === legacyRevision, sync: null };
  if (film.inputRevision !== revision) return { current: false, sync: null };
  // The voiceover has to be replaced first; until then there is no timing to hold a paid film against.
  if (clock.problem) return { current: true, sync: null };
  // A film whose length came back wrong can only be accepted against a take, so without one it keeps working.
  if (!clock.timeline && sameTiming(made.data, content)) return { current: true, sync: { inSync: true, reason: null } };
  const sync = filmSync(made.data, content, made.data.filmSec);
  const accepted = run.stage4?.videoSyncAccepted;
  const isAccepted = accepted !== undefined && accepted.videoVersionId === film.id && accepted.voiceoverVersionId === clock.voiceover?.id;
  return { current: sync.inSync || isAccepted, sync: { inSync: sync.inSync, reason: sync.inSync ? null : sync.reason } };
}

export async function wholeVideo(sql: Sql, topicCode: string, run: ProductionRun, known?: TakeClock): Promise<WholeVideo> {
  const versions = (await listVersions(sql, topicCode, { kind: 'video' })).filter((v) => v.status === 'active' || v.status === 'superseded');
  if (versions.length === 0) return NO_VIDEO;
  const clock = known ?? await takeClock(sql, topicCode, run);
  const planned = await videoContent(sql, run);
  const content: VideoContent = clock.timeline ? { ...planned, ...videoShots(run.stage3?.scenes ?? [], clock.timeline) } : planned;
  const now: Now = { run, clock, content, revision: videoContentRevision(content), legacyRevision: legacyVideoContentRevision(planned) };
  const selected = versions.find((v) => v.status === 'active') ?? null;
  return {
    selected,
    ...(selected ? judgeFilm(selected, now) : { current: false, sync: null }),
    takes: versions.map((v) => {
      const { downloadUrl, createdAt } = toVersionView(v);
      return {
        ...(Array.isArray(v.details.panelKeys) && v.details.panelKeys.every(k=>typeof k==='string' && /^[a-f0-9]{64}$/.test(k))
          ? {panelKeys:v.details.panelKeys as string[]} : {}),
        versionId: v.id, version: v.version, downloadUrl, model: v.model, createdAt,
        selected: v.id === selected?.id, state: judgeFilm(v, now).current ? 'current' : 'stale',
      };
    }),
  };
}

/** Makes an earlier take the one the finished video uses. Nothing is generated, so it is free. */
export async function selectVideoTake(sql: Sql, topicId: number, versionId: number, dataDir?: string): Promise<void> {
  const missing = Object.assign(new Error('That video does not exist.'), { statusCode: 404 });
  const topic = await readItem(sql, 'topic', topicId);
  const version = await getVersion(sql, versionId);
  if (!topic?.value || topic.deleted || !version || version.kind !== 'video') throw missing;
  if (version.topicCode !== (topic.value as { topicCode?: string }).topicCode) throw missing;
  if (version.status !== 'active' && version.status !== 'superseded') throw missing;
  if (!fs.existsSync(resolveArtifactFilePath(version.topicCode, version.filename, dataDir))) throw missing;
  await activateVersion(sql, version.id);
}
