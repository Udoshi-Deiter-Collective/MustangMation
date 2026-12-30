import { expect, test } from '@playwright/test';
import { selectTopic013, signIn } from './support/studio';
import { createSampleCopyTopic, removeSampleCopyTopic } from './support/sampleTopic';
import { expectNoSeriousViolations } from './support/axe';

test('jump from campaigns to a specific production, across stages and back by keyboard', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(175_000);
  const code = await createSampleCopyTopic(browser, 'Maré summer');
  const search = page.getByRole('combobox', { name: 'Search Verio Forge' });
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
    await expect(page.locator('#stage-heading')).toContainText('Storyboard');
    const trigger = page.getByRole('button', { name: 'Search Verio Forge' });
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

test('an earlier search check cannot move the highlighted or clicked project past its review', async ({
  page,
  browser,
}) => {
  test.setTimeout(140000);
  const a = await createSampleCopyTopic(browser, 'Cove series dawn');
  const b = await createSampleCopyTopic(browser, 'Cove series sunset');
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await signIn(page);
    await selectTopic013(page);
    const pending = page.waitForRequest('**/api/topics/' + Number(a) + '/provenance');
    let attempts = 0;
    await page.route('**/api/topics/' + Number(a) + '/provenance', async (route) => {
      attempts++;
      if (attempts > 1) return route.continue();
      const data = await (await route.fetch()).json();
      await delayed;
      data.chain[0].state = 'approved';
      await route.fulfill({ json: data }).catch(() => undefined);
    });
    await page.keyboard.press('ControlOrMeta+k');
    const search = page.getByRole('combobox', { name: 'Search Verio Forge' });
    const selected = page.getByRole('option', { selected: true });
    await search.fill('Cove series dawn');
    await pending;
    await expect(selected).toContainText('Checking');
    await search.fill('Cove series sunset');
    await expect(selected).toContainText('#' + b);
    await expect(selected).toContainText('Storyboard');
    release();
    await search.fill('Cove series');
    await expect(selected).toContainText('#' + b);
    const dawn = page.getByRole('option', { name: /Cove series dawn/ });
    await expect(dawn).toHaveAttribute('aria-selected', 'false');
    await dawn.click();
    await expect(search).toBeHidden();
    await expect(page.locator('#stage-heading')).toContainText('#' + a);
    await expect(page.locator('#stage-heading')).toContainText('Storyboard');
    expect(attempts).toBeGreaterThanOrEqual(2);
  } finally {
    release();
    await removeSampleCopyTopic(browser, b);
    await removeSampleCopyTopic(browser, a);
  }
});
