import { expect, test } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { expectNoSeriousViolations } from './support/axe';
import { guideCamera } from './support/verioCapture';
import { signIn } from './support/studio';

test.use({ actionTimeout: 11000 });
test('product layer moves independently for a placement, animates and keeps its label over a monochrome scene', async ({
  page,
}, info) => {
  test.setTimeout(70000);
  const camera = guideCamera(page, info);
  await camera.prepare();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await page
    .getByLabel('Campaign brief')
    .fill(
      'Brand: Zest\nProduct: Sparkling blood orange\nHeadline: A splash of sun.\nOffer: Blood orange, ice cold.\nCTA: Find a store',
    );
  await page.getByLabel('Creative type').selectOption('video');
  await page.getByLabel('Canvas size').selectOption('wide');
  await button('Create ad').click();
  await button('Media').click();
  await button('Use Mediterranean coast').click();
  await button('Apply background to all scenes').click();
  await button('Apply background').click();
  await expect(page.getByText('Background copied to all scenes.')).toBeVisible();
  await button('Place a product over this background').click();
  await button('Try a sample').click();
  await page.getByLabel('Product motion').selectOption('Sway');
  await page.getByLabel('Rotation').press('ArrowRight');
  await expect(page.getByLabel('Rotation')).toHaveValue('1');
  await page.getByLabel('Adjust product only for Landscape').check();
  await expect(page.locator('.vc-canvas .vc-loading')).toHaveCount(0);
  const canvas = page.locator('.vc-canvas canvas');
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + bounds.width * 0.79;
  const y = bounds.y + bounds.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - bounds.width * 0.06, y - bounds.height * 0.05, { steps: 4 });
  await page.mouse.up();
  const slider = page.getByLabel('Product horizontal position');
  expect(Number(await slider.inputValue())).toBeCloseTo(0.73, 2);
  await page.getByLabel('Canvas size').selectOption('story');
  await expect(slider).toHaveValue('0.5');
  await page.getByLabel('Canvas size').selectOption('wide');
  expect(Number(await slider.inputValue())).toBeCloseTo(0.73, 2);
  await page.getByLabel('Adjust product only for Landscape').uncheck();
  await expect(slider).toHaveValue('0.79');
  await page.getByLabel('Rotation').fill('12');
  await button('Apply product to all scenes').click();
  await expect(page.getByText('Product copied to all scenes.')).toBeVisible();
  await page.getByRole('group', { name: 'Scene timeline' }).getByRole('button').nth(1).click();
  await expect(page.getByLabel('Product motion')).toHaveValue('Sway');
  await page.getByRole('group', { name: 'Scene timeline' }).getByRole('button').nth(0).click();
  await expectNoSeriousViolations(page, info, { label: 'product over setting' });
  await camera.take('18-product');
  await page.screenshot({ path: info.outputPath('product-editor.png') });
  await button('Change background').click();
  await page.getByLabel('Black and white backgrounds').check();
  await button('Export').click();
  await page.getByLabel('File format').selectOption('png');
  const wait = page.waitForEvent('download');
  await button('Download PNG').click();
  const file = info.outputPath('product.png');
  await (await wait).saveAs(file);
  const img = await loadImage(file);
  expect([img.width, img.height]).toEqual([1920, 1080]);
  const ctx = createCanvas(1920, 1080).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixels = ctx.getImageData(1420, 440, 200, 200).data;
  let orange = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 160 && pixels[i] > pixels[i + 2] + 100) orange++;
  expect(orange).toBeGreaterThan(8000);
  await page.keyboard.press('Escape');
  await button('Product').click();
  await button('Remove product').click();
  await expect(button('Try a sample')).toBeVisible();
  await page.getByRole('group', { name: 'Scene timeline' }).getByRole('button').nth(1).click();
  await expect(button('Remove product')).toBeVisible();
});

test('a cutout becomes a separate, private product file and survives save and reload', async ({ page }, info) => {
  test.setTimeout(55000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await signIn(page, 'editor', { campaigns: true });
  await page.getByTitle('Use Fragrance launch template').click();
  await button('Product').click();
  const img = createCanvas(512, 512);
  const ctx = img.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = '#ff6911';
  ctx.fillRect(106, 16, 300, 480);
  ctx.fillStyle = 'white';
  ctx.fillRect(170, 130, 175, 155);
  await page.locator('input[type=file][aria-label="Upload product"]').setInputFiles({
    name: 'bottle.png',
    mimeType: 'image/png',
    buffer: img.toBuffer('image/png'),
  });
  await expect(button('Place bottle.png')).toHaveAttribute('aria-pressed', 'true');
  await button('Remove solid background').click();
  await button('Use cutout').click();
  const copy = button('Place cutout-bottle.png.png');
  await expect(copy).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Place bottle.png')).toHaveAttribute('aria-pressed', 'false');
  await expect(button('Version history · Saved')).toBeVisible();
  await page.reload();
  await button('Product').click();
  await expect(copy).toHaveAttribute('aria-pressed', 'true');
  await button('Export').click();
  await page.getByLabel('File format').selectOption('png');
  const file = page.waitForEvent('download');
  await button('Download PNG').click();
  const bytes = await readFile(await (await file).path());
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  const png = await loadImage(bytes);
  const thumb = createCanvas(1200, 1200).getContext('2d');
  thumb.drawImage(png, 0, 0);
  const label = thumb.getImageData(900, 560, 1, 1).data;
  expect([...label]).toEqual([255, 255, 255, 255]);
});
