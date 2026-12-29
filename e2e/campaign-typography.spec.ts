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
