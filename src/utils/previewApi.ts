/** The free preview: where its timing comes from, and the composition props built from it. */
import { z } from 'zod';
import type { CaptionWord } from '../types/media';
import type { StoryboardScene, VideoFormat } from '../types/pipeline';
import { findUndrawableText } from '../video/compositor';
import { masterInputFromStoryboard, type MasterInput } from '../video/props';
import { StudioApiError } from './apiError';
import { scriptTokens, type NarrationTimeline } from './narrationTimeline';
import { studioRequest } from './studioRequest';

const sceneWindows = z.array(z.object({ sceneNumber: z.number(), startSec: z.number(), endSec: z.number() }));
const timingSource = z.enum(['provider', 'transcript', 'flite', 'pauses', 'estimated']);

const timelineResponseSchema = z.object({
  timeline: z.object({
    durationSec: z.number().positive(),
    speed: z.number().positive(),
    source: timingSource,
    scenes: sceneWindows,
    words: z.array(z.object({ text: z.string(), start: z.number(), end: z.number() })),
  }).nullable(),
  problem: z.string().nullable(),
  planned: z.object({ durationSec: z.number(), scenes: sceneWindows }),
  timingSource: timingSource.nullable(),
  /** `leadTrimSec` is the silence at the start of the file, which the timeline's times leave out. */
  voiceover: z.object({ versionId: z.number(), filename: z.string(), leadTrimSec: z.number().nonnegative() }).nullable(),
  picture: z.object({
    versionId: z.number(),
    filename: z.string(),
    filmSec: z.number().positive().nullable(),
    sync: z.object({ inSync: z.boolean(), reason: z.string().nullable() }).nullable(),
  }).nullable(),
});
export type TimelineResponse = z.output<typeof timelineResponseSchema>;

export async function fetchTimeline(topicCode: string, signal?: AbortSignal, fetchImpl?: typeof fetch): Promise<TimelineResponse> {
  const data = await studioRequest<unknown>(`/api/media/timeline/${encodeURIComponent(topicCode)}`, 'GET', undefined, { signal, fetchImpl });
  const parsed = timelineResponseSchema.safeParse(data);
  if (!parsed.success) throw new StudioApiError('The studio returned an unexpected preview response.', { status: 502 });
  return parsed.data;
}

export type Preview =
  | {
    mode: 'narration' | 'planned';
    input: MasterInput;
    /** The captions follow an estimate of the speech, not its measured words. */
    estimated: boolean;
    /** Tempo at which the take has to play to stay with the captions. */
    narrationSpeed: number;
    /** Where in the file the narration starts, in seconds. */
    narrationLeadSec: number;
  }
  | { mode: 'problem'; input: null; problem: string };

/** Each scene's script spread over its planned window by letter count, for a storyboard nobody has read out yet. */
export function plannedWords(scenes: readonly StoryboardScene[], windows: TimelineResponse['planned']['scenes']): CaptionWord[] {
  return windows.flatMap((window) => {
    const tokens = scriptTokens(scenes.find((scene) => scene.sceneNumber === window.sceneNumber)?.voiceover ?? '');
    const weights = tokens.map((token) => Math.max(1, token.replace(/[^\p{L}\p{N}]/gu, '').length));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const at = (count: number) => window.startSec
      + ((window.endSec - window.startSec) * weights.slice(0, count).reduce((sum, weight) => sum + weight, 0)) / total;
    return tokens.map((text, i) => ({ text, start: at(i), end: at(i + 1) }));
  });
}

function mediaUrl(topicCode: string, filename: string): string {
  if (/[/\\]|\.\./.test(filename)) throw new Error('This file name cannot be used in the preview.');
  return `/api/media/download/${encodeURIComponent(topicCode)}/${encodeURIComponent(filename)}`;
}

const problem = (text: string): Preview => ({ mode: 'problem', input: null, problem: text });

/** Media addresses are built here from stored version names only, never from the storyboard. */
export function previewInput({ response, topicCode, useFilm, ...show }: {
  scenes: readonly StoryboardScene[];
  title: string;
  format: VideoFormat;
  includeBrandMark: boolean;
  guides: boolean;
  response: TimelineResponse;
  topicCode: string;
  /** False when the editor chose the drawn graphics over the generated video. */
  useFilm: boolean;
}): Preview {
  const unsupported = findUndrawableText(show);
  if (unsupported) return problem(unsupported.message);
  if (response.problem) return problem(response.problem);
  const { planned, picture } = response;
  const narrated = response.voiceover ? response.timeline : null;
  if (!narrated && planned.scenes.length === 0) return problem('The preview appears once the storyboard is saved.');
  const timeline: NarrationTimeline = narrated ?? {
    durationSec: planned.durationSec, speed: 1, source: 'estimated', scenes: planned.scenes, words: plannedWords(show.scenes, planned.scenes),
  };
  const film = useFilm && picture?.sync?.inSync && picture.filmSec ? { ...picture, filmSec: picture.filmSec } : null;
  const assets = {
    ...(narrated && response.voiceover ? { audio: mediaUrl(topicCode, response.voiceover.filename) } : {}),
    ...(film ? { picture: mediaUrl(topicCode, film.filename) } : {}),
  };
  try {
    const input = masterInputFromStoryboard({
      panels: !film && show.scenes.every(s => s.panel && /^[a-f0-9]{64}$/.test(s.panel.id))
        ? show.scenes.map(s => mediaUrl(topicCode, 'panel-' + s.panel!.id + '.jpg')) : undefined,
      ...show, timeline, assets, hasAudio: narrated !== null,
      picture: film && { durationSec: film.filmSec, playbackRate: film.filmSec / timeline.durationSec },
    });
    return {
      mode: narrated ? 'narration' : 'planned', input, narrationSpeed: timeline.speed, narrationLeadSec: narrated ? response.voiceover?.leadTrimSec ?? 0 : 0,
      estimated: narrated !== null && response.timingSource === 'estimated',
    };
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    const [issue] = err.issues;
    if (issue?.code === 'custom') return problem(issue.message);
    if (issue?.path.join('.') === 'timeline.durationSec') {
      return problem(`This storyboard is planned at ${timeline.durationSec.toFixed(1)} seconds. The preview plays videos of 27 to 68 seconds.`);
    }
    return problem('The preview cannot show this storyboard. Shorten any very long on-screen text and try again.');
  }
}
