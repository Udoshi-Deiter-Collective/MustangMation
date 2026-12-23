import type { VisualStyle, VisualStyleSnapshot } from '../types/visualStyle';

/** The look every storyboard had before styles were selectable; also what a storyboard without a recorded style means. */
export const FLAT_STYLE: VisualStyleSnapshot = {
  id: 'flat-2-5d',
  name: 'Flat 2.5D motion graphics',
  prompt: 'Crisp flat 2.5D motion graphics (Kurzgesagt meets modern fintech UI).',
};

export const ANIME_90S_STYLE: VisualStyleSnapshot = {
  id: 'anime-90s',
  name: '1990s hand-painted anime',
  prompt: '1990s hand-painted cel anime, thick ink outlines, two-tone shading, gouache background.',
};

export const BUILTIN_STYLES: readonly VisualStyleSnapshot[] = [FLAT_STYLE, ANIME_90S_STYLE];
export const FALLBACK_STYLE_ID = FLAT_STYLE.id;

export function defaultStyleOf(styles: readonly VisualStyle[]): VisualStyleSnapshot {
  return styles.find((s) => s.isDefault) ?? FLAT_STYLE;
}
