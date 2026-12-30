/** Fonts on a 2D canvas, set the same way in a browser and in Node so both measure and draw alike. */
import { textDirection } from '../../campaign/typography';
import { FACES, FONT_FAMILIES, fontStack, type BrandFace } from '../brand';

/** A 2D context from a browser canvas, an OffscreenCanvas or @napi-rs/canvas. */
export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * Ascent and descent as shares of the font size, from the font files. Browsers and Node report slightly different
 * values at run time, which would move every baseline between the preview and the render.
 */
const METRICS: Record<string, { ascent: number; descent: number }> = {
  [FONT_FAMILIES.headline]: { ascent: 0.93, descent: 0.27 },
  [FONT_FAMILIES.body]: { ascent: 0.992, descent: 0.31 },
  [FONT_FAMILIES.figure]: { ascent: 1.02, descent: 0.3 },
};

export function setFace(ctx: Ctx, face: BrandFace, size: number): void {
  ctx.font = `${face.weight} ${size}px ${fontStack(face.family)}`;
  // Without this, Chrome on Linux rounds each letter to whole pixels and lines come out up to 0.9% wider.
  ctx.textRendering = 'geometricPrecision';
  ctx.textBaseline = 'alphabetic';
  // An absolute side, whatever the text's direction: every line already has a measured box.
  ctx.textAlign = 'left';
}

/** The baseline that centres one line of text in a box. */
export function baselineIn(face: BrandFace, size: number, top: number, height: number): number {
  const { ascent, descent } = METRICS[face.family] ?? METRICS[FACES.caption.family]!;
  // The same whole-pixel rounding Chrome uses to centre a line, so masters keep the text height they always had.
  const up = Math.round(ascent * size);
  return top + Math.floor((height - up - Math.round(descent * size)) / 2) + up;
}

/** Draws a line whose left edge is x. The direction only orders the words within it. */
export function drawLine(ctx: Ctx, text: string, x: number, baseline: number): void {
  ctx.direction = textDirection(text);
  ctx.fillText(text, x, baseline);
}
