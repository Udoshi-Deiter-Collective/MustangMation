// Motion presets, keyframe evaluation and caption phases adapted from OpenReel
// (MIT), Copyright (c) 2024-2026 Augustus Otu and Contributors.
// See public/licenses/openreel-video.txt for the source paths and license.
import type { TextKey, TextMotion } from './model';

export const ENTRANCES = ['Still', 'Fade', 'Rise', 'Zoom', 'Wipe', 'Cascade'] as const;
export const EASINGS = ['Linear', 'Ease in', 'Ease out', 'Ease in and out'] as const;
export const CAPTION_STYLES = ['Plain', 'Highlight word', 'Karaoke'] as const;
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const interpolate = (a: number, b: number, p: number) => a + (b - a) * p;

export function eased(t: number, type: (typeof EASINGS)[number]) {
  const x = clamp(t);
  switch (type) {
    case 'Linear':
      return x;
    case 'Ease in':
      return x * x * x;
    case 'Ease out':
      return 1 - (1 - x) ** 3;
    case 'Ease in and out':
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
  }
}

export function initialKeys(): TextKey[] {
  return [
    { at: 0, opacity: 0.24, y: 1, scale: 0.88 },
    { at: 15, opacity: 1, y: 0, scale: 1 },
    { at: 100, opacity: 1, y: 0, scale: 1 },
  ];
}

/** Positions are a percentage of this scene, so resizing the timeline retains every key. */
export function poseAt(keys: readonly TextKey[], at: number, easing: (typeof EASINGS)[number]) {
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].at <= at) i++;
  const a = keys[i],
    b = keys[i + 1];
  const t = eased((at - a.at) / (b.at - a.at), easing);
  return {
    opacity: interpolate(a.opacity, b.opacity, t),
    y: interpolate(a.y, b.y, t),
    scale: interpolate(a.scale, b.scale, t),
  };
}

/** Each line settles inside the selected interval, even for short weighted scenes. */
export function textPose(motion: TextMotion, elapsed: number, length: number, line = 0, lines = 1) {
  if (motion.mode === 'Keyframes')
    return { ...poseAt(motion.frames, (elapsed / length) * 100, motion.easing), reveal: 1 };
  const duration = Math.min(length * 0.8, motion.duration);
  const stagger = motion.mode === 'Cascade' ? Math.min(0.085, (duration * 0.55) / Math.max(1, lines - 1)) : 0;
  const delay = line * stagger;
  const raw = clamp((elapsed - delay) / Math.max(0.001, duration - (lines - 1) * stagger));
  const t = eased(raw, motion.easing);
  const fixed = { scale: 1, opacity: 1, y: 0, reveal: 1 };
  switch (motion.mode) {
    case 'Still':
      return fixed;
    case 'Rise':
      return { ...fixed, opacity: raw, y: 1 - t, scale: 0.88 + 0.12 * t };
    case 'Fade':
      return { ...fixed, opacity: t };
    case 'Zoom':
      return { ...fixed, opacity: raw, scale: 0.64 + 0.36 * t };
    case 'Wipe':
      return { ...fixed, reveal: t };
    case 'Cascade':
      return { ...fixed, opacity: raw, y: 1 - t };
  }
}

const segmenter = new Intl.Segmenter('und', { granularity: 'word' });
type Unit = { line: number; from: number; to: number };

/** Keep logical word indices. Canvas lays out each complete line to retain
 * Arabic joins, kerning, combining marks, and the exact measured wrap. */
export function captionUnits(lines: readonly string[]) {
  return lines.flatMap((line, index) => {
    const units: Unit[] = [];
    for (const part of segmenter.segment(line)) {
      if (part.isWordLike) units.push({ line: index, from: part.index, to: part.index + part.segment.length });
      else if (units.length && part.segment.trim()) units[units.length - 1].to = part.index + part.segment.length;
    }
    return units.length ? units : [{ line: index, from: 0, to: line.length }];
  });
}

/** Word-level progress uses the same estimated page window as the SRT.
 * A single highlight advances in steps. Karaoke fills the active word. */
export function activeCaption(lines: readonly string[], position: number, mode: (typeof CAPTION_STYLES)[number]) {
  if (mode === 'Plain' || !lines.length) return null;
  const units = captionUnits(lines);
  const time = clamp(position) * units.length;
  const index = Math.min(units.length - 1, Math.floor(time));
  return { ...units[index], fraction: mode === 'Karaoke' ? time - index : 1 };
}
