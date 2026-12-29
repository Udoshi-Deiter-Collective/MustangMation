import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadImage, createCanvas } from '@napi-rs/canvas';

test('Arabic split layout, direction overrides and unspaced caption exports', async ({ page }, info) => {
  test.setTimeout(60000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await page
    .getByLabel('Campaign brief')
    .fill(
      'Product: مقهى البحر\nBrand: الموج\nHeadline: نهار جديد\nOffer: استمتع بقهوتك على شاطئ البحر\nCTA: احجز الآن',
    );
  await page.getByLabel('Canvas size').selectOption('wide');
  await page.getByTitle('Use Sound in motion template').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('مقهى البحر');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveCSS('direction', 'rtl');
  await button('Media').click();
  await button('Use Mediterranean coast').click();
  await button('Design').click();
  await expect(button('Align auto')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.vc-canvas .vc-loading')).toHaveCount(0);
  await page.locator('.vc-canvas canvas').screenshot({ path: info.outputPath('rtl-wide.png') });
  await button('Export').click();
  await page.getByLabel('File format').selectOption('png');
  const download = page.waitForEvent('download');
  await button('Download PNG').click();
  const path = info.outputPath('arabic.png');
  await (await download).saveAs(path);
  const img = await loadImage(path);
  expect(img.width).toBe(1920);
  const ctx = createCanvas(1920, 1080).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
  expect(pixel(1910, 20)).toEqual(pixel(1910, 1050));
  expect(pixel(20, 20)).not.toEqual(pixel(20, 1050));
  await page.keyboard.press('Escape');
  await button('Align left').click();
  await expect(button('Align left')).toHaveAttribute('aria-pressed', 'true');
  await button('Audio').click();
  const text = '朝の光に包まれた小さな海辺で大切な人と過ごす特別な時間。のんびりとくつろげる海辺の宿をご案内します。';
  await page.getByLabel('Narration or transcript').fill(text);
  const subtitle = page.waitForEvent('download');
  await button('Download SRT').click();
  const srt = await readFile(await (await subtitle).path(), 'utf8');
  const cues = srt.split('\n').filter((line) => /[ぁ-ん一-龥]/u.test(line));
  expect(cues.length).toBeGreaterThan(2);
  expect(cues.join('')).toBe(text);
});

test('campaign canvas uses the same text width and line breaks as the exported PNG', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Canvas size').selectOption('rectangle');
  await page.getByRole('textbox', { name: 'Headline', exact: true }).fill('An evening to remember');
  await page.getByLabel('Supporting text').fill('Two fresh scents for spring.');
  const canvas = page.locator('.vc-canvas canvas');
  await expect(canvas).toHaveAttribute('width', '300');
  await expect(page.locator('.vc-canvas .vc-loading')).toHaveCount(0);
  // Chromium can inherit letter spacing from the editor even when the context
  // reports none. A real title changed lines at the 888 px production limit.
  const sizes = await canvas.evaluate(async (element: HTMLCanvasElement) => {
    const font = '700 92px "Bricolage Grotesque", "DejaVu Sans", sans-serif';
    await document.fonts.load(font);
    return [element, document.createElement('canvas')].map((surface) => {
      const ctx = surface.getContext('2d')!;
      ctx.save();
      ctx.font = font;
      ctx.textRendering = 'geometricPrecision';
      const width = ctx.measureText('MORE SPACE / LESS').width;
      ctx.restore();
      return width;
    });
  });
  const preview = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL().split(',')[1]);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('File format').selectOption('png');
  const received = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PNG', exact: true }).click();
  const path = info.outputPath('typeset.png');
  await (await received).saveAs(path);

  // The left column contains just the type and a solid background, so the
  // comparison is independent of any photograph resampling.
  const pixels = async (source: string | Buffer) => {
    const image = await loadImage(source);
    expect([image.width, image.height]).toEqual([300, 250]);
    const ctx = createCanvas(300, 250).getContext('2d');
    ctx.drawImage(image, 0, 0);
    return Buffer.from(ctx.getImageData(0, 0, 140, 250).data);
  };
  const proof = await pixels(Buffer.from(preview, 'base64'));
  const png = await pixels(path);
  expect.soft(sizes[0]).toBeCloseTo(sizes[1], 3);
  expect(sizes[0]).toBeGreaterThan(888);
  expect(proof.equals(png), 'The PNG changed the lettering or its antialiasing.').toBe(true);
});
