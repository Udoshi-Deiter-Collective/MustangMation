/**
 * How Google Omni films a storyboard longer than one request: an opening, then extensions of its own film. Google
 * allows 3 to 15 seconds for the opening and 3 to 10 for each extension, up to 30 in all, and shows the model only the
 * last 10 seconds, so every step repeats the style and characters.
 */
import { clock, promptText, type VideoContent } from '../../src/utils/wholeVideo';

const MIN_STEP = 3;
const MAX_OPENING = 15;
const MAX_EXTENSION = 10;

export interface OmniStep { seconds: number; prompt: string }

export function omniStepCount(seconds: number): number {
  return seconds <= MAX_OPENING ? 1 : 1 + Math.ceil((seconds - MAX_OPENING) / MAX_EXTENSION);
}

/** Every way to split the film into the fewest whole-second steps. */
function splits(seconds: number, count: number, max: number): number[][] {
  if (count === 1) return seconds >= MIN_STEP && seconds <= max ? [[seconds]] : [];
  const found: number[][] = [];
  for (let first = max; first >= MIN_STEP; first -= 1) {
    for (const rest of splits(seconds - first, count - 1, MAX_EXTENSION)) found.push([first, ...rest]);
  }
  return found;
}

/** Steps end as close as possible to where a scene ends, so a continuation rarely starts in the middle of an action. */
export function omniStepLengths(content: VideoContent, seconds: number): number[] {
  const starts = content.shots.map((s) => (s.fromSec * seconds) / content.totalSec);
  const misfit = (lengths: number[]): number => {
    let at = 0;
    return lengths.slice(0, -1).reduce((sum, length) => {
      at += length;
      return sum + Math.min(...starts.map((start) => Math.abs(start - at)));
    }, 0);
  };
  const [first, ...others] = splits(seconds, omniStepCount(seconds), MAX_OPENING);
  if (!first) throw new Error(`Google Omni cannot film ${seconds} seconds.`);
  return others.reduce((best, next) => (misfit(next) < misfit(best) - 0.001 ? next : best), first);
}

export function omniSteps(content: VideoContent, seconds: number): OmniStep[] {
  const scale = seconds / content.totalSec;
  const lengths = omniStepLengths(content, seconds);
  const always = [
    'Every person, object and place looks identical every time it returns.',
    ...(content.characters.trim() ? [`Characters: ${promptText(content.characters)} Anyone else looks clearly different from them.`] : []),
  ];
  const rules = 'The picture fills the frame. Nobody talks to camera. No text, captions, numbers, logos, watermarks, borders or split screens.';
  let from = 0;
  return lengths.map((length, i) => {
    const start = from;
    const end = start + length;
    from = end;
    const shots = content.shots
      .map((s) => ({ action: s.action, from: s.fromSec * scale, to: s.toSec * scale }))
      .filter((s) => s.to > start + 0.25 && s.from < end - 0.25)
      .map((s) => `[${clock(Math.max(s.from, start) - start)}-${clock(Math.min(s.to, end) - start)}s] ${s.from < start - 0.25 ? 'Still the same shot: ' : ''}${promptText(s.action)}`);
    const style = `all in this visual style: ${promptText(content.style)}`;
    const opening = lengths.length === 1
      ? `One ${length}-second vertical 9:16 film, ${style}`
      : i === 0
        ? `The first ${length} seconds of a ${seconds}-second vertical 9:16 film, ${style}`
        : `Extend this video by ${length} seconds. It is the same vertical 9:16 film, continuing without a break, ${style}`;
    return { seconds: length, prompt: [opening, ...always, ...shots, rules].join('\n') };
  });
}
