import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { signIn } from './support/studio';

test.use({ actionTimeout: 14000 });

test('publishing a catalog variant opens a new, vertical, unapproved draft without sending the original', async ({
  page,
}, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const requests: string[] = [];
  await page.route(/\/api\/(?:publish\/|campaigns\/(?:encode|generate))/, (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await signIn(page, 'editor', { campaigns: true });
  await page.getByTitle('Use Fragrance launch template').click();
  await button('Variants').click();
  await button('Variant').click();
  await page.getByLabel('Variant headline').fill('Aria fresca');
  await page.getByLabel('Variant destination URL').fill('https://example.test/roma');
  await page.getByLabel('Locale').fill('it');
  await button('Publish').click();
  const modal = page.getByRole('dialog', { name: 'Publish this variant' });
  await expect(modal).toContainText('Aria fresca');
  await expect(modal).toContainText('https://example.test/roma');
  await expectNoSeriousViolations(page, info, { label: 'selected variant handoff' });
  await button('Use original instead').click();
  await expect(page.getByRole('dialog', { name: 'Prepare for publishing' })).toBeVisible();
  await expect(button('Make a vertical copy')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('V1');
  await button('Publish').click();
  await button('Create publishing draft').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Fragrance launch · V1 · 9:16');
  await expect(page.getByLabel('Creative type', { exact: true })).toHaveValue('video');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Aria fresca');
  await expect(page.getByLabel('Destination URL')).toHaveValue('https://example.test/roma');
  await expect(button('Version history · Saved')).toBeVisible();
  await button('Back to campaigns').click();
  await page.getByTitle('Open Fragrance launch', { exact: true }).first().click();
  await expect(page.getByLabel('Creative type', { exact: true })).toHaveValue('still');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).not.toHaveValue('Aria fresca');
  expect(requests).toEqual([]);
});
