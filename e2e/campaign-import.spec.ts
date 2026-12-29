import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';

test('adding a catalog row keeps prior winners and previews the impact of replacements', async ({ page }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button('Variants').click();
  const upload = async (label: string, csv: string) => {
    await button(label).click();
    await page
      .locator('input[type=file][aria-label="Choose CSV"]')
      .setInputFiles({ name: 'rows.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  };
  await upload('Import catalog CSV', 'key,headline\nParis,Le matin\nRome,Dopo la pioggia');
  await button('Import 2 rows').click();
  await upload(
    'Import results',
    'key,impressions,clicks,spend,conversions,revenue\nParis,250,21,10,1,45\nRome,200,17,16,2,120',
  );
  await button('Import 2 rows').click();
  await upload('Import catalog CSV', 'key,headline\nParis,Le matin\nMilan,Sera');
  await expect(page.getByText('1 new · 0 updated · 0 removed')).toBeVisible();
  await button('Import 2 rows').click();
  await upload('Import catalog CSV', 'key,headline\nPARIS,Nouvelle collection');
  const confirm = page.getByLabel('I have reviewed the rows and results to remove');
  await expect(page.getByText('Results to clear · Paris', { exact: true })).toBeVisible();
  await expect(button('Import 1 row')).toBeDisabled();
  await confirm.check();
  await expect(button('Import 1 row')).toBeEnabled();
  await page.getByLabel('Existing rows').selectOption('replace');
  await expect(page.getByText('Removed keys · Rome, Milan')).toBeVisible();
  await expect(confirm).not.toBeChecked();
  await page.getByLabel('Existing rows').selectOption('update');
  await expect(button('Import 1 row')).toBeDisabled();
  await expectNoSeriousViolations(page, info, { label: 'catalog impact' });
  await confirm.check();
  await button('Import 1 row').click();
  await expect(page.getByRole('combobox', { name: 'Preview', exact: true })).toHaveValue('Paris');
  await button('Compare creatives').click();
  await page.getByRole('combobox', { name: 'Order by' }).selectOption('Return on ad spend');
  const winner = page.locator('.vc-compare button').first();
  await expect(winner).toContainText('Rome');
  await expect(winner).toContainText('7.50×');
});
