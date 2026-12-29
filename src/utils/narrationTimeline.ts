/**
 * The narration is the clock (D-01, D-17, D-19): scene windows, master length and word times derived from one
 * voiceover take's word timings. Pure, so the server, the Player and the Remotion bundle share it. It never writes
 * scene times back to the storyboard: those are what the approval covers.
 */
import type { CaptionWord } from '../types/media';
import type { StoryboardScene, VideoFormat } from '../types/pipeline';

export type TimingSource = 'provider' | 'transcript' | 'flite' | 'pauses' | 'estimated';

export interface NarrationTimeline {
  /** Master length, a whole number of frames. */
  durationSec: number;
  /** Tempo applied to the take: above 1 speeds it up, below 1 slows it down, 1 when none. */
  speed: number;
  source: TimingSource;
  scenes: { sceneNumber: number; startSec: number; endSec: number }[];
  /** On the master timeline, with the script's text verbatim. */
  words: CaptionWord[];
}

export const FPS = 30;
export const NARRATION_TAIL_SEC = 0.3;
/** The most a take is sped up, or slowed down, to fit its format. Slowing keeps a brisk voice from being refused. */
export const MAX_NARRATION_SPEED = 1.15;
export const FORMAT_WINDOWS: Record<VideoFormat, { minSec: number; maxSec: number }> = {
  'rapid-30s': { minSec: 27, maxSec: 32 },
  'crosspost-65s': { minSec: 62, maxSec: 68 },
};

const MISMATCH = 'The voiceover does not match the script. Generate the voiceover again.';
const FRAME_SEC = 1 / FPS;
const EPSILON = 1e-6;
const ms = (value: number): number => Math.round(value * 1000) / 1000;

/** Same tokenisation as the server's captionTokens. */
export function scriptTokens(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/**
 * Start of each scene. A spoken scene starts at its first word; a silent scene takes a share of the spoken scene
 * before it (or, at the head, of the first spoken one) in proportion to the planned durations.
 */
function sceneStarts(scenes: readonly StoryboardScene[], tokenCounts: readonly number[], words: readonly CaptionWord[], durationSec: number): number[] {
  const groups: { startSec: number; members: number[] }[] = [];
  let leading: number[] = [];
  let cursor = 0;
  tokenCounts.forEach((count, i) => {
    if (count > 0) {
      groups.push({ startSec: groups.length === 0 ? 0 : words[cursor].start, members: [...leading, i] });
      leading = [];
    } else if (groups.length === 0) {
      leading.push(i);
    } else {
      groups[groups.length - 1].members.push(i);
    }
    cursor += count;
  });

  const starts = groups.flatMap((group, g) => {
    const span = (groups[g + 1]?.startSec ?? durationSec) - group.startSec;
    const planned = group.members.map((i) => Math.max(FRAME_SEC, scenes[i].endSec - scenes[i].startSec));
    const total = planned.reduce((sum, value) => sum + value, 0);
    let used = 0;
    return planned.map((value) => {
      const startSec = group.startSec + (span * used) / total;
      used += value;
      return startSec;
    });
  });

  // Words with no measurable time must not produce an empty scene: every scene gets at least one frame.
  let previous = -FRAME_SEC;
  return starts.map((startSec, i) => {
    previous = i === 0 ? 0 : Math.min(Math.max(startSec, previous + FRAME_SEC), durationSec - (starts.length - i) * FRAME_SEC);
    return previous;
  });
}

/**
 * Share the renderer's speed, duration and word-count advice with the script preview.
 * The early preview uses the local read length. Only a timed take can establish the final clock.
 */
export function narrationFit(
  lastEnd: number, wordCount: number, format: VideoFormat,
): Pick<NarrationTimeline, 'speed' | 'durationSec'> | { problem: string } {
  const { minSec, maxSec } = FORMAT_WINDOWS[format];
  const rawSec = lastEnd + NARRATION_TAIL_SEC;
  const wordsPerSec = lastEnd > 0 ? wordCount / lastEnd : 0;
  const wordsFor = (seconds: number): number => Math.max(1, Math.ceil(seconds * wordsPerSec - EPSILON));
  const runs = `The voiceover runs ${rawSec.toFixed(1)} seconds; this format`;

  if (rawSec * MAX_NARRATION_SPEED < minSec - EPSILON) {
    return { problem: `${runs} needs at least ${minSec}. Add about ${wordsFor(minSec - rawSec)} words to the script.` };
  }
  const speed = rawSec > maxSec ? rawSec / maxSec : Math.min(1, rawSec / minSec);
  if (speed > MAX_NARRATION_SPEED + EPSILON) {
    return { problem: `${runs} allows up to ${maxSec}. Cut about ${wordsFor(rawSec - maxSec)} words from the script.` };
  }
  const durationSec = speed > 1 ? maxSec : speed < 1 ? minSec : Math.max(minSec, Math.ceil(rawSec * FPS - EPSILON) / FPS);
  return { speed, durationSec };
}

/**
 * `words` are lead-trimmed (first word near 0) and at speed 1; only the tempo is applied here. A `problem` is a
 * message for the editor: the take is still theirs, but this format cannot use it as it stands.
 */
export function narrationTimeline(
  scenes: readonly StoryboardScene[], words: readonly CaptionWord[], format: VideoFormat, source: TimingSource,
): NarrationTimeline | { problem: string } {
  const tokens = scenes.map((scene) => scriptTokens(scene.voiceover));
  const script = tokens.flat();
  if (script.length === 0 || script.length !== words.length || words.some((w) => !Number.isFinite(w.start) || !Number.isFinite(w.end))) {
    return { problem: MISMATCH };
  }

  const lastEnd = words.reduce((max, word) => Math.max(max, word.end), 0);
  const fit = narrationFit(lastEnd, words.length, format);
  if ('problem' in fit) return fit;
  const { speed, durationSec } = fit;

  const placed = words.map((word, i) => ({ text: script[i], start: ms(word.start / speed), end: ms(word.end / speed) }));
  const starts = sceneStarts(scenes, tokens.map((t) => t.length), placed, durationSec);
  return {
    durationSec, speed, source, words: placed,
    scenes: scenes.map((scene, i) => ({
      sceneNumber: scene.sceneNumber,
      startSec: ms(starts[i]),
      endSec: i === scenes.length - 1 ? durationSec : ms(starts[i + 1]),
    })),
  };
}

/** Copies of the scenes carrying the timeline's times, for a renderer. The storyboard itself is never written (D-17). */
export function timedScenes(scenes: readonly StoryboardScene[], timeline: NarrationTimeline): StoryboardScene[] {
  const windows = new Map(timeline.scenes.map((s) => [s.sceneNumber, s]));
  return scenes.map((scene) => {
    const window = windows.get(scene.sceneNumber);
    return window ? { ...scene, startSec: window.startSec, endSec: window.endSec } : { ...scene };
  });
}
