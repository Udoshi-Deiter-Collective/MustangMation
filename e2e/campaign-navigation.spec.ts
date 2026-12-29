import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';
import { createSampleCopyTopic, removeSampleCopyTopic } from './support/sampleTopic';
import { expectNoSeriousViolations } from './support/axe';

test('jump from campaigns to a specific production, across stages and back by keyboard', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(175_000);
  const code = await createSampleCopyTopic(browser, 'Maré summer');
  const search = page.getByRole('combobox', { name: 'Search Verio' });
  const result = page.getByRole('listbox', { name: 'Search results' }).getByRole('option', { selected: true });
  const open = async (query: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await expect(search).toBeFocused();
    await search.fill(query);
    await expect(result).toBeVisible();
  };
  const enter = async () => {
    await page.keyboard.press('Enter');
    await expect(search).toBeHidden();
  };
  try {
    await signIn(page, 'admin', { campaigns: true });
    await open('summer mare');
    await expect(result).toContainText('#' + code);
    await expect(result).toContainText('Storyboard');
    await enter();
    await expect(page).toHaveURL(/\/production$/);
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Maré summer');
    await expect(page.locator('#stage-heading')).toBeFocused();
    const trigger = page.getByRole('button', { name: 'Search Verio' });
    await trigger.click();
    await expect(search).toBeFocused();
    await search.fill('zz no such video');
    await expect(page.getByText('No matches.', { exact: false })).toBeVisible();
    await search.fill('#' + code);
    await expect(result).toContainText('Maré summer');
    await expectNoSeriousViolations(page, info, { label: 'production search' });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await open('Production queue');
    await enter();
    await expect(page.getByRole('searchbox', { name: 'Search topics' })).toBeVisible();
    await open('upload a finished video');
    await enter();
    const dialog = page.getByRole('dialog', { name: 'Upload a finished video' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(search).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await open('campaign');
    await expect(result).toContainText('Campaigns');
    await page.keyboard.press('ArrowDown');
    await expect(result).toContainText('Create a campaign');
    await page.keyboard.press('ArrowUp');
    await enter();
    await expect(page).toHaveURL(/\/studio#campaigns$/);
    await expect(page.getByRole('heading', { name: 'Campaigns', exact: true })).toBeVisible();
  } finally {
    await removeSampleCopyTopic(browser, code);
  }
});
