import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extractDocumentForParsing } from '../server/topicImportExtractor';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
test.use({ actionTimeout: 15000 });
async function proof(page: Page, info: TestInfo) {
  const file = Promise.race([
    page.waitForEvent('download', { timeout: 30000 }),
    page
      .getByRole('dialog')
      .getByRole('alert')
      .waitFor({ timeout: 30000 })
      .then(async () => {
        throw new Error(await page.getByRole('dialog').getByRole('alert').innerText());
      }),
  ]);
  await button(page, 'Download review PDF').click();
  const download = await file;
  const name = download.suggestedFilename();
  expect(name).toMatch(/-review\.pdf$/);
  const path = info.outputPath(name);
  await download.saveAs(path);
  const bytes = await readFile(path);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const doc = await extractDocumentForParsing(bytes, name);
  if (doc.kind !== 'pdf-text') throw new Error('Expected a proof with selectable text.');
  return { pages: doc.pageCount, text: JSON.stringify(doc.textChunks) };
}

test('a client review PDF includes just the selected variant across all twelve placements', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page, 'Review').click();
  await page.getByLabel('Private notes').fill('PRIVATE_NOTES_SENTINEL');
  await button(page, 'Design').click();
  await page.getByLabel('Required disclosure').fill('In selected stores.');
  await button(page, 'Variants').click();
  await button(page, 'Variant').click();
  await page.getByLabel('Variant headline').fill('Bois de rose');
  await page.getByLabel('Variant destination URL').fill('https://example.test/paris');
  await page.getByLabel('Locale').fill('fr');
  await button(page, 'Export variants').click();
  await button(page, 'All sizes').click();
  const { pages, text } = await proof(page, info);
  expect(pages).toBe(3);
  for (const item of ['Bois de rose', 'In selected stores.', 'example.test/paris', 'Ultra HD', 'Leaderboard', 'V1'])
    expect(text).toContain(item);
  expect(text).not.toContain('PRIVATE_NOTES_SENTINEL');
  expect(text).not.toContain('Original');
});
test('a motion proof contains each scene, timing and public script', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  await button(page, 'Export').click();
  const { pages, text } = await proof(page, info);
  expect(pages).toBe(1);
  for (const item of ['Scene 1', 'Scene 2', 'Scene 3', 'NARRATION', 'Find a store', '1920', '15.0'])
    expect(text).toContain(item);
});
