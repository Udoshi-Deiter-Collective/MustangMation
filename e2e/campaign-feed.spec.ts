import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { guideCamera } from './support/verioCapture';
import { signIn } from './support/studio';
import { parseRows } from '../src/campaign/batch';

test('a catalog drives scene-specific offers, product images, links and transcripts across a reload and export', async ({
  page,
}, info) => {
  test.setTimeout(80000);
  page.setDefaultTimeout(11000);
  const camera = guideCamera(page, info);
  await camera.prepare();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await signIn(page, 'editor', { campaigns: true });
  await page.getByTitle('Use Citrus splash template').click();
  await button('Media').click();
  await page
    .locator('input[type=file][aria-label="Upload visual"]')
    .setInputFiles(['public/campaign/coast.webp', 'public/campaign/zest-can.webp']);
  await expect(button('Use zest-can.webp')).toBeVisible();
  await button('Apply background to all scenes').click();
  await button('Apply background').click();
  await page.getByLabel('Canvas size').selectOption('wide');
  await button('Variants').click();
  await button('Import catalog CSV').click();
  const csv =
    'sku,scope,product,headline,body,cta,product_image,scene_2_headline,scene_3_headline,url,narration\n' +
    'jp,sequence,Orange,Orange days,On ice,Try one,zest-can.webp,Fruit and fizz,Find it in Tokyo,https://store.example/jp,Taste the orange.\n' +
    'ca,sequence,Orange,Les vacances,Sur glace,Essayer,zest-can.webp,Un fruit pétillant,En ville,https://store.example/ca,Une pause au soleil.';
  await page
    .locator('input[type=file][aria-label="Choose CSV"]')
    .setInputFiles({ name: 'creative-catalog.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('Full ad', { exact: true })).toHaveCount(2);
  const table = page.getByRole('region', { name: 'Catalog preview' });
  await button('Preview row jp').click();
  await expect(table.getByText('Find it in Tokyo')).toBeVisible();
  await expect(table.getByText('https://store.example/jp')).toBeVisible();
  await expect(table.locator('.vc-proof')).toHaveCount(3);
  await expectNoSeriousViolations(page, info, { label: 'mapped ad sequences' });
  if (camera.capture) {
    await expect(table.locator('.vc-loading')).toHaveCount(0);
    await table.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await camera.take('19-catalog');
  }
  await button('Close preview for row jp').click();
  await button('Import 2 rows').click();
  await expect(page.getByLabel('Adapt the full ad')).toBeChecked();
  await expect(page.getByLabel('Variant transcript')).toHaveValue('Taste the orange.');
  await expect(page.getByLabel('Product image for all scenes')).toHaveValue(/.+/);
  await page.getByLabel('Scene to customize').selectOption('3');
  await expect(page.getByLabel('Scene headline override')).toHaveValue('Find it in Tokyo');
  await page.getByLabel('Scene headline override').fill('Tokyo on ice');
  await expect(button('Version history · Saved')).toBeVisible();
  await page.reload();
  await button('Variants').click();
  await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('jp');
  await page.getByLabel('Scene to customize').selectOption('3');
  await expect(page.getByLabel('Scene headline override')).toHaveValue('Tokyo on ice');
  await expectNoSeriousViolations(page, info, { label: 'custom ad scene' });
  await button('Export variants').click();
  await page.getByLabel('File format').selectOption('png');
  await expect(page.getByText(/Scene 3 ·/).last()).toBeVisible();
  await button('Choose specific creatives').click();
  await button('Variants only').click();
  const download = page.waitForEvent('download');
  await button('Download ZIP').click();
  const filename = info.outputPath('catalog-ads.zip');
  await (await download).saveAs(filename);
  const zip = await JSZip.loadAsync(await readFile(filename));
  const rows = parseRows(await zip.file('manifest.csv')!.async('string'));
  expect(rows.map((row) => [row.key, row.headline, row.url, row.scene])).toEqual([
    ['jp', 'Tokyo on ice', 'https://store.example/jp', '3'],
    ['ca', 'En ville', 'https://store.example/ca', '3'],
  ]);
  expect(Object.keys(zip.files)).toHaveLength(3);
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('ca');
  await button('Make a separate campaign').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Citrus splash · ca');
  await button('Audio').click();
  await expect(page.getByLabel('Narration or transcript')).toHaveValue('Une pause au soleil.');
  await page.getByRole('group', { name: 'Scene timeline' }).getByRole('button').nth(1).click();
  await button('Copy').click();
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Un fruit pétillant');
  await button('Product').click();
  await expect(button('Place zest-can.webp')).toHaveAttribute('aria-pressed', 'true');
});
