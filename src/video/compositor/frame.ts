/** Draws one frame of a topic video. The preview and the final render both call this, so they show the same picture. */
import { textDirection } from '../../campaign/typography';
import { FPS } from '../../utils/narrationTimeline';
import { FACES, PALETTE, PLATE_COLOR, type BrandFace } from '../brand';
import type { Box, MasterInput, PlacedText, ResolvedLayout } from '../props';
import { drawComic } from './comic';
import { baselineIn, drawLine, setFace, type Ctx } from './face';
import { CAPTION_BOX, CAPTION_PADDING, plateAround, SAFE_ZONE, TITLE_PADDING } from './layout';
import { progress, settle, visibleAt } from './motion';

export const FRAME_SIZE = { width: 1080, height: 1920 } as const;

/** Something drawable with its natural size, because images, videos and Node images name it differently. */
export interface Picture { source: CanvasImageSource; width: number; height: number }

export interface FrameMedia {
  /** Storyboard illustrations by scene number, decoded before the first frame. */
  panels: ReadonlyMap<number, Picture>;
  /** The film's current picture; the caller has already seeked it. */
  film: Picture | null;
  logo: Picture | null;
}

export interface FrameRequest {
  input: MasterInput;
  layout: ResolvedLayout;
  media: FrameMedia;
  /** Whole frame at 30 fps. */
  frame: number;
  /** 'transparent' leaves the picture out, so the frame can be laid over a film. */
  background: 'scene' | 'transparent';
}

type PanelBox = ResolvedLayout['panels'][number];
const FULL: Box = { x: 0, y: 0, w: FRAME_SIZE.width, h: FRAME_SIZE.height };
const DISSOLVE_SEC = 0.25;
/** An outgoing illustration stays this long, so nothing shows through the dissolve. */
const PANEL_LINGER_SEC = 0.3;
const CAMERA_TRAVEL = 0.09;

/** Runs `draw` with its own context state, optionally scaled about the centre of a box. */
function within(ctx: Ctx, draw: () => void, box?: Box, scale = 1): void {
  ctx.save();
  if (box && scale !== 1) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
  }
  draw();
  ctx.restore();
}

function roundedPath(ctx: Ctx, { x, y, w, h }: Box, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
}

function drawPlate(ctx: Ctx, box: Box): void {
  ctx.fillStyle = PLATE_COLOR;
  roundedPath(ctx, box, 22);
  ctx.fill();
}

/** Fills the frame, cropping what does not fit. */
function drawCover(ctx: Ctx, { source, width, height }: Picture): void {
  const scale = Math.max(FULL.w / width, FULL.h / height);
  const w = width * scale;
  const h = height * scale;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (FULL.w - w) / 2, (FULL.h - h) / 2, w, h);
}

function drawIllustrations(ctx: Ctx, { input, media }: FrameRequest, timeSec: number): void {
  input.timeline.scenes.forEach(({ sceneNumber, startSec, endSec }, i) => {
    const scene = input.scenes.find((candidate) => candidate.sceneNumber === sceneNumber);
    if (!scene?.panelUrl || (i > 0 && timeSec < startSec) || timeSec > endSec + PANEL_LINGER_SEC) return;
    const picture = media.panels.get(sceneNumber);
    if (!picture) throw new Error(`The illustration for scene ${sceneNumber} is not loaded.`);
    const travelled = progress(timeSec, startSec, Math.max(startSec + 1 / FPS, endSec));
    const scale = scene.camera === 'still' ? 1 : 1 + CAMERA_TRAVEL * (scene.camera === 'pull' ? 1 - travelled : travelled);
    within(ctx, () => {
      ctx.globalAlpha = i > 0 ? progress(timeSec, startSec, startSec + DISSOLVE_SEC) : 1;
      drawCover(ctx, picture);
    }, FULL, scale);
  });
}

function settledScale(frame: number, showFromSec: number): number {
  return 0.94 + 0.06 * settle(frame - Math.round(showFromSec * FPS));
}

function drawCard(ctx: Ctx, { box, tone, showFromSec }: PanelBox, frame: number, overPicture: boolean): void {
  within(ctx, () => {
    ctx.fillStyle = overPicture ? PLATE_COLOR : PALETTE.card;
    roundedPath(ctx, box, 28);
    ctx.fill();
    ctx.strokeStyle = PALETTE[tone];
    ctx.lineWidth = 3;
    roundedPath(ctx, { x: box.x + 1.5, y: box.y + 1.5, w: box.w - 3, h: box.h - 3 }, 26.5);
    ctx.stroke();
  }, box, settledScale(frame, showFromSec));
}

/** A curve pulling away from a flat baseline, drawn over the first part of the scene. */
function drawCurve(ctx: Ctx, panel: PanelBox, frame: number): void {
  drawCard(ctx, panel, frame, false);
  const { box, showFromSec, hideAtSec } = panel;
  const share = 0.05 + 0.95 * progress(frame / FPS, showFromSec, showFromSec + Math.max(0.1, (hideAtSec - showFromSec) * 0.7));
  within(ctx, () => {
    ctx.translate(box.x, box.y);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = PALETTE.alert;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(40, box.h - 40);
    ctx.lineTo(40 + share * (box.w - 80), box.h - 40);
    ctx.stroke();
    ctx.strokeStyle = PALETTE.accent;
    ctx.lineWidth = 10;
    ctx.beginPath();
    const steps = 40;
    for (let i = 0; i <= steps; i += 1) {
      const at = (i / steps) * share;
      ctx.lineTo(40 + at * (box.w - 80), box.h - 50 - at ** 2.35 * (box.h - 130));
    }
    ctx.stroke();
  });
}

const plain = (word: string) => word.toUpperCase().replace(/[^\p{L}\p{N}%$]/gu, '');

/** One line of text at its measured place, with any highlighted words in the accent colour. */
function drawPlaced(ctx: Ctx, line: PlacedText, face: BrandFace, frame: number, accents?: ReadonlySet<string>): void {
  const { box, text, fontSize, tone, showFromSec } = line;
  within(ctx, () => {
    setFace(ctx, face, fontSize);
    const baseline = baselineIn(face, fontSize, box.y, box.h);
    const words = text.split(' ');
    if (!accents?.size || !words.some((word) => accents.has(plain(word)))) {
      ctx.fillStyle = PALETTE[tone];
      drawLine(ctx, text, box.x + (box.w - ctx.measureText(text).width) / 2, baseline);
      return;
    }
    const space = ctx.measureText(' ').width;
    const widths = words.map((word) => ctx.measureText(word).width);
    const total = widths.reduce((sum, w) => sum + w, space * (words.length - 1));
    const left = box.x + (box.w - total) / 2;
    const rightToLeft = textDirection(text) === 'rtl';
    let used = 0;
    words.forEach((word, i) => {
      ctx.fillStyle = accents.has(plain(word)) ? PALETTE.accent : PALETTE[tone];
      drawLine(ctx, word, rightToLeft ? left + total - used - widths[i]! : left + used, baseline);
      used += widths[i]! + space;
    });
  }, box, settledScale(frame, showFromSec));
}

function drawWords(ctx: Ctx, { input, layout, frame }: FrameRequest, timeSec: number, overPicture: boolean): void {
  const lines = visibleAt(layout.texts, timeSec).filter((text) => text.kind === 'kinetic');
  if (lines.length === 0) return;
  if (overPicture) drawPlate(ctx, plateAround(lines.map((line) => line.box), TITLE_PADDING, SAFE_ZONE));
  for (const line of lines) {
    const phrases = input.scenes.find((scene) => scene.sceneNumber === line.sceneNumber)?.highlightWords ?? [];
    drawPlaced(ctx, line, FACES.headline, frame, new Set(phrases.flatMap((phrase) => phrase.split(/\s+/)).map(plain).filter(Boolean)));
  }
}

function drawPictureLayer(ctx: Ctx, request: FrameRequest, timeSec: number, illustrated: boolean): void {
  const { input, layout, media, frame } = request;
  if (request.background === 'scene') {
    ctx.fillStyle = PALETTE.background;
    ctx.fillRect(0, 0, FULL.w, FULL.h);
    if (input.picture) {
      if (!media.film) throw new Error('The film is not loaded.');
      drawCover(ctx, media.film);
    } else if (illustrated) {
      drawIllustrations(ctx, request, timeSec);
    }
  } else {
    ctx.clearRect(0, 0, FULL.w, FULL.h);
  }
  if (!input.picture && !illustrated) {
    const panels = visibleAt(layout.panels, timeSec);
    for (const panel of panels.filter(({ kind }) => kind === 'curve')) drawCurve(ctx, panel, frame);
    // Cards behind a scene's own words; cards that hold figures are drawn with them.
    const withFigures = new Set(layout.stats.map((stat) => stat.sceneNumber));
    for (const panel of panels) if (panel.kind === 'card' && !withFigures.has(panel.sceneNumber)) drawCard(ctx, panel, frame, false);
  }
  drawWords(ctx, request, timeSec, input.picture !== null || illustrated);
}

function drawFigures(ctx: Ctx, { layout, frame }: FrameRequest, timeSec: number, overPicture: boolean): void {
  const stats = visibleAt(layout.stats, timeSec);
  const withFigures = new Set(stats.map((stat) => stat.sceneNumber));
  for (const panel of visibleAt(layout.panels, timeSec)) {
    if (panel.kind === 'card' && withFigures.has(panel.sceneNumber)) drawCard(ctx, panel, frame, overPicture);
  }
  for (const stat of stats) drawPlaced(ctx, stat, FACES.figure, frame);
  for (const text of visibleAt(layout.texts, timeSec)) {
    if (text.kind === 'label') drawPlaced(ctx, text, FACES.figure, frame);
    if (text.kind === 'note') drawPlaced(ctx, text, FACES.note, frame);
  }
}

function drawTitle(ctx: Ctx, { layout, frame }: FrameRequest, timeSec: number, overPicture: boolean): void {
  const lines = visibleAt(layout.texts, timeSec).filter((text) => text.kind === 'title');
  if (lines.length === 0) return;
  if (overPicture) drawPlate(ctx, plateAround(lines.map((line) => line.box), TITLE_PADDING, SAFE_ZONE));
  for (const line of lines) drawPlaced(ctx, line, FACES.headline, frame);
}

function drawCaptions(ctx: Ctx, { layout }: FrameRequest, timeSec: number): void {
  const page = layout.captions.find(({ startSec, endSec }) => timeSec >= startSec && timeSec < endSec);
  if (!page) return;
  drawPlate(ctx, plateAround(page.lines.map((line) => line.box), CAPTION_PADDING, CAPTION_BOX));
  ctx.fillStyle = PALETTE.text;
  for (const { text, fontSize, box } of page.lines) {
    setFace(ctx, FACES.caption, fontSize);
    drawLine(ctx, text, box.x + (box.w - ctx.measureText(text).width) / 2, baselineIn(FACES.caption, fontSize, box.y, box.h));
  }
}

function drawBrandMark(ctx: Ctx, box: Box, logo: Picture | null): void {
  if (!logo) throw new Error('The brand mark is not loaded.');
  within(ctx, () => {
    ctx.beginPath();
    ctx.ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, box.h / 2, 0, 0, 2 * Math.PI);
    ctx.clip();
    ctx.globalAlpha = 0.88;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(logo.source, box.x, box.y, box.w, box.h);
  });
}

/** Safe-zone and caption-band outlines, for the app's preview. */
function drawGuides(ctx: Ctx): void {
  for (const { label, zone, color } of [
    { label: 'Safe zone', zone: SAFE_ZONE, color: PALETTE.accent }, { label: 'Caption band', zone: CAPTION_BOX, color: PALETTE.alert },
  ]) {
    within(ctx, () => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.setLineDash([9, 6]);
      ctx.strokeRect(zone.x0 + 1.5, zone.y0 + 1.5, zone.x1 - zone.x0 - 3, zone.y1 - zone.y0 - 3);
      setFace(ctx, FACES.figure, 26);
      const width = ctx.measureText(label).width + 16;
      ctx.fillStyle = PALETTE.background;
      ctx.fillRect(zone.x1 - width, zone.y0 - 36, width, 32);
      ctx.fillStyle = color;
      drawLine(ctx, label, zone.x1 - width + 8, baselineIn(FACES.figure, 26, zone.y0 - 36, 32));
    });
  }
}

/** Draws one complete frame in 1080 x 1920 coordinates. Frames may be drawn in any order. */
export function renderFrame(ctx: Ctx, request: FrameRequest): void {
  const { input, layout, media, frame } = request;
  const timeSec = frame / FPS;
  const illustrated = input.picture === null && Boolean(input.scenes[0]?.panelUrl);
  const overPicture = input.picture !== null || illustrated;
  ctx.save();
  try {
    drawPictureLayer(ctx, request, timeSec, illustrated);
    drawComic(ctx, input, timeSec);
    drawFigures(ctx, request, timeSec, overPicture);
    drawTitle(ctx, request, timeSec, overPicture);
    drawCaptions(ctx, request, timeSec);
    if (input.includeBrandMark && layout.brandMark) drawBrandMark(ctx, layout.brandMark, media.logo);
    if (input.guides === true) drawGuides(ctx);
  } finally {
    ctx.restore();
  }
}
