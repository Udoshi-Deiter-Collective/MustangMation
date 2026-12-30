import { FPS } from '../utils/narrationTimeline';
import { splitCaptions, type CaptionCue } from './typography';
import type { Campaign } from './model';

export const MAX_CUES = 200;
const MAX_TEXT = 2_000;
const ticks = (sec: number) => Math.round(sec * 1000);
export const roundSeconds = (sec: number) => ticks(sec) / 1000;
// A cue starts on the first frame whose time is at least its timestamp.
// Rounding 2/30 s up to 67 ms would put the cue on frame 3 instead of 2.
export function captionMarker(time: number) {
  const frame = Math.round(time * FPS);
  return time === frame / FPS ? Math.floor((frame * 1000) / FPS) / 1000 : roundSeconds(time);
}

export function stepCaptionFrame(time: number, direction: -1 | 1, duration: number) {
  const frame = Math.round(time * FPS);
  const current = time === frame / FPS || time === captionMarker(frame / FPS);
  const target = current ? frame + direction : direction === 1 ? Math.ceil(time * FPS) : Math.floor(time * FPS);
  return Math.max(0, Math.min(duration, target / FPS));
}

/** Move the selected cue to the playhead without changing the gaps or
 * stretching speech. A cut outside the movie is always a visible error. */
export function alignCaptions(rows: readonly CaptionCue[], index: number, time: number, duration: number) {
  const delta = ticks(captionMarker(time)) - ticks(rows[index].start);
  const move = (t: number) => (ticks(t) + delta) / 1000;
  const shifted = rows.map((cue) => ({ ...cue, start: move(cue.start), end: move(cue.end) }));
  if (shifted[0].start < 0 || shifted[shifted.length - 1].end > duration)
    throw new Error('That shift would move a caption outside the video. Choose a closer time or adjust one line.');
  return shifted;
}

/** Return the available interval only when it can hold a full caption. */
export function captionGap(rows: readonly CaptionCue[], time: number, duration: number) {
  const start = captionMarker(time);
  const index = rows.findIndex((cue) => cue.end > start);
  const end = Math.min(ticks(start) + 2000, ticks(rows[index]?.start ?? duration));
  if (end - ticks(start) < 34) return null;
  return { index: index < 0 ? rows.length : index, cue: { start, end: end / 1000, text: '' } };
}

export const captionTranscript = (cues: readonly CaptionCue[]) =>
  cues.map((c) => c.text.trim().replace(/\s+/g, ' ')).join(' ');

/** Single plain-text track. Reject malformed timing instead of clamping or
 * discarding a cue that might contain an offer or required wording. */
export function captionIssue(cues: readonly CaptionCue[], duration: number) {
  if (!cues.length) return 'Add a caption or import an SRT file.';
  if (cues.length > MAX_CUES) return `Use at most ${MAX_CUES} captions.`;
  let previous = 0;
  for (const [i, { text, start, end }] of cues.entries()) {
    const which = `Caption ${i + 1}`;
    if (!text.trim()) return which + ' needs text.';
    if (/[\u0000-\u0008\u000b-\u001f\u007f\ufffd]|\n\s*\n|-->/u.test(text))
      return which + ' needs plain text without blank lines or timing arrows.';
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration)
      return which + ` must stay within the ${duration} second video.`;
    if (ticks(end) - ticks(start) < 34) return which + ' must last at least one video frame (0.034 s).';
    if (start < previous) return which + ' overlaps the previous caption or is out of order.';
    previous = end;
  }
  return captionTranscript(cues).length > MAX_TEXT ? 'Shorten the transcript to 2,000 characters.' : '';
}

/** SubRip readers can strip styling and interpret embedded cue markers.
 * Keep saved designs readable, but flag unsafe sidecar text before export. */
export function srtIssue(cues: readonly CaptionCue[]) {
  let previous = 0;
  for (const [index, cue] of cues.entries()) {
    const which = 'Caption ' + (index + 1);
    const start = ticks(cue.start),
      end = ticks(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < previous || end <= start)
      return which + ' needs a non-overlapping time range of at least one millisecond for SRT.';
    if (!cue.text.trim() || /[\u0000-\u0008\u000b-\u001f\u007f\ufffd]|\n\s*\n|-->/u.test(cue.text))
      return which + ' needs plain text without blank lines or timing arrows.';
    if (/<\/?[a-z][^>]*>|\{\\[^}]*\}/i.test(cue.text)) return which + ' contains styling. Use plain text for SRT.';
    previous = end;
  }
  return '';
}

export function canSplitCue(cue: CaptionCue) {
  if (ticks(cue.end) - ticks(cue.start) < 68) return false;
  const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(cue.text.trim());
  const iterator = graphemes[Symbol.iterator]();
  return !iterator.next().done && !iterator.next().done;
}

const time = /^(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/;
function seconds(value: string, index: number) {
  const m = value.match(time);
  if (!m) throw new Error(`Caption ${index} needs a time such as 00:00:02,500.`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function parseSrt(source: string, duration: number): CaptionCue[] {
  const body = source
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!body) throw new Error('The SRT file is empty.');
  const blocks = body.split(/\n[ \t]*\n+/);
  if (blocks.length > MAX_CUES) throw new Error(`Use at most ${MAX_CUES} captions.`);
  const cues = blocks.map((block, i) => {
    const rows = block.trim().split('\n');
    if (/^\d+$/.test(rows[0].trim())) rows.shift();
    const stamps = rows
      .shift()
      ?.trim()
      .split(/\s*-->\s*/);
    if (stamps?.length !== 2) throw new Error(`Caption ${i + 1} needs a start and end separated by -->.`);
    const text = rows
      .map((line) => line.trim())
      .join('\n')
      .trim();
    return { start: seconds(stamps[0], i + 1), end: seconds(stamps[1], i + 1), text };
  });
  const problem = captionIssue(cues, duration) || srtIssue(cues);
  if (problem) throw new Error(problem);
  return cues;
}

export function formatSrt(cues: readonly CaptionCue[]) {
  const problem = srtIssue(cues);
  if (problem) throw new Error(problem);
  const stamp = (t: number) => new Date(ticks(t)).toISOString().slice(11, 23).replace('.', ',');
  return cues.map((cue, i) => `${i + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`).join('\n');
}

type Timed = Pick<Campaign, 'captionTrack' | 'narration' | 'duration'>;
const cache = new WeakMap<
  Timed,
  { text: string; duration: number; track: Timed['captionTrack']; cues: CaptionCue[] }
>();
/** Keep the original millisecond timestamps through repeated length edits.
 * A different transcript must never reuse wording from a previous language. */
export function captionsFor(c: Timed) {
  const track = c.captionTrack;
  const last = cache.get(c);
  if (last && last.text === c.narration && last.duration === c.duration && last.track === track) return last.cues;
  const cues =
    track && c.narration === captionTranscript(track.cues)
      ? track.cues.map(({ start, end, text }) => ({
          text,
          start: roundSeconds((start * c.duration) / track.duration),
          end: roundSeconds((end * c.duration) / track.duration),
        }))
      : splitCaptions(c.narration, c.duration);
  cache.set(c, { text: c.narration, duration: c.duration, track, cues });
  return cues;
}

export function captionChanges(cues: CaptionCue[], duration: number) {
  return { narration: captionTranscript(cues), captionTrack: { cues, duration } };
}

export function editFields(current: Campaign, patch: Partial<Campaign>): Campaign {
  const next = { ...current, ...patch };
  if (!('captionTrack' in patch) && current.narration !== next.narration) delete next.captionTrack;
  return next;
}

export function splitCue(cue: CaptionCue, playhead: number): CaptionCue[] {
  if (!canSplitCue(cue)) return [cue];
  cue = { ...cue, text: cue.text.trim() };
  const half = cue.start + (cue.end - cue.start) * 0.5;
  const point = captionMarker(playhead);
  const cut = ticks(point) - ticks(cue.start) >= 34 && ticks(cue.end) - ticks(point) >= 34 ? point : roundSeconds(half);
  const desired = ((cut - cue.start) / (cue.end - cue.start)) * cue.text.length;
  const units = [...new Intl.Segmenter('und', { granularity: 'word' }).segment(cue.text)].filter(
    (part) => part.isWordLike,
  );
  const boundaries =
    units.length > 1 ? units : [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(cue.text)];
  const points = boundaries.slice(1).map((p) => p.index);
  const at = points.length
    ? points.reduce((best, n) => (Math.abs(n - desired) < Math.abs(best - desired) ? n : best))
    : cue.text.length;
  return [
    { ...cue, text: cue.text.slice(0, at).trim(), end: cut },
    { ...cue, text: cue.text.slice(at).trim(), start: cut },
  ];
}
