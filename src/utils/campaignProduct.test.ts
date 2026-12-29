import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  assetUsesValid,
  campaignSchema,
  emptyCampaign,
  formats,
  FORMATS,
  LAYOUTS,
  PACKSHOT_SAMPLE,
  projectAssets,
} from '../campaign/model';
import {
  isolateProduct,
  newProduct,
  photoArea,
  positionProduct,
  productPose,
  productTransform,
} from '../campaign/product';
import { paint, type Visual } from '../campaign/paint';
import { keyBackground } from '../campaign/Cutout';

test('a product requires an owned image and references the same bytes once across scenes', () => {
  const c = emptyCampaign();
  const id = crypto.randomUUID();
  c.shots[0].productLayer = newProduct(id);
  c.shots.push({ ...c.shots[0] });
  assert.deepEqual(projectAssets(c), [id]);
  assert.equal(assetUsesValid(c, []), false);
  assert.equal(assetUsesValid(c, [{ id, mime: 'video/mp4' }]), false);
  assert.equal(assetUsesValid(c, [{ id, mime: 'image/png' }]), true);
  assert.equal(campaignSchema.safeParse(c).success, true);
  c.shots[1].productLayer = { ...newProduct(id), size: 2 };
  assert.equal(campaignSchema.safeParse(c).success, false);
});
test('position adapts to the background area, keeps adjustments per size and supports relinking', () => {
  const c = emptyCampaign();
  const shot = c.shots[0];
  const layer = newProduct(PACKSHOT_SAMPLE);
  shot.productLayer = layer;
  for (const layout of LAYOUTS)
    for (const format of formats)
      for (const headline of ['Buy', 'تسوّق']) {
        c.format = format;
        c.layout = layout;
        shot.headline = headline;
        const area = photoArea(c, shot);
        const { x, y, edge } = productTransform(c, shot, 0);
        const { w, h } = FORMATS[format];
        assert.ok(x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h && edge > 0);
        assert.ok(area.x + area.w <= w + 0.01 && area.y + area.h <= h + 0.01);
      }
  c.format = 'story';
  c.layout = 'Split';
  assert.equal(productPose(c, shot).x, 0.5);
  shot.productLayer = positionProduct(isolateProduct(layer, c.format, true), c.format, { x: 0.1, angle: -15 });
  assert.equal(productPose(c, shot).x, 0.1);
  assert.equal(productPose({ ...c, format: 'square' }, shot).x, 0.5);
  shot.productLayer = isolateProduct(shot.productLayer, c.format, false);
  assert.equal(productPose(c, shot).angle, 0);
  assert.equal(projectAssets(c).length, 0);
  shot.productLayer = { ...layer, motion: 'Sway' };
  assert.notEqual(productTransform(c, shot, 0).angle, productTransform(c, shot, 0.25).angle);
  assert.ok(Math.abs(productTransform(c, shot, 1).angle) < 1e-8);
});
test('setting effects never recolor a product and clean-photo exports retain it', async () => {
  const surface = createCanvas(1200, 1200);
  const canvas = surface.getContext('2d');
  const ctx = canvas as unknown as CanvasRenderingContext2D;
  const img = await loadImage('public/campaign/zest-can.webp');
  const c = emptyCampaign();
  c.shots[0].productLayer = newProduct(PACKSHOT_SAMPLE);
  const s = c.shots[0];
  const layers = new Map([[PACKSHOT_SAMPLE, img as unknown as Visual]]);
  paint(ctx, c, layers, 0, { clean: true });
  const center = () => [...canvas.getImageData(600, 448, 1, 1).data];
  const red = center();
  assert.ok(red[0] > red[2] + 60);
  c.monochrome = true;
  s.exposure = -0.5;
  paint(ctx, c, layers, 0, { clean: true });
  assert.deepEqual(center(), red);
  paint(ctx, c, layers, 0);
  assert.ok(center()[0] > center()[2] + 60);
  const marked = center();
  c.monochrome = false;
  s.exposure = 0.4;
  paint(ctx, c, layers, 0);
  assert.deepEqual(center(), marked);
});
test('removing a white background preserves a white label surrounded by the product', () => {
  const data = new Uint8ClampedArray(5 * 5 * 4).fill(255);
  for (const i of [6, 7, 8, 11, 13, 16, 17, 18]) data[i * 4] = 0;
  keyBackground({ width: 5, height: 5, data } as ImageData, 40, 0);
  assert.equal(data[3], 0);
  assert.equal(data[12 * 4 + 3], 255);
  assert.equal(data[7 * 4 + 3], 255);
});
