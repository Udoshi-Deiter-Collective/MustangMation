/** The composition's measured layout in the shapes file QA reads (server/fileQa.ts). Pure. */
import type { TextRole } from '../../src/utils/canvasRenderer';
import { FPS } from '../../src/utils/narrationTimeline';
import { FACES, fontStack, type BrandFace } from '../../src/video/brand';
import type { Box, ResolvedLayout } from '../../src/video/props';
import { LAYOUT_SAMPLE_EVERY_N_FRAMES, type FontStatus } from '../fileQa';
import type { LayoutSample, TextBox } from '../frameLayout';

const MAX_BOXES_PER_SAMPLE = 200;
const TEXT_FACE: Record<ResolvedLayout['texts'][number]['kind'], BrandFace> = {
  title: FACES.headline, kinetic: FACES.headline, label: FACES.figure, note: FACES.note,
};

interface TimedBox { from: number; to: number; box: TextBox }

function textBox(text: string, fontSize: number, { x, y, w, h }: Box, face: BrandFace, role: TextRole): TextBox {
  // The composition draws text at full opacity from its first frame.
  return { text, x0: x, y0: y, x1: x + w, y1: y + h, px: fontSize, font: `${face.weight} ${fontSize}px ${fontStack(face.family)}`, role, alpha: 1 };
}

/** One sample for every third frame, holding the text on screen at that moment. */
export function layoutSamplesFrom(layout: ResolvedLayout, frameCount: number): LayoutSample[] {
  const mark = layout.brandMark;
  const timed: TimedBox[] = [
    ...(mark ? [{ from: 0, to: Infinity, box: textBox('MustangMation', mark.h, mark, FACES.headline, 'label') }] : []),
    ...layout.captions.flatMap((page) => page.lines.map((line) => ({
      from: page.startSec, to: page.endSec, box: textBox(line.text, line.fontSize, line.box, FACES.caption, 'caption'),
    }))),
    ...layout.stats.map((stat) => ({
      from: stat.showFromSec, to: stat.hideAtSec, box: textBox(stat.text, stat.fontSize, stat.box, FACES.figure, 'proof'),
    })),
    ...layout.texts.map((text) => ({
      from: text.showFromSec, to: text.hideAtSec, box: textBox(text.text, text.fontSize, text.box, TEXT_FACE[text.kind], 'label'),
    })),
  ];
  return Array.from({ length: Math.ceil(frameCount / LAYOUT_SAMPLE_EVERY_N_FRAMES) }, (_, i) => {
    const timeSec = (i * LAYOUT_SAMPLE_EVERY_N_FRAMES) / FPS;
    const boxes = timed.filter(({ from, to }) => timeSec >= from && timeSec < to).map(({ box }) => box);
    return { timeSec, boxes: boxes.slice(0, MAX_BOXES_PER_SAMPLE) };
  });
}

export function fontStatusFrom(fonts: ResolvedLayout['fonts']): FontStatus {
  const names = Object.keys(fonts);
  return { loaded: names.filter((name) => fonts[name]), missing: names.filter((name) => !fonts[name]) };
}
