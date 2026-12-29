import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import { catalog, fromDirection } from '../campaign/catalog';
import { formats, mediaUrl, timeline } from '../campaign/model';
import { paint, type Layers, type Visual } from '../campaign/paint';

test('every industry has its own working image and the complete story fits all placements', async () => {
  assert.equal(new Set(catalog.map(item => item.image)).size, catalog.length);
  assert.deepEqual(registerBrandFonts().missing, []);
  const surface = createCanvas(150, 150);
  const ctx = surface.getContext('2d') as unknown as CanvasRenderingContext2D;
  const issues: string[] = [];
  for (const item of catalog) {
    const image = await loadImage(new URL('../../public' + mediaUrl(item.image), import.meta.url).pathname);
    assert.ok(image.width > 0 && image.height > 0, item.name);
    const layers: Layers = new Map([[item.image, image as unknown as Visual]]);
    for (const format of formats) {
      const c = fromDirection(item, item.kind, format);
      for (const { start, length, index } of timeline(c)) {
        const errors = paint(ctx, c, layers, start + length / 2, { hold: true });
        for (const error of errors) issues.push(`${item.name} ${format} ${index + 1}  ${error}`);
      }
    }
  }
  assert.deepEqual(issues, []);
});
