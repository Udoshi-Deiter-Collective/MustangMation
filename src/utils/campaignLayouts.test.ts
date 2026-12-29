import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import { catalog, fromDirection } from '../campaign/catalog';
import {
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
