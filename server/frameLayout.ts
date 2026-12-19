import { TEXT_ROLE, type TextRole } from '../src/utils/canvasRenderer';

export interface TextBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  px: number;
  font: string;
  /** Role the renderer declared for this draw; untagged draws are labels. Only 'proof' can be a proof figure. */
  role?: TextRole;
  /** globalAlpha at draw time: a figure faded to nothing is drawn but not visible. */
  alpha?: number;
}

export interface LayoutSample {
  timeSec: number;
  boxes: TextBox[];
}

/**
 * Wraps a real 2D context so every fillText is also recorded as a transformed bounding box.
 * Drawing is untouched: all other members are forwarded to the real context, so the pixels are
 * identical and file QA can later check the boxes against the encoded frames.
 */
export function recordTextBoxes(real: CanvasRenderingContext2D): { ctx: CanvasRenderingContext2D; boxes: TextBox[] } {
  const boxes: TextBox[] = [];
  // The renderer's role tag lives on the proxy only, so the real context is never touched.
  let role: TextRole | undefined;
  const ctx = new Proxy(real, {
    get(target, prop) {
      if (prop === TEXT_ROLE) return role;
      const value: unknown = Reflect.get(target, prop, target);
      if (prop === 'fillText') {
        return (text: string, x: number, y: number, maxWidth?: number) => {
          const metrics = target.measureText(text);
          const t = target.getTransform();
          const left = -metrics.actualBoundingBoxLeft;
          const right = metrics.actualBoundingBoxRight;
          const top = -metrics.actualBoundingBoxAscent;
          const bottom = metrics.actualBoundingBoxDescent;
          const points = [
            [left, top],
            [right, top],
            [left, bottom],
            [right, bottom],
          ].map(([dx, dy]) => [
            t.a * (x + dx) + t.c * (y + dy) + t.e,
            t.b * (x + dx) + t.d * (y + dy) + t.f,
          ]);
          const xs = points.map((point) => point[0]);
          const ys = points.map((point) => point[1]);
          const font = String(target.font);
          boxes.push({
            text,
            x0: Math.min(...xs),
            y0: Math.min(...ys),
            x1: Math.max(...xs),
            y1: Math.max(...ys),
            px: Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 0),
            font,
            role: role ?? 'label',
            alpha: Number(target.globalAlpha),
          });
          if (maxWidth === undefined) target.fillText(text, x, y);
          else target.fillText(text, x, y, maxWidth);
        };
      }
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    set(target, prop, value) {
      if (prop === TEXT_ROLE) {
        role = value as TextRole | undefined;
        return true;
      }
      return Reflect.set(target, prop, value, target);
    },
  });
  return { ctx, boxes };
}
