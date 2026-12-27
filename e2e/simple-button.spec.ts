import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';
import { speechClip } from './support/speechClip';

test('Simple Button uploads a finished video without a script and keeps disconnected services disabled', async ({
  page,
}) => {
  test.setTimeout(180000);
  await signIn(page);
  const nav = page.getByRole('navigation', { name: 'Pipeline stages' });
  await expect(nav.getByRole('button').nth(1)).toHaveAccessibleName('Simple Button');
  await nav.getByRole('button', { name: 'Simple Button' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload a finished video' });
  await expect(dialog.getByText('Content pillar')).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  await dialog
    .getByLabel('Choose external video file')
    .setInputFiles({ name: 'Window_frost.mp4', mimeType: 'video/mp4', buffer: speechClip() });
  await dialog.getByLabel('Description (optional)').fill('How frost forms');
  await dialog.getByRole('button', { name: 'Upload & review' }).click();
  await expect(page.getByRole('heading', { name: 'Choose destinations' })).toBeVisible({ timeout: 90000 });
  await expect(page.getByLabel('YouTube title')).toHaveValue('Window frost');
  await expect(page.getByLabel('Description for all destinations')).toHaveValue('How frost forms');
  for (const name of [/YouTube Shorts/, /TikTok/, /Instagram Reels/, /Facebook Reels/]) {
    await expect(page.getByRole('checkbox', { name })).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: /Review & publish/ })).toBeDisabled();
  await expect(page.getByTestId('publish-blocker')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('simple-mobile.png') });
});

test('only selected services are confirmed and successful posts are excluded from retry', async ({ page }) => {
  test.setTimeout(150000);
  const calls: string[][] = [];
  await page.route('**/api/settings/summary', async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, platformReadiness: { youtube: true, tiktok: true, instagram: true, facebook: true } },
    });
  });
  await page.route('**/api/publish/**', async (route) => {
    calls.push(route.request().postDataJSON().platforms);
    // Keep the local simulated receipt while the retry is checked.
    await page.route('**/api/workspace/changes**', () => undefined);
    const results =
      calls.length === 1
        ? [
            {
              platformId: 'youtube',
              ok: true,
              receipt: {
                id: 'youtube_test',
                publishedAt: new Date().toISOString(),
                platform: 'YouTube Shorts',
                platformId: 'youtube',
                status: 'unlisted_checking',
                externalPostId: 'abcdefghijk',
              },
            },
            { platformId: 'instagram', ok: false, error: 'Offline' },
          ]
        : [
            {
              platformId: 'instagram',
              ok: true,
              receipt: {
                id: 'instagram_test',
                publishedAt: new Date().toISOString(),
                platform: 'Instagram Reels',
                platformId: 'instagram',
                status: 'published',
                externalPostId: '123',
              },
            },
          ];
    await route.fulfill({ json: { results, receiptsRecorded: true } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Simple Button' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload a finished video' });
  await dialog.getByRole('checkbox', { name: /YouTube Shorts/ }).check();
  await dialog.getByRole('checkbox', { name: /Instagram Reels/ }).check();
  await dialog
    .getByLabel('Choose external video file')
    .setInputFiles({ name: 'Snow.mp4', mimeType: 'video/mp4', buffer: speechClip() });
  await dialog.getByRole('button', { name: 'Upload & review' }).click();
  await expect(page.getByRole('button', { name: 'Schedule Instagram Reels' })).toBeEnabled({ timeout: 90000 });
  for (const count of [2, 1]) {
    await page.getByRole('button', { name: 'Review & publish (' + count + ')' }).click();
    const checkpoint = page.getByTestId('publish-checkpoint-dialog');
    await expect(checkpoint.getByRole('listitem')).toHaveCount(count);
    await checkpoint.getByRole('checkbox').check();
    await page.getByTestId('publish-checkpoint-confirm').click();
    await expect(checkpoint).toBeHidden();
  }
  expect(calls).toEqual([['youtube', 'instagram'], ['instagram']]);
});
