/** Measuring in the DOM, for the Remotion composition only. The rules themselves are in compositor/layout.ts. */
import { fitTextOnNLines, measureText } from '@remotion/layout-utils';
import { BRAND_FONT_FILES, CAPTION_DESIGN_PX, CAPTION_MAX_WIDTH, CAPTION_MIN_PX, FACES, fontStack } from './brand';
import { resolveLayout, stackCaptions } from './compositor/layout';
import type { MasterInput, ResolvedLayout } from './props';

export { CAPTION_BOX, CAPTION_PADDING, plateAround, resolveLayout, SAFE_ZONE, TITLE_PADDING, type MeasureFont, type MeasureWithFont } from './compositor/layout';

/** Shrinks caption lines the browser measures as too wide. `fit` returns the largest size at which a line fits. */
export function refineCaptionSizes(layout: ResolvedLayout, fit: (text: string) => number): ResolvedLayout {
  return {
    ...layout,
    captions: layout.captions.map((page) => {
      const current = page.lines[0]!.fontSize;
      const fitted = Math.floor(Math.min(...page.lines.map((line) => fit(line.text))));
      const size = Math.min(current, Math.max(fitted, CAPTION_MIN_PX));
      if (size === current) return page;
      const lines = page.lines.map((line) => ({ text: line.text, width: (line.box.w * size) / current }));
      return { ...page, lines: stackCaptions(lines, size) };
    }),
  };
}

/** Browser only, after the brand fonts have loaded. calculateMetadata and the app's preview both call this. */
export function measureLayout(input: MasterInput): ResolvedLayout {
  // Not document.fonts.check(): it answers true for a family the page has never heard of.
  const loaded = new Set([...document.fonts].filter((face) => face.status === 'loaded')
    .map((face) => face.family.replace(/^["']|["']$/g, '')));
  const fonts = Object.fromEntries(BRAND_FONT_FILES.map(({ family }) => [family, loaded.has(family)]));
  const layout = resolveLayout(input, (text, font) => measureText({
    text, fontFamily: fontStack(font.family), fontWeight: font.weight, fontSize: font.size,
  }).width, fonts);
  return refineCaptionSizes(layout, (text) => fitTextOnNLines({
    text, maxLines: 1, maxBoxWidth: CAPTION_MAX_WIDTH, maxFontSize: CAPTION_DESIGN_PX,
    fontFamily: fontStack(FACES.caption.family), fontWeight: FACES.caption.weight,
  }).fontSize);
}
