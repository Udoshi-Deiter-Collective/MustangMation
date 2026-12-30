// Adapted from OpenReel core/audio/live-ducking.ts (MIT).
// Copyright (c) 2024-2026 Augustus Otu and Contributors. See public/licenses/openreel-video.txt.
// Dialogue activity here comes from decoded voice samples rather than clip bounds.
import type { Campaign } from './model';

type Voice = NonNullable<Campaign['voice']>;
type Range = { start: number; end: number };
export type GainPoint = { time: number; value: number };
export interface VoiceLevels {
  /** Max-channel RMS per 20 ms. Opposite stereo polarity must not cancel out. */
  rms: Float32Array;
  duration: number;
}
const WINDOW = 0.02;
const THRESHOLD = 10 ** (-36 / 20);
const ATTACK = 0.18;
const HOLD = 0.15;
const RELEASE = 0.3;

export function voiceLevels(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'duration' | 'sampleRate' | 'getChannelData'>,
): VoiceLevels {
  const step = Math.max(1, Math.round(buffer.sampleRate * WINDOW));
  const rms = new Float32Array(Math.ceil(buffer.length / step));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let start = 0, j = 0; start < data.length; start += step, j++) {
      let energy = 0;
      const end = Math.min(data.length, start + step);
      for (let i = start; i < end; i++) energy += data[i] * data[i];
      rms[j] = Math.max(rms[j], Math.sqrt(energy / (end - start)));
    }
  }
  return { rms, duration: buffer.duration };
}

// Project measured voice levels onto the same clock as the audio mix.
// Several voiced samples can occupy one column. Retain the loudest one so
// that a short consonant is visible even in a long recording.
export function narrationBars(levels: VoiceLevels, voice: Voice, length: number, columns: number) {
  const bars = new Float32Array(columns);
  if (!voice.volume || voice.start >= levels.duration || !levels.rms.length) return bars;
  const rate = voice.rate ?? 1;
  const step = Math.min(WINDOW / rate, length / columns);
  for (let i = 0; i * step < length; i++) {
    const t = i * step;
    const seconds = voice.start + t * rate;
    if (!voice.loop && seconds >= levels.duration) break;
    const offset = voice.loop ? seconds % levels.duration : seconds;
    const at = Math.min(levels.rms.length - 1, Math.floor((offset + 1e-8) / WINDOW));
    const column = Math.min(columns - 1, Math.floor((t / length) * columns + 1e-8));
    bars[column] = Math.max(bars[column], levels.rms[at] * voice.volume);
  }
  return bars;
}

// Project voiced samples onto the movie timeline. Trim changes the first pass
// only. Both Web Audio and the live monitor wrap to the beginning on repeat.
function dialogueRanges(levels: VoiceLevels, track: Voice, length: number) {
  const ranges: Range[] = [];
  if (!track.volume || track.start >= levels.duration || !levels.rms.length) return ranges;
  const rate = track.rate ?? 1;
  const window = levels.duration / levels.rms.length;
  // Iterate the output timeline to bound work for very short looping samples.
  const step = Math.min(WINDOW, WINDOW / rate);
  for (let i = 0; i * step < length; i++) {
    const time = i * step;
    const seconds = track.start + time * rate;
    if (!track.loop && seconds >= levels.duration) break;
    const offset = track.loop ? seconds % levels.duration : seconds;
    const index = Math.min(levels.rms.length - 1, Math.floor((offset + 1e-8) / window));
    if (levels.rms[index] * track.volume < THRESHOLD) continue;
    const end = Math.min(length, time + step + HOLD);
    const last = ranges.at(-1);
    // Join gaps which would overlap the attack and release ramps.
    if (last && time - last.end <= ATTACK + RELEASE) last.end = end;
    else ranges.push({ start: time, end });
  }
  return ranges;
}

export function voiceEnvelope(
  levels: VoiceLevels | undefined,
  voice: Campaign['voice'],
  length: number,
  reduction?: number,
): GainPoint[] {
  if (!voice || !levels || !reduction) return [];
  const points: GainPoint[] = [];
  const ducked = 10 ** (-reduction / 20);
  for (const { start, end } of dialogueRanges(levels, voice, length)) {
    points.push(
      { time: start - ATTACK, value: 1 },
      { time: start, value: ducked },
      { time: end, value: ducked },
      { time: end + RELEASE, value: 1 },
    );
  }
  return points;
}

export function levelAt(points: readonly GainPoint[], time: number) {
  let left = 0,
    right = points.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (points[mid].time <= time) left = mid + 1;
    else right = mid;
  }
  const a = points[left - 1],
    b = points[left];
  if (!a || !b) return 1;
  return a.value + (b.value - a.value) * ((time - a.time) / (b.time - a.time));
}

// One automation lane for the bed and every active clip, downstream of their
// own trims and fades. The voice bypasses this lane entirely.
export function applyEnvelope(
  param: Pick<AudioParam, 'setValueAtTime' | 'linearRampToValueAtTime'>,
  points: readonly GainPoint[],
) {
  param.setValueAtTime(levelAt(points, 0), 0);
  for (const { time, value } of points) if (time > 0) param.linearRampToValueAtTime(value, time);
}
