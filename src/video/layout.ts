/**
 * Where everything above the picture sits. Resolved once, before the first frame, so the preview, the render and file
 * QA all use the same boxes. resolveLayout is pure; only measureLayout touches the DOM.
 */
import { fitTextOnNLines, measureText } from '@remotion/layout-utils';
import { resolveSceneTemplate } from '../data/visualTemplates';
import { pageCaptions } from '../utils/captionPager';
import {
  BRAND_FONT_FILES, CAPTION_DESIGN_PX, CAPTION_LINE_HEIGHT, CAPTION_MAX_WIDTH, CAPTION_MIN_PX, FACES, fontStack, type BrandFace,
} from './brand';
import type { Box, MasterInput, ResolvedLayout, Tone } from './props';

interface Zone { x0: number; x1: number; y0: number; y1: number }
export const SAFE_ZONE = { x0: 90, x1: 990, y0: 270, y1: 1250 } as const satisfies Zone;
export const CAPTION_BOX = { x0: 90, x1: 990, y0: 950, y1: 1250 } as const satisfies Zone;
export const CAPTION_PADDING = { x: 30, y: 24 } as const;
export const TITLE_PADDING = { x: 24, y: 8 } as const;

export interface MeasureFont extends BrandFace { size: number }
export type MeasureWithFont = (text: string, font: MeasureFont) => number;

type CaptionLine = ResolvedLayout['captions'][number]['lines'][number];
type SceneInput = MasterInput['scenes'][number];
interface Line { text: string; fontSize: number; box: Box }
interface Figure { label?: string; value: string; note?: string; tone: Tone }

const CENTRE_X = (SAFE_ZONE.x0 + SAFE_ZONE.x1) / 2;
const BRAND_MARK: Box = { x: 112, y: 280, w: 68, h: 68 };
/** Between the brand mark and the caption band. */
const CONTENT: Box = { x: SAFE_ZONE.x0, y: 364, w: SAFE_ZONE.x1 - SAFE_ZONE.x0, h: 566 };
const GAP = 20;
const CARD = { padX: 30, padY: 12, single: 290, double: 175, curve: 340 } as const;
const SMALL_ROW = 38;
/** Long enough to read twice; then the picture is uncovered again. */
const FILM_FACT_SEC = 5;
const SMALLEST_PX = 4;

const TEXT_STYLE = {
  title: { face: FACES.headline, maxPx: 84, lineHeight: 1.15 },
  kinetic: { face: FACES.headline, maxPx: 92, lineHeight: 1.15 },
  value: { face: FACES.figure, maxPx: 110, lineHeight: 1.1 },
  label: { face: FACES.figure, maxPx: 30, lineHeight: 1.2 },
  note: { face: FACES.note, maxPx: 32, lineHeight: 1.15 },
} as const;

/** The smallest box around some boxes plus padding, kept inside a zone. */
export function plateAround(boxes: readonly Box[], pad: { x: number; y: number }, zone: Zone): Box {
  const x = Math.max(zone.x0, Math.min(...boxes.map((box) => box.x)) - pad.x);
  const y = Math.max(zone.y0, Math.min(...boxes.map((box) => box.y)) - pad.y);
  const right = Math.min(zone.x1, Math.max(...boxes.map((box) => box.x + box.w)) + pad.x);
  const bottom = Math.min(zone.y1, Math.max(...boxes.map((box) => box.y + box.h)) + pad.y);
  return { x, y, w: right - x, h: bottom - y };
}

/** Lines of one page at one size, stacked up from the bottom of the band. */
function stackCaptions(lines: readonly { text: string; width: number }[], fontSize: number): CaptionLine[] {
  const h = fontSize * CAPTION_LINE_HEIGHT;
  const top = CAPTION_BOX.y1 - CAPTION_PADDING.y - lines.length * h;
  return lines.map(({ text, width }, i) => ({
    text, fontSize, box: { x: CENTRE_X - width / 2, y: top + i * h, w: width, h },
  }));
}

function captionLayout(input: MasterInput, measure: MeasureWithFont): ResolvedLayout['captions'] {
  const font = { ...FACES.caption, size: CAPTION_DESIGN_PX };
  const pages = pageCaptions(input.timeline.words, {
    measure: (text) => measure(text, font), maxWidth: CAPTION_MAX_WIDTH, durationSec: input.timeline.durationSec,
    minScale: CAPTION_MIN_PX / CAPTION_DESIGN_PX,
  });
  return pages.map((page) => {
    const widths = page.lines.map((text) => measure(text, font));
    // Both lines share the smaller size: two sizes on one page read as a mistake. Only a lone word goes below 40 px.
    const fitted = Math.floor((CAPTION_DESIGN_PX * CAPTION_MAX_WIDTH) / Math.max(1, ...widths));
    const size = Math.max(page.overflow ? SMALLEST_PX : CAPTION_MIN_PX, Math.min(CAPTION_DESIGN_PX, fitted));
    const lines = page.lines.map((text, i) => ({
      text, width: Math.min(CAPTION_MAX_WIDTH, (widths[i]! * size) / CAPTION_DESIGN_PX),
    }));
    return { startSec: page.startSec, endSec: page.endSec, lines: stackCaptions(lines, size) };
  });
}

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

function wrap(words: readonly string[], widthOf: (text: string) => number, limit: number): string[] {
  return words.reduce<string[]>((lines, word) => {
    const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    return lines.length && widthOf(joined) <= limit ? [...lines.slice(0, -1), joined] : [...lines, word];
  }, []);
}

/** The largest size at which the text, wrapped at spaces, fits the area; centred in it. */
function fitBlock(text: string, style: (typeof TEXT_STYLE)[keyof typeof TEXT_STYLE], area: Box, measure: MeasureWithFont): Line[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const { face, maxPx, lineHeight } = style;
  const widthOf = (line: string) => measure(line, { ...face, size: maxPx });
  let size: number = maxPx;
  let lines = wrap(words, widthOf, area.w);
  const fits = () => lines.length * size * lineHeight <= area.h && lines.every((line) => (widthOf(line) * size) / maxPx <= area.w);
  while (!fits() && size > SMALLEST_PX) {
    size -= 1;
    lines = wrap(words, widthOf, (area.w * maxPx) / size);
  }
  const h = size * lineHeight;
  const top = area.y + (area.h - lines.length * h) / 2;
  return lines.map((line, i) => {
    const w = Math.min(area.w, (widthOf(line) * size) / maxPx);
    return { text: line, fontSize: size, box: { x: area.x + (area.w - w) / 2, y: top + i * h, w, h } };
  });
}

/** The figures a scene states, by the template that is really drawn: a hidden leftover label never reaches the screen. */
function figuresOf(scene: SceneInput): Figure[] {
  const { label, value = '', note, compareLabel, compareValue = '', compareNote, unit = '', footer } = scene.graphicLabels ?? {};
  switch (resolveSceneTemplate(scene)) {
    case 'reveal-card': return [{ label, value, note: footer, tone: 'accent' }];
    case 'stacked-comparison': return [
      { label, value, note, tone: 'accent' }, { label: compareLabel, value: compareValue, note: compareNote, tone: 'alert' },
    ];
    case 'four-parts': return [{ value, tone: 'accent' }, { value: `4 × ${unit}`, note: footer, tone: 'accent' }];
    case 'calendar-highlight': return [{ label: unit, value: note ?? '', tone: 'alert' }];
    case 'replay-loop': return [{ label, value, note: note?.trim() ? note : footer, tone: 'accent' }];
    case 'growth-curve': case 'split-comparison': case 'metric-callout': return [];
  }
}

type Extras = Pick<ResolvedLayout, 'stats' | 'texts' | 'panels'>;

function sceneLayout(input: MasterInput, scene: SceneInput, isFirst: boolean, measure: MeasureWithFont): Extras {
  const window = input.timeline.scenes.find((candidate) => candidate.sceneNumber === scene.sceneNumber);
  if (!window) return { stats: [], texts: [], panels: [] };
  const at = { sceneNumber: scene.sceneNumber, showFromSec: window.startSec, hideAtSec: window.endSec };
  const drawn = input.picture === null && !scene.panelUrl;
  const template = resolveSceneTemplate(scene);
  const halves = scene.kineticText.split('/').map((half) => half.trim()).filter(Boolean);
  const isSplit = drawn && template === 'split-comparison' && halves.length === 2;
  const isCurve = drawn && template === 'growth-curve';
  const labels = scene.graphicLabels ?? {};

  type Part = 'title' | 'kinetic' | 'label' | 'note';
  const place = (kind: Part, text: string | undefined, area: Box, tone: Tone) => (
    fitBlock(text ?? '', TEXT_STYLE[kind], area, measure).map((line) => ({ ...at, ...line, kind, tone }))
  );

  const cards: (Omit<Figure, 'value'> & { value: string; kind: 'value' | 'kinetic' })[] = isSplit
    ? [
      { label: labels.label, value: halves[0]!, tone: 'accent', kind: 'kinetic' },
      { label: labels.compareLabel, value: halves[1]!, tone: 'alert', kind: 'kinetic' },
    ]
    : figuresOf(scene).map((figure) => ({ ...figure, kind: 'value' as const }));
  const comic = !drawn && input.scenes.some(s=>s.comicEffect);
  // The opening title already states the hook. Leave the character's face visible.
  if (comic && isFirst && !cards.some(c=>/\d/.test(c.value))) cards.length=0;
  const cardHeight = isCurve ? CARD.curve : cards.length > 1 ? CARD.double : CARD.single;
  const cardCount = isCurve ? 1 : cards.length;
  const cardsHeight = cardCount * cardHeight + Math.max(0, cardCount - 1) * GAP;
  const cardsTop = CONTENT.y + CONTENT.h - cardsHeight;
  // A stack at mid-frame hides the mouth of a speaking presenter. Keep the
  // comparison in one row beside the brand mark, above the centre of the shot.
  const overlayLeft = input.includeBrandMark ? BRAND_MARK.x + BRAND_MARK.w + GAP : SAFE_ZONE.x0;
  const overlayWidth = SAFE_ZONE.x1 - overlayLeft;
  const cardBox = (i: number): Box => {
    if (drawn) return { ...CONTENT, y: cardsTop + i * (cardHeight + GAP), h: cardHeight };
    const w = (overlayWidth - GAP * (cardCount - 1)) / cardCount;
    return { x: overlayLeft + i * (w + GAP), y: comic && !isFirst ? 750 : SAFE_ZONE.y0, w, h: CARD.double };
  };

  const stats: Extras['stats'] = [];
  const texts: Extras['texts'] = [];
  const panels: Extras['panels'] = [];

  cards.forEach((card, i) => {
    const box = cardBox(i);
    panels.push({ ...at, kind: 'card', box, tone: card.tone });
    const row = { x: box.x + CARD.padX, w: box.w - 2 * CARD.padX, h: SMALL_ROW };
    const top = box.y + CARD.padY;
    const bottom = box.y + box.h - CARD.padY;
    const hasLabel = Boolean(card.label?.trim());
    const hasNote = Boolean(card.note?.trim());
    texts.push(...place('label', card.label, { ...row, y: top }, 'muted'));
    texts.push(...place('note', card.note, { ...row, y: bottom - SMALL_ROW }, 'muted'));
    const y = top + (hasLabel ? SMALL_ROW : 0);
    const area = { ...row, y, h: bottom - (hasNote ? SMALL_ROW : 0) - y };
    if (card.kind === 'kinetic') texts.push(...place('kinetic', card.value, area, 'text'));
    else stats.push(...fitBlock(card.value, TEXT_STYLE.value, area, measure).map((line) => ({ ...at, ...line, tone: card.tone })));
  });
  if (isCurve) {
    const box = cardBox(0);
    panels.push({ ...at, kind: 'curve', box, tone: 'accent' });
    const label = { x: box.x + CARD.padX, y: box.y + CARD.padY, w: box.w - 2 * CARD.padX, h: SMALL_ROW };
    texts.push(...place('label', labels.label, label, 'muted'));
  }

  // The headline area: the title over the first scene, the scene's own words when no film shows them.
  const headline: { kind: 'title' | 'kinetic'; text: string }[] = [
    ...(isFirst && input.title.trim() ? [{ kind: 'title' as const, text: input.title }] : []),
    ...(drawn && !isSplit && scene.kineticText.trim() ? [{ kind: 'kinetic' as const, text: scene.kineticText }] : []),
  ];
  // Numeric facts without cards use the same space above the subject.
  if (!drawn && cards.length === 0 && /\d/.test(scene.kineticText)) {
    const top = SAFE_ZONE.y0 + TITLE_PADDING.y;
    texts.push(...place('kinetic', scene.kineticText, { x: overlayLeft + TITLE_PADDING.x, w: overlayWidth - 2 * TITLE_PADDING.x, y: top, h: CARD.double - 2 * TITLE_PADDING.y }, 'text')
      .map((line) => ({ ...line, hideAtSec: Math.min(line.hideAtSec, line.showFromSec + FILM_FACT_SEC) })));
  }
  const reserved = cardsHeight;
  const space = CONTENT.h - (reserved > 0 ? reserved + GAP : 0);
  const rowHeight = (space - Math.max(0, headline.length - 1) * GAP) / Math.max(1, headline.length);
  headline.forEach(({ kind, text }, i) => {
    const row = drawn
      ? { ...CONTENT, y: CONTENT.y + i * (rowHeight + GAP), h: rowHeight }
      : { ...CONTENT, y: 832, h: 98 };
    // Over a film the title sits on a plate, which needs room inside the safe zone.
    const pad = drawn ? 0 : TITLE_PADDING.x;
    const lines=place(kind, text, { ...row, x: row.x + pad, w: row.w - 2 * pad }, 'text');
    texts.push(...(drawn ? lines : lines.map(line=>({...line,hideAtSec:Math.min(line.hideAtSec,line.showFromSec+2.4)}))));
  });
  return { stats, texts, panels };
}

export function resolveLayout(input: MasterInput, measure: MeasureWithFont, fonts: Record<string, boolean>): ResolvedLayout {
  const widths = new Map<string, number>();
  const cached: MeasureWithFont = (text, font) => {
    const key = `${font.family}|${font.weight}|${font.size}|${text}`;
    const known = widths.get(key);
    if (known !== undefined) return known;
    const width = measure(text, font);
    widths.set(key, width);
    return width;
  };
  const first = input.timeline.scenes.reduce((a, b) => (b.startSec < a.startSec ? b : a)).sceneNumber;
  const scenes = input.scenes.map((scene) => sceneLayout(input, scene, scene.sceneNumber === first, cached));
  return {
    captions: captionLayout(input, cached),
    stats: scenes.flatMap((scene) => scene.stats),
    texts: scenes.flatMap((scene) => scene.texts),
    panels: scenes.flatMap((scene) => scene.panels),
    brandMark: input.includeBrandMark ? { ...BRAND_MARK } : null,
    fonts: { ...fonts },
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
