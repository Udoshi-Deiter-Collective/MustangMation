/** What a master is drawn from: the checked storyboard, the film's timing and the sound. Shared by the encoders. */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { ZodError } from 'zod';
import { MAX_VIDEO_STRETCH } from '../src/utils/wholeVideo';
import { masterInputFromStoryboard, type MasterInput } from '../src/video/props';
import { abortError, renderError, type PictureEncodeInput } from './masterEncoder';

const run = promisify(execFile);
const PROBE_TIMEOUT_MS = 30_000;
const MIX_TIMEOUT_MS = 30_000;

/** Length of the picture itself: a film's sound often runs longer, and its shots would then come early and the last frame be held. */
async function filmSeconds(file: string, signal?: AbortSignal): Promise<number> {
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration:format=duration', '-of', 'json', file,
    ], { timeout: PROBE_TIMEOUT_MS, signal });
    const { streams, format } = JSON.parse(stdout) as { streams?: { duration?: string }[]; format?: { duration?: string } };
    const seconds = Number(streams?.[0]?.duration ?? format?.duration);
    if (!streams?.length || !Number.isFinite(seconds) || seconds <= 0) throw new Error('no video stream');
    return seconds;
  } catch {
    if (signal?.aborted) throw abortError();
    throw renderError(422, 'The studio could not read the generated video. Generate it again.');
  }
}

/** The film is played faster or slower to last exactly as long as the narration; it is never looped or held. */
export async function pictureFor(videoPath: string, durationSec: number, signal?: AbortSignal): Promise<{ durationSec: number; playbackRate: number }> {
  const filmSec = await filmSeconds(videoPath, signal);
  const playbackRate = filmSec / durationSec;
  if (playbackRate > MAX_VIDEO_STRETCH || playbackRate < 1 / MAX_VIDEO_STRETCH) {
    throw renderError(409, `The generated video runs ${filmSec.toFixed(1)} s and the narration ${durationSec.toFixed(1)} s. A video can be sped up or slowed down by at most 15%. Generate the video again, or render with the drawn graphics.`);
  }
  return { durationSec: filmSec, playbackRate };
}

/**
 * The mix is mono and masters are stereo. The same signal in two channels measures 3 dB louder, so each
 * channel gets half the power and the master keeps the loudness the mix was normalised to.
 */
export async function stereoMix(audioPath: string, workDir: string, signal?: AbortSignal): Promise<string> {
  const output = path.join(workDir, 'mix-stereo.wav');
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', audioPath, '-af', 'pan=stereo|c0=0.70711*c0|c1=0.70711*c0', output], { timeout: MIX_TIMEOUT_MS, signal });
  return output;
}

/** Props built from the storyboard and the listener's own addresses only. */
export function inputFrom(
  input: PictureEncodeInput & { timeline: NonNullable<PictureEncodeInput['timeline']> },
  picture: MasterInput['picture'] | { durationSec: number; playbackRate: number },
  assets: Record<string, string>,
  panels?: string[],
): MasterInput {
  try {
    return masterInputFromStoryboard({
      scenes: input.scenes, panels,
      // The words to draw carry the editor's caption corrections; the timeline holds the script's.
      timeline: { ...input.timeline, words: input.captionWords ?? input.timeline.words },
      title: input.title, format: input.format, includeBrandMark: input.includeBrandMark, picture, hasAudio: true, assets,
    });
  } catch (err) {
    if (!(err instanceof ZodError)) throw err;
    // Only the schema's own sentences are written for editors.
    const own = err.issues.find((issue) => issue.code === 'custom' && issue.path[0] !== 'assets');
    throw renderError(422, own?.message ?? 'The storyboard has text or timings the video cannot use. Check the scenes and render again.');
  }
}
