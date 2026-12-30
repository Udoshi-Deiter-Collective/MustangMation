import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import { catalog, fromDirection } from '../campaign/catalog';
import {
  FORMATS,
  campaignSchema,
  KINDS,
  cropFor,
  cropPatch,
  formats,
  mediaUrl,
  setLocalCrop,
  timeline,
} from '../campaign/model';
import { paint, type Layers, type Visual } from '../campaign/paint';

test('every industry has its own working image and the complete story fits all placements', async () => {
  assert.equal(new Set(catalog.map((item) => item.image)).size, catalog.length);
  assert.deepEqual(registerBrandFonts().missing, []);
  const surface = createCanvas(150, 150);
  const ctx = surface.getContext('2d') as unknown as CanvasRenderingContext2D;
  const issues: string[] = [];
  for (const item of catalog) {
    const image = await loadImage(new URL('../../public' + mediaUrl(item.image), import.meta.url).pathname);
    assert.ok(image.width > 0 && image.height > 0, item.name);
    const layers: Layers = new Map([[item.image, image as unknown as Visual]]);
    for (const format of formats)
      for (const kind of KINDS) {
        const c = fromDirection(item, kind, format);
        campaignSchema.parse(c);
        for (const { start, length, index } of timeline(c)) {
          const errors = paint(ctx, c, layers, start + length / 2, { hold: true });
          for (const error of errors) issues.push(`${item.name} ${kind} ${format} ${index + 1}  ${error}`);
        }
      }
  }
  assert.deepEqual(issues, []);
});

test('the safe area changes every preview, including narrow banners, and never persists on a clean redraw', () => {
  for (const format of formats) {
    const { w, h } = FORMATS[format];
    const scale = Math.min(1, 640 / Math.max(w, h));
    const surface = createCanvas(Math.round(w * scale), Math.round(h * scale));
    const ctx = surface.getContext('2d') as unknown as CanvasRenderingContext2D;
    const design = fromDirection(catalog[0], 'still', format);
    const pixels = (guide = false) => {
      paint(ctx, design, new Map(), 0, { guide });
      return ctx.getImageData(0, 0, surface.width, surface.height).data;
    };
    const clean = pixels();
    assert.ok(pixels(true).some((channel, i) => clean[i] !== channel), format);
    assert.ok(pixels().every((channel, i) => clean[i] === channel), format);
  }
});

// Catch a starter headline landing on a bright sky, a face or a product mark.
// This samples the built-in artwork at a single moment in each layout.
test('starter lettering stays distinct from the picture on four common placements', async () => {
  assert.deepEqual(registerBrandFonts().missing, []);
  const channel = Array.from({ length: 256 }, (_, i) => {
    const x = i / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  const issues: string[] = [];
  const placements = (['feed', 'square', 'story', 'link'] as const).map((format) => {
    const { w, h } = FORMATS[format];
    const surface = createCanvas(Math.round(w / 3), Math.round(h / 3));
    const ctx = surface.getContext('2d') as unknown as CanvasRenderingContext2D;
    const pixels = () => ctx.getImageData(0, 0, surface.width, surface.height).data;
    return { format, ctx, pixels };
  });
  for (const item of catalog) {
    const image = await loadImage(new URL('../../public' + mediaUrl(item.image), import.meta.url).pathname);
    const layers: Layers = new Map([[item.image, image as unknown as Visual]]);
    for (const { format, ctx, pixels } of placements) {
      const c = fromDirection(item, item.kind, format);
      paint(ctx, c, layers, 1.5, { layer: 'picture' });
      const photo = pixels();
      // Mark only the copy in the transparent layer, leaving the button alone.
      const mask = { ...c, brand: { ...c.brand, ink: '#ff00ff' } };
      paint(ctx, mask, layers, 1.5, { layer: 'titles' });
      const titles = pixels();
      let solid = 0;
      let low = 0;
      for (let i = 0; i < titles.length; i += 4) {
        if (titles[i] !== 255 || titles[i + 1] !== 0 || titles[i + 2] !== 255 || titles[i + 3] < 240) continue;
        const value = 0.2126 * channel[photo[i]] + 0.7152 * channel[photo[i + 1]] + 0.0722 * channel[photo[i + 2]];
        const contrast = c.brand.ink === '#ffffff' ? 1.05 / (value + 0.05) : (value + 0.05) / 0.05;
        solid++;
        if (contrast < 3) low++;
      }
      // A small highlight can cross a letter. Flag a washed-out region.
      if (!solid || low > 0.05 * solid) issues.push(`${item.name} · ${format} · ${low}/${solid} low contrast pixels`);
    }
  }
  assert.deepEqual(issues, []);
});

test('a local placement crop survives a campaign round trip and can return to the common framing', () => {
  const c = fromDirection(catalog[1]);
  const s = c.shots[0];
  const separate = { ...s, ...setLocalCrop(s, 'story', true) };
  const portrait = { ...separate, ...cropPatch(separate, 'story', { x: 0.25, y: 0.8, zoom: 2 }) };
  const saved = campaignSchema.parse({ ...c, shots: [portrait] }).shots[0];
  assert.deepEqual(cropFor(saved, 'story'), { x: 0.25, y: 0.8, zoom: 2, fit: 'fill' });
  assert.deepEqual(cropFor(saved, 'square'), cropFor(s, 'square'));
  const shared = { ...saved, ...cropPatch(saved, 'square', { fit: 'contain' }) };
  assert.equal(cropFor(shared, 'story').fit, 'fill');
  assert.equal(cropFor(shared, 'link').fit, 'contain');
  const again = { ...shared, ...setLocalCrop(shared, 'story', false) };
  assert.deepEqual(cropFor(again, 'story'), cropFor(again, 'square'));
  assert.equal(again.crops, undefined);
  assert.ok(!campaignSchema.safeParse({ ...c, shots: [{ ...s, crops: { unknown: cropFor(s, 'square') } }] }).success);
});
