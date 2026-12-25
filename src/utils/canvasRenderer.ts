import type { CaptionWord } from '../types/media';
import type { StoryboardScene } from '../types/pipeline';
import { resolveSceneTemplate } from '../data/visualTemplates';
import { captionPageAt, pageCaptions, type PagedCaption } from './captionPager';

export function captionFont(px: number): string {
  return `700 ${px}px "DM Sans", "DejaVu Sans", sans-serif`;
}
/** The font of captions drawn before they carried a role; file QA reads such stored layouts by it. */
export const CAPTION_FONT = captionFont(48);

const CAPTION_DESIGN_PX = 60;
const CAPTION_MIN_PX = 40;
const CAPTION_MAX_WIDTH = 840;
/** A spoken word stays highlighted this long, so the highlight does not flicker between words. */
const SPOKEN_HOLD_SEC = 0.18;

/**
 * Semantic role of a text draw. The server's layout recorder reads it at draw time so file QA can tell a proof
 * figure (a stat value in a figure template) from decorative labels, headlines and burned captions.
 */
export type TextRole = 'proof' | 'caption' | 'label';
export const TEXT_ROLE: unique symbol = Symbol.for('mustangmation.textRole');
type RoleCarrier = { [TEXT_ROLE]?: TextRole };

function withTextRole(ctx: CanvasRenderingContext2D, role: TextRole, draw: () => void) {
  const carrier = ctx as unknown as RoleCarrier;
  const previous = carrier[TEXT_ROLE];
  carrier[TEXT_ROLE] = role;
  try {
    draw();
  } finally {
    carrier[TEXT_ROLE] = previous;
  }
}

export type OverlayTemplate = 'none' | 'safezone' | 'tiktok' | 'reels' | 'shorts';

export interface RenderFrameOptions {
  scenes: StoryboardScene[];
  timeSec: number;
  topicTitle: string;
  overlay: OverlayTemplate;
  includeBrandMark: boolean;
  captionWords?: CaptionWord[];
  brandLogoImg?: HTMLImageElement | null;
  /** Draw only captions, brand mark and progress on a transparent frame, to lay over generated video. */
  overlayOnly?: boolean;
}

/**
 * Draws text with the current font, shrinking it (down to 55%) until it fits maxWidth. Topic labels come
 * from the storyboard, so their length is not known when the template is designed.
 */
function fillFitted(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number) {
  ctx.save();
  const match = /(\d+(?:\.\d+)?)px/.exec(String(ctx.font));
  if (match) {
    const base = Number(match[1]);
    let size = base;
    while (size > base * 0.55 && ctx.measureText(text).width > maxWidth) {
      size -= 2;
      ctx.font = String(ctx.font).replace(/\d+(?:\.\d+)?px/, `${size}px`);
    }
  }
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** A figure value (amount, rate, count): the only text the first-proof-figure check counts. */
function fillProof(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number) {
  withTextRole(ctx, 'proof', () => fillFitted(ctx, text, x, y, maxWidth));
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

function findActiveScene(scenes: StoryboardScene[], timeSec: number): {
  scene: StoryboardScene;
  progress: number;
} | null {
  if (!scenes.length) return null;
  for (const s of scenes) {
    if (timeSec >= s.startSec && timeSec <= s.endSec) {
      const span = Math.max(s.endSec - s.startSec, 0.1);
      return { scene: s, progress: Math.max(0, Math.min(1, (timeSec - s.startSec) / span)) };
    }
  }
  const last = scenes[scenes.length - 1];
  return { scene: last, progress: 1 };
}

function drawSceneGraphic(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  progress: number,
  timeSec: number,
) {
  const e = easeOutCubic(Math.min(1, progress * 1.45));
  // resolveSceneTemplate guarantees each figure template's required labels are present.
  const labels = scene.graphicLabels ?? {};

  ctx.save();
  switch (resolveSceneTemplate(scene)) {
    case 'reveal-card': {
      // Headline card with a spinning dial
      drawRoundedRect(ctx, 180, 320, 720, 210, 28);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 28px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      fillFitted(ctx, labels.label ?? '', 540, 382, 640);

      ctx.fillStyle = '#00F5A0';
      ctx.font = '700 84px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
      fillProof(ctx, labels.value ?? '', 540, 480, 640);

      // Down arrow
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(540, 548);
      ctx.lineTo(540, 610);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(522, 594);
      ctx.lineTo(540, 616);
      ctx.lineTo(558, 594);
      ctx.stroke();

      // Dial
      const cx = 540;
      const cy = 760;
      const r = 110 + e * 18;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(timeSec * 0.85);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 245, 160, 0.12)';
      ctx.fill();
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 10;
      ctx.stroke();

      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(22, 0);
        ctx.lineTo(r - 18, 0);
        ctx.strokeStyle = '#00F5A0';
        ctx.lineWidth = 8;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fillStyle = '#0E1117';
      ctx.fill();
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 54px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
      ctx.textAlign = 'center';
      if (labels.footer) fillFitted(ctx, labels.footer, 540, 930, 800);
      break;
    }

    case 'stacked-comparison': {
      // Top-and-bottom stacked comparison bars (verification gate refined layout)
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 28px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      fillFitted(ctx, labels.label ?? '', 150, 380, 780);

      // Comparison bar 1
      drawRoundedRect(ctx, 150, 405, 780, 128, 20);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 3;
      ctx.stroke();

      const slice1W = 54 * e;
      drawRoundedRect(ctx, 150 + 780 - slice1W, 405, slice1W, 128, 12);
      ctx.fillStyle = '#64748B';
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 48px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      fillProof(ctx, labels.value ?? '', 500, 485, 600);

      ctx.fillStyle = '#CBD5E1';
      ctx.font = '600 32px "DM Sans", "DejaVu Sans", sans-serif';
      fillProof(ctx, labels.note ?? '', 540, 585, 780);

      // Comparison bar 2
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 28px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      fillFitted(ctx, labels.compareLabel ?? '', 150, 675, 780);

      drawRoundedRect(ctx, 150, 700, 780, 128, 20);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,77,109,0.55)';
      ctx.lineWidth = 3;
      ctx.stroke();

      const slice2W = 148 * e;
      drawRoundedRect(ctx, 150 + 780 - slice2W, 700, slice2W, 128, 12);
      ctx.fillStyle = '#FF4D6D';
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 48px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      fillProof(ctx, labels.compareValue ?? '', 475, 780, 560);

      ctx.fillStyle = '#FF4D6D';
      ctx.font = '700 36px "DM Sans", "DejaVu Sans", sans-serif';
      fillProof(ctx, labels.compareNote ?? '', 540, 886, 780);
      break;
    }

    case 'four-parts': {
      // Block divided into four equal squares
      drawRoundedRect(ctx, 290, 330, 500, 120, 20);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 56px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      fillProof(ctx, labels.value ?? '', 540, 410, 440);

      // Coral alarm slash fading out as squares appear
      const alarmAlpha = Math.max(0.15, 1 - progress * 1.1);
      ctx.strokeStyle = `rgba(255, 77, 109, ${alarmAlpha})`;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(760, 315);
      ctx.lineTo(835, 395);
      ctx.stroke();

      // Four equal pieces
      const sqW = 165;
      const gap = 24;
      const startX = 540 - (sqW * 4 + gap * 3) / 2;
      for (let i = 0; i < 4; i++) {
        const localE = easeOutCubic(Math.max(0, Math.min(1, progress * 2.2 - i * 0.16)));
        const y = 520 + (1 - localE) * 50;
        ctx.globalAlpha = localE;
        drawRoundedRect(ctx, startX + i * (sqW + gap), y, sqW, 118, 16);
        ctx.fillStyle = '#00F5A0';
        ctx.fill();

        ctx.fillStyle = '#0E1117';
        ctx.font = '700 42px "JetBrains Mono", "DejaVu Sans Mono", monospace';
        fillProof(ctx, labels.unit ?? '', startX + i * (sqW + gap) + sqW / 2, y + 74, sqW - 16);
      }
      ctx.globalAlpha = 1;

      // Reassemble the four pieces as a square.
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 5;
      for (let i = 0; i < 4; i++) {
        drawRoundedRect(ctx, 448 + (i % 2) * 96, 684 + Math.floor(i / 2) * 96, 84, 84, 10);
        ctx.stroke();
      }

      ctx.fillStyle = '#00F5A0';
      ctx.font = '700 40px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      if (labels.footer) fillFitted(ctx, labels.footer, 540, 938, 800);
      break;
    }

    case 'calendar-highlight': {
      // Highlight the final tile in a two-by-two grid
      const positions = [
        [235, 340],
        [565, 340],
        [235, 515],
        [565, 515],
      ];
      positions.forEach(([x, y], idx) => {
        const highlighted = idx === 3 && progress > 0.25;
        drawRoundedRect(ctx, x, y, 280, 145, 20);
        ctx.fillStyle = highlighted ? '#FF4D6D' : '#151B26';
        ctx.fill();
        ctx.strokeStyle = highlighted ? '#FF4D6D' : '#00F5A0';
        ctx.lineWidth = 4;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        if (highlighted) {
          ctx.font = '700 38px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
          const [first, ...rest] = (labels.note ?? '').split(/\s+/);
          if (rest.length) {
            fillProof(ctx, first, x + 140, y + 66, 250);
            fillProof(ctx, rest.join(' '), x + 140, y + 114, 250);
          } else {
            fillProof(ctx, first, x + 140, y + 90, 250);
          }
        } else {
          ctx.font = '700 48px "JetBrains Mono", "DejaVu Sans Mono", monospace';
          fillProof(ctx, labels.unit ?? '', x + 140, y + 90, 250);
        }
      });

      // Progress markers
      drawRoundedRect(ctx, 290, 720, 500, 110, 20);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 3;
      ctx.stroke();

      for (let i = 0; i < 3; i++) {
        const cx = 420 + i * 120;
        const bounce = Math.sin(timeSec * 5 + i) * 10;
        ctx.beginPath();
        ctx.arc(cx, 880 + bounce, 34, 0, Math.PI * 2);
        ctx.fillStyle = '#00F5A0';
        ctx.fill();
        ctx.fillStyle = '#0E1117';
        ctx.font = '700 36px "JetBrains Mono", "DejaVu Sans Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), cx, 893 + bounce);
      }
      break;
    }

    case 'replay-loop': {
      // Zoom replay button + hovering cursor + loop arrow
      drawRoundedRect(ctx, 180, 340, 720, 420, 32);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 28px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'left';
      if (labels.label) fillFitted(ctx, labels.label, 235, 410, 380);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#FFFFFF';
      if (labels.note) fillProof(ctx, labels.note, 845, 410, 240);

      // Pulsing mint button
      const pulse = 1 + Math.sin(timeSec * 6) * 0.025;
      ctx.save();
      ctx.translate(540, 595);
      ctx.scale(pulse, pulse);
      drawRoundedRect(ctx, -250, -68, 500, 136, 68);
      ctx.fillStyle = '#00F5A0';
      ctx.fill();
      ctx.fillStyle = '#0E1117';
      ctx.font = '700 54px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
      ctx.textAlign = 'center';
      fillProof(ctx, labels.value ?? '', 0, 20, 440);
      ctx.restore();

      // Cursor hovering over button
      const curX = 685 + Math.sin(timeSec * 3) * 10;
      const curY = 625 + Math.cos(timeSec * 3) * 8;
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#0E1117';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(curX, curY);
      ctx.lineTo(curX, curY + 72);
      ctx.lineTo(curX + 20, curY + 54);
      ctx.lineTo(curX + 52, curY + 54);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Seamless loop indicator
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 28px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      fillFitted(ctx, labels.footer || '↻  LOOPS TO FRAME 1', 540, 860, 760);
      break;
    }

    case 'growth-curve': {
      // Exponential mint curve vs flat coral baseline
      drawRoundedRect(ctx, 140, 340, 800, 540, 26);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Grid lines
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        const y = 440 + i * 110;
        ctx.beginPath();
        ctx.moveTo(190, y);
        ctx.lineTo(890, y);
        ctx.stroke();
      }

      // Flat coral line
      ctx.strokeStyle = '#FF4D6D';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(200, 770);
      ctx.lineTo(200 + 680 * e, 745);
      ctx.stroke();

      // Mint exponential curve
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 10;
      ctx.beginPath();
      const steps = 40;
      for (let i = 0; i <= steps; i++) {
        const frac = (i / steps) * e;
        const x = 200 + frac * 680;
        const y = 780 - Math.pow(frac, 2.35) * 380;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.fillStyle = '#00F5A0';
      ctx.font = '700 40px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
      ctx.textAlign = 'left';
      fillFitted(ctx, labels.label || 'GROWTH OVER TIME', 200, 420, 700);
      break;
    }

    case 'split-comparison': {
      // Clean two-row comparison card
      drawRoundedRect(ctx, 150, 355, 780, 220, 24);
      ctx.fillStyle = 'rgba(0,245,160,0.09)';
      ctx.fill();
      ctx.strokeStyle = '#00F5A0';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#00F5A0';
      ctx.font = '700 34px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'left';
      fillFitted(ctx, labels.label || '01 · BEFORE', 200, 435, 680);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 42px "DM Sans", "DejaVu Sans", sans-serif';
      ctx.fillText(scene.kineticText.split('/')[0]?.trim() || 'FIRST VIEW', 200, 515);

      drawRoundedRect(ctx, 150, 625, 780, 220, 24);
      ctx.fillStyle = 'rgba(255,77,109,0.09)';
      ctx.fill();
      ctx.strokeStyle = '#FF4D6D';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#FF4D6D';
      ctx.font = '700 34px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      fillFitted(ctx, labels.compareLabel || '02 · AFTER', 200, 705, 680);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 42px "DM Sans", "DejaVu Sans", sans-serif';
      ctx.fillText(scene.kineticText.split('/')[1]?.trim() || 'SECOND VIEW', 200, 785);
      break;
    }

    case 'metric-callout':
    default: {
      // Bold metric spotlight card
      drawRoundedRect(ctx, 160, 360, 760, 470, 30);
      ctx.fillStyle = '#151B26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,245,160,0.45)';
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = '#00F5A0';
      ctx.font = '700 32px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`SCENE ${String(scene.sceneNumber).padStart(2, '0')}`, 540, 445);

      // Wrap kineticText cleanly inside the card
      const words = scene.kineticText.split(/\s+/);
      const lines: string[] = [];
      let cur = '';
      for (const w of words) {
        const next = cur ? `${cur} ${w}` : w;
        if (next.length > 18 && cur) {
          lines.push(cur);
          cur = w;
        } else {
          cur = next;
        }
      }
      if (cur) lines.push(cur);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 62px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
      lines.slice(0, 3).forEach((line, idx) => {
        ctx.fillText(line, 540, 565 + idx * 78);
      });
      break;
    }
  }
  ctx.restore();
}

interface CachedPages { key: string; pages: PagedCaption[] }
/** Pages per word list (or per scene, without word times): paging measures every line, so it must not run per frame. */
const pageCache = new WeakMap<object, CachedPages>();

function cachedPages(
  ctx: CanvasRenderingContext2D,
  owner: object,
  ownerKey: string,
  words: () => readonly CaptionWord[],
  durationSec: number,
): PagedCaption[] {
  ctx.font = captionFont(CAPTION_DESIGN_PX);
  const measure = (text: string) => ctx.measureText(text).width;
  // The probe width changes when the brand font finishes loading in the browser, which can move page breaks.
  const key = `${durationSec}|${measure('Captions 0123')}|${ownerKey}`;
  const cached = pageCache.get(owner);
  if (cached?.key === key) return cached.pages;
  const pages = pageCaptions(words(), { measure, maxWidth: CAPTION_MAX_WIDTH, durationSec });
  pageCache.set(owner, { key, pages });
  return pages;
}

/** Narration spread evenly over its scene, for previews and renders that have no word times. */
function untimedWords(scene: StoryboardScene, spanSec: number): CaptionWord[] {
  const tokens = scene.voiceover.trim().split(/\s+/).filter(Boolean);
  return tokens.map((text, i) => ({ text, start: (i / tokens.length) * spanSec, end: ((i + 1) / tokens.length) * spanSec }));
}

/** Sets the largest whole-pixel caption font at which the line fits the band. */
function fitCaptionFont(ctx: CanvasRenderingContext2D, line: string, minPx: number) {
  let px = CAPTION_DESIGN_PX;
  ctx.font = captionFont(px);
  while (px > minPx && ctx.measureText(line).width > CAPTION_MAX_WIDTH) {
    px -= 1;
    ctx.font = captionFont(px);
  }
}

/** The page's words per line. The pager returns line text only, so the first line's words are counted back. */
function wordsByLine(page: PagedCaption): CaptionWord[][] {
  if (page.lines.length < 2) return [page.words];
  let count = 1;
  while (count < page.words.length && page.words.slice(0, count).map((word) => word.text).join(' ') !== page.lines[0]) count += 1;
  return [page.words.slice(0, count), page.words.slice(count)];
}

function drawBurnedCaptions(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  progress: number,
  timeSec: number,
  durationSec: number,
  captionWords?: CaptionWord[],
) {
  let page: PagedCaption | null;
  let spoken: CaptionWord | undefined;
  if (captionWords) {
    page = captionPageAt(cachedPages(ctx, captionWords, '', () => captionWords, durationSec), timeSec);
    spoken = page?.words.find((word) => timeSec >= word.start && timeSec < word.end + SPOKEN_HOLD_SEC);
  } else {
    const spanSec = Math.max(scene.endSec - scene.startSec, 0.1);
    const at = progress * spanSec;
    const pages = cachedPages(ctx, scene, scene.voiceover, () => untimedWords(scene, spanSec), spanSec);
    // A page's end is exclusive, but the scene's last frame still shows its last page.
    page = captionPageAt(pages, at) ?? pages[pages.length - 1] ?? null;
    spoken = page?.words.find((word) => at < word.end) ?? page?.words[page.words.length - 1];
  }
  if (!page) return;
  const lines = wordsByLine(page);

  const highlightSet = new Set(scene.highlightWords.map((w) => w.toUpperCase().replace(/[^A-Z0-9%$]/g, '')));

  // Subtle dark scrim band with breathing room above the kicker; wider than the widest line, inside x 90-990
  drawRoundedRect(ctx, 96, 972, 888, lines.length === 2 ? 182 : 112, 22);
  ctx.fillStyle = 'rgba(14, 17, 23, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  lines.forEach((lineWords, lineIdx) => {
    const texts = lineWords.map((word) => word.text);
    const line = texts.join(' ');
    // Only a lone word too wide at the smallest size may go below it: leaving the band would be worse.
    fitCaptionFont(ctx, line, page.overflow ? 1 : CAPTION_MIN_PX);
    const left = 540 - ctx.measureText(line).width / 2;
    const y = lines.length === 2 ? 1027 + lineIdx * 72 : 1028;

    lineWords.forEach((word, wIdx) => {
      const normalized = word.text.toUpperCase().replace(/[^A-Z0-9%$]/g, '');
      const isPower = highlightSet.has(normalized);

      if (isPower && /STOP|RISK|WARNING|LESS|LOSE|DANGER/i.test(normalized)) {
        ctx.fillStyle = '#FF4D6D';
      } else if (isPower || word === spoken) {
        ctx.fillStyle = '#00F5A0';
      } else {
        ctx.fillStyle = '#FFFFFF';
      }

      const before = wIdx === 0 ? 0 : ctx.measureText(`${texts.slice(0, wIdx).join(' ')} `).width;
      withTextRole(ctx, 'caption', () => ctx.fillText(word.text, left + before, y));
    });
  });
}

function drawSafeZoneOverlay(ctx: CanvasRenderingContext2D, overlay: OverlayTemplate) {
  if (overlay === 'none') return;

  ctx.save();
  // Shaded unsafe zones: top 270px, bottom 670px (1250-1920), left 90px, right 90px
  ctx.fillStyle = 'rgba(255, 77, 109, 0.16)';
  ctx.fillRect(0, 0, 1080, 270);
  ctx.fillRect(0, 1250, 1080, 670);
  ctx.fillRect(0, 270, 90, 980);
  ctx.fillRect(990, 270, 90, 980);

  // Dashed safe zone boundary x90-990, y270-1250
  ctx.strokeStyle = '#00F5A0';
  ctx.lineWidth = 4;
  ctx.setLineDash([14, 10]);
  ctx.strokeRect(90, 270, 900, 980);
  ctx.setLineDash([]);

  // Caption band guide y950-1250
  ctx.strokeStyle = 'rgba(0, 245, 160, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(90, 950, 900, 300);

  ctx.fillStyle = '#00F5A0';
  ctx.font = '600 22px "JetBrains Mono", "DejaVu Sans Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('SAFE ZONE  x90–990 · y270–1250', 540, 248);
  ctx.fillText('CAPTION BAND  y950–1250', 540, 934);

  if (overlay !== 'safezone') {
    const label =
      overlay === 'tiktok' ? 'TIKTOK UI' : overlay === 'reels' ? 'IG REELS UI' : 'YT SHORTS UI';

    // Top platform header mockup
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '600 28px "DM Sans", "DejaVu Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      overlay === 'tiktok'
        ? 'Following   |   For You'
        : overlay === 'reels'
          ? 'Reels'
          : 'Shorts',
      540,
      140,
    );

    // Right action-button rail mockup (x > 990)
    const icons = overlay === 'tiktok' ? ['♥', '💬', '🔖', '↗'] : ['♥', '💬', '↗', '⋯'];
    icons.forEach((glyph, idx) => {
      const cy = 1120 + idx * 145;
      ctx.beginPath();
      ctx.arc(1020, cy, 34, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 30px "DejaVu Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(glyph, 1020, cy + 10);
    });

    // Bottom caption & audio bar area (y > 1250)
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '700 32px "DM Sans", "DejaVu Sans", sans-serif';
    ctx.fillText(`@mustangmation  ·  ${label}`, 90, 1580);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '400 28px "DM Sans", "DejaVu Sans", sans-serif';
    ctx.fillText('Caption & platform controls occupy bottom 670 px...', 90, 1630);
    ctx.fillText('♫ Original Audio — MustangMation Studio', 90, 1685);
  }
  ctx.restore();
}

export function renderVideoFrame(
  ctx: CanvasRenderingContext2D,
  options: RenderFrameOptions,
) {
  const { scenes, timeSec, overlay, includeBrandMark, brandLogoImg } = options;

  // Always draw in canonical 1080x1920 virtual space scaled to canvas dimensions
  ctx.save();
  const scaleX = ctx.canvas.width / 1080;
  const scaleY = ctx.canvas.height / 1920;
  ctx.scale(scaleX, scaleY);

  // Deep Charcoal background (#0E1117) with ultra-subtle radial ambient depth
  if (options.overlayOnly) {
    ctx.clearRect(0, 0, 1080, 1920);
  } else {
    ctx.fillStyle = '#0E1117';
    ctx.fillRect(0, 0, 1080, 1920);

    const grad = ctx.createRadialGradient(540, 680, 60, 540, 680, 760);
    grad.addColorStop(0, 'rgba(0, 245, 160, 0.05)');
    grad.addColorStop(1, 'rgba(14, 17, 23, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1920);
  }

  const totalDur = Math.max(scenes.reduce((m, s) => Math.max(m, s.endSec), 1), 1);
  const active = findActiveScene(scenes, timeSec);
  if (active) {
    if (!options.overlayOnly) drawSceneGraphic(ctx, active.scene, active.progress, timeSec);
    drawBurnedCaptions(ctx, active.scene, active.progress, timeSec, totalDur, options.captionWords);

    // Subtle kinetic kicker below captions (centered cleanly inside y950-1250 band)
    if (!options.overlayOnly) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
      ctx.font = '600 26px "JetBrains Mono", "DejaVu Sans Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(active.scene.kineticText.slice(0, 42), 540, 1206);
    }
  }

  // Optional own-brand mark (Instagram allows your own logo; never other apps' logos)
  if (includeBrandMark && brandLogoImg && brandLogoImg.complete && brandLogoImg.naturalWidth > 0) {
    ctx.save();
    ctx.globalAlpha = 0.88;
    ctx.beginPath();
    ctx.arc(146, 314, 34, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(brandLogoImg, 112, 280, 68, 68);
    ctx.restore();
  }

  // Progress hairline inside top safe band
  const pct = Math.max(0, Math.min(1, timeSec / totalDur));
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(110, 274, 860, 4);
  ctx.fillStyle = '#00F5A0';
  ctx.fillRect(110, 274, 860 * pct, 4);

  drawSafeZoneOverlay(ctx, overlay);
  ctx.restore();
}
