export interface TextBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  px: number;
  font: string;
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
  const ctx = new Proxy(real, {
    get(target, prop) {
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
          });
          if (maxWidth === undefined) target.fillText(text, x, y);
          else target.fillText(text, x, y, maxWidth);
        };
      }
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
  return { ctx, boxes };
}
