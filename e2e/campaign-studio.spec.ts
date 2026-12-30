import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';

test.use({ actionTimeout: 20000 });

test('an approved vertical campaign with real local narration reaches only the chosen publisher destinations', async ({
  page,
}, info) => {
  test.setTimeout(180000);
  const calls: string[] = [];
  await page.route('**/api/settings/summary', async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, platformReadiness: { youtube: true, tiktok: true, instagram: true, facebook: true } },
    });
  });
  await page.route('**/api/publish/**', async (route) => {
    calls.push(route.request().url());
    await route.abort();
  });
  await signIn(page, 'editor', { campaigns: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByTitle('Use Citrus splash template').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Citrus splash');
  await button('Design').click();
  await page.getByLabel('Required disclosure').fill('At participating stores.');
  await button('Audio').click();
  await page
    .getByLabel('Narration or transcript')
    .fill('Bright by nature. Try Zest blood orange with a little fizz. Find a store today.');
  await button('Create local voiceover').click();
  await button('Fit video to voiceover').click({ timeout: 30000 });
  await button('Review').click();
  await button('Approve this version').click();
  await expect(page.getByRole('button', { name: 'Version history · Approved' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Version history · Approved' })).toBeVisible();
  await button('Publish').click();
  const dialog = page.getByRole('dialog', { name: 'Prepare for publishing' });
  await dialog.getByText('YouTube Shorts', { exact: true }).click();
  await dialog.getByText('Instagram Reels', { exact: true }).click();
  const encode = Promise.race([
    page.waitForResponse((r) => r.url().includes('/api/campaigns/encode?'), { timeout: 110000 }),
    dialog
      .getByRole('alert')
      .waitFor({ timeout: 110000 })
      .then(async () => {
        throw new Error(await dialog.getByRole('alert').innerText());
      }),
  ]);
  await button('Prepare for 2 channels').click();
  const result = await encode;
  expect(result.status()).toBe(200);
  const movie = await result.body();
  expect(movie.subarray(4, 8).toString()).toBe('ftyp');
  await writeFile(info.outputPath('approved-spot.mp4'), movie);
  await expect(page.getByRole('heading', { name: 'Choose destinations' })).toBeVisible({ timeout: 45000 });
  await expect(page.getByLabel('YouTube title')).toHaveValue('Citrus splash');
  await expect(page.getByLabel('Description for all destinations')).toHaveValue(/Find a store/);
  for (const channel of [/YouTube Shorts/, /Instagram Reels/])
    await expect(page.getByRole('checkbox', { name: channel })).toBeChecked();
  for (const channel of [/TikTok/, /Facebook Reels/])
    await expect(page.getByRole('checkbox', { name: channel })).not.toBeChecked();
  await expect(page.getByRole('button', { name: /Review & publish/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('campaign-publisher.png') });
  const review = page.getByRole('button', { name: /Review & publish/ });
  const checkpoint = page.getByTestId('publish-checkpoint-dialog');
  await page.getByRole('checkbox', { name: 'Customize each channel' }).check();
  await page.getByLabel('Instagram Reels caption', { exact: true }).fill('A sunny afternoon.');
  await expect(page.getByLabel('YouTube Shorts description', { exact: true })).toHaveValue(/Find a store/);
  await review.click();
  await expect(checkpoint.getByRole('alert')).toContainText('Restore the required wording for Instagram Reels');
  await expect(page.getByTestId('publish-checkpoint-confirm')).toBeDisabled();
  await page.keyboard.press('Escape');
  await button('Restore required wording').click();
  await review.click();
  await checkpoint.getByText('Instagram Reels · Preview post').click();
  await expect(checkpoint.getByText(/A sunny afternoon/)).toBeVisible();
  await expect(checkpoint.getByText(/A sunny afternoon/)).toContainText('At participating stores.');
  await expect(checkpoint.getByRole('alert')).toHaveCount(0);
  const approve = checkpoint.getByRole('checkbox');
  await expect(approve).not.toBeChecked();
  await approve.check();
  await expect(page.getByTestId('publish-checkpoint-confirm')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(checkpoint).toHaveCount(0);
  await review.click();
  await expect(checkpoint.getByRole('checkbox')).not.toBeChecked();
  await page.keyboard.press('Escape');
  const customize = page.getByRole('checkbox', { name: 'Customize each channel' });
  await customize.click();
  await button('Keep separate').click();
  await expect(page.getByLabel('YouTube Shorts description', { exact: true })).toHaveValue(/Find a store/);
  await customize.click();
  await page.getByLabel('Choose a description for all destinations').selectOption('instagram');
  await button('Use this description for all').click();
  await expect(customize).not.toBeChecked();
  await expect(page.getByLabel('Description for all destinations')).toHaveValue(
    'A sunny afternoon.\nAt participating stores.',
  );
  await expect(page.getByLabel('YouTube title')).toHaveValue('Citrus splash');
  expect(calls).toEqual([]);
});
