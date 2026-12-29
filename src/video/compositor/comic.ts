/** The comic style's scene wipe and sound-effect burst. */
import { FACES } from '../brand';
import type { MasterInput } from '../props';
import { drawLine, setFace, type Ctx } from './face';

const YELLOW = '#ffe536';
const RED = '#ff3928';
const WIPE_SEC = 0.23;
const BURST = { w: 410, h: 215, top: 485, border: 14 } as const;
const SLANT = Math.tan((12 * Math.PI) / 180);

function drawWipe(ctx: Ctx, ageSec: number): void {
  const [left, top, width, height, border] = [ageSec * 8200 - 400, -288, 216, 2496, 18];
  ctx.save();
  ctx.translate(left + width / 2, top + height / 2);
  ctx.transform(1, 0, Math.tan((-14 * Math.PI) / 180), 1, 0, 0);
  ctx.fillStyle = 'black';
  ctx.fillRect(-width / 2, -height / 2, width, height);
  ctx.fillStyle = YELLOW;
  ctx.fillRect(-width / 2 + border, -height / 2, width - 2 * border, height);
  ctx.restore();
}

/** A 16-pointed star filling a box centred on the origin. */
function burstPath(ctx: Ctx, w: number, h: number): void {
  ctx.beginPath();
  for (let i = 0; i < 32; i += 1) {
    const radius = i % 2 ? 0.34 : 0.5;
    const angle = (i * Math.PI) / 16;
    ctx.lineTo(radius * Math.cos(angle) * w, radius * Math.sin(angle) * h);
  }
  ctx.closePath();
}

function drawBurst(ctx: Ctx, word: string, left: number, ageSec: number): void {
  const scale = Math.min(1, ageSec * 10, (1 - ageSec) * 7) * (1 + 0.2 * Math.exp(-5 * ageSec) * Math.sin(ageSec * 18));
  if (scale <= 0) return;
  ctx.save();
  ctx.translate(left + BURST.w / 2, BURST.top + BURST.h / 2);
  ctx.rotate((-11 * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.save();
  ctx.translate(12, 18);
  ctx.fillStyle = 'black';
  burstPath(ctx, BURST.w, BURST.h);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = 'black';
  burstPath(ctx, BURST.w, BURST.h);
  ctx.fill();
  ctx.fillStyle = YELLOW;
  burstPath(ctx, BURST.w - 2 * BURST.border, BURST.h - 2 * BURST.border);
  ctx.fill();

  const size = Math.min(103, 520 / word.length);
  setFace(ctx, FACES.headline, size);
  ctx.transform(1, 0, -SLANT, 1, 0, 0);
  const x = -ctx.measureText(word).width / 2;
  // Capitals reach about 0.7 of the size, so this centres them.
  const baseline = size * 0.35;
  // The outline goes under the fill: this font's letters are overlapping strokes, whose seams would show on top.
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.fillStyle = 'white';
  ctx.strokeStyle = 'white';
  ctx.strokeText(word, x + 3, baseline + 5);
  drawLine(ctx, word, x + 3, baseline + 5);
  ctx.fillStyle = RED;
  ctx.strokeStyle = 'black';
  ctx.strokeText(word, x, baseline);
  drawLine(ctx, word, x, baseline);
  ctx.restore();
}

export function drawComic(ctx: Ctx, { scenes, timeline }: MasterInput, timeSec: number): void {
  if (!scenes.some((scene) => scene.comicEffect)) return;
  const index = timeline.scenes.findIndex((scene) => timeSec >= scene.startSec && timeSec < scene.endSec);
  if (index < 0) return;
  const age = timeSec - timeline.scenes[index]!.startSec;
  if (index > 0 && age < WIPE_SEC) return drawWipe(ctx, age);
  const word = scenes[index]?.comicEffect;
  // The opening burst waits for the title to leave.
  const burstAge = age - (index === 0 ? 2.6 : 0.45);
  if (word && burstAge >= 0 && burstAge < 1) drawBurst(ctx, word, index === 1 ? 135 : 540, burstAge);
}
