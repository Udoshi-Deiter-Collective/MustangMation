import { FORMATS, type Campaign, type Format, type ProductLayer, type ProductPose, type Shot } from './model';
import { textDirection } from './typography';
import type { Layers } from './paint';

export type PhotoArea = { x: number; y: number; w: number; h: number };
export const newProduct = (asset: string): ProductLayer => ({ asset, shadow: 0.35, motion: 'Still' });

// Draw and drag use the same area. Text stays on its own side of a split,
// including for a right-to-left campaign and the narrowest display sizes.
export function photoArea(c: Campaign, shot: Shot): PhotoArea {
  const { w, h } = FORMATS[c.format];
  const rtl = textDirection(shot.headline + ' ' + shot.body) === 'rtl';
  if (w / h > 3) {
    const width = w * (w / h > 5 ? 0.2 : 0.24);
    return { x: rtl ? w - width : 0, y: 0, w: width, h };
  }
  if (c.layout === 'Split' || c.layout === 'Editorial') {
    const inset = c.layout === 'Editorial' ? 0.036 * Math.min(w, h) : 0;
    if (w >= h) return { x: (rtl ? 0 : w * 0.5) + inset, y: inset, w: w * 0.5 - 2 * inset, h: h - 2 * inset };
    return { x: inset, y: inset, w: w - 2 * inset, h: h * (h / w >= 1.7 && w >= 720 ? 0.39 : 0.5) - 2 * inset };
  }
  return { x: 0, y: 0, w, h };
}

export function productPose(c: Campaign, shot: Shot): Required<ProductPose> {
  const { w, h } = FORMATS[c.format];
  const rtl = textDirection(shot.headline + ' ' + shot.body) === 'rtl';
  const onLeft = c.align === 'right' || (c.align === 'auto' && rtl);
  const divided = w / h > 3 || c.layout === 'Split' || c.layout === 'Editorial';
  const wide = w >= h * 1.3;
  const center = c.layout === 'Center' || c.align === 'center';
  const tall = h / w >= 1.7 && w >= 720;
  const p = shot.productLayer;
  const pose = p?.placements?.[c.format] ?? p;
  return {
    x: pose?.x ?? (divided || !wide ? 0.5 : onLeft ? 0.21 : 0.79),
    y: pose?.y ?? (divided || wide ? 0.5 : tall ? 0.283 : center ? 0.255 : 0.367),
    size: pose?.size ?? (divided ? 0.82 : wide ? 0.69 : tall ? 0.5 : center ? 0.28 : 0.43),
    angle: pose?.angle ?? 0,
  };
}

export function positionProduct(layer: ProductLayer, format: Format, patch: ProductPose): ProductLayer {
  const local = layer.placements?.[format];
  return local
    ? { ...layer, placements: { ...layer.placements, [format]: { ...local, ...patch } } }
    : { ...layer, ...patch };
}
export function isolateProduct(layer: ProductLayer, format: Format, local: boolean): ProductLayer {
  const placements = { ...layer.placements };
  const { x, y, angle, size } = layer;
  if (local) placements[format] = { x, y, angle, size };
  else delete placements[format];
  return { ...layer, placements: Object.keys(placements).length ? placements : undefined };
}

export function productTransform(c: Campaign, shot: Shot, progress: number) {
  const pose = productPose(c, shot);
  const bounds = photoArea(c, shot);
  const motion = shot.productLayer?.motion;
  const eased = (1 - Math.cos(progress * Math.PI)) / 2;
  const cycle = Math.sin(2 * progress * Math.PI);
  const unit = Math.min(bounds.w, bounds.h);
  return {
    bounds,
    x: bounds.x + bounds.w * pose.x,
    y:
      bounds.y + bounds.h * pose.y - unit * (motion === 'Lift' ? 0.065 * eased : motion === 'Sway' ? 0.012 * cycle : 0),
    angle: ((pose.angle + (motion === 'Sway' ? 4 * cycle : 0)) * Math.PI) / 180,
    edge: unit * pose.size * (motion === 'Push in' ? 1 + 0.12 * eased : 1),
  };
}

export function drawProduct(ctx: CanvasRenderingContext2D, c: Campaign, shot: Shot, layers: Layers, progress: number) {
  const layer = shot.productLayer;
  if (!layer) return;
  const img = layers.get(layer.asset);
  if (!img) return;
  const w = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const h = 'naturalHeight' in img ? img.naturalHeight : img.height;
  if (!w || !h) return;
  const { x, y, edge, bounds, angle } = productTransform(c, shot, progress);
  const scale = edge / Math.max(w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(bounds.x, bounds.y, bounds.w, bounds.h);
  ctx.clip();
  if (layer.shadow) {
    // Canvas shadows use device pixels. Match the editor to the full resolution export.
    const pixels = edge * ctx.getTransform().a;
    ctx.shadowColor = 'rgba(0,0,0,' + layer.shadow + ')';
    ctx.shadowBlur = pixels * 0.048;
    ctx.shadowOffsetY = pixels * 0.038;
  }
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.drawImage(img, (-w * scale) / 2, (-h * scale) / 2, w * scale, h * scale);
  ctx.restore();
}
