import { expect, test } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

test('acceptance: render Topic 013 master, six passing file checks, survives reload', async ({ page }) => {
  test.setTimeout(300_000);

  await signIn(page);
  await selectTopic013(page);
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  await expect(page.locator('h1')).toContainText('#013');

  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/workspace/batch') &&
      r.request().method() === 'POST' &&
      r.ok() &&
      (r.request().postData() ?? '').includes('stage4.masterRender'),
    { timeout: 240_000 },
  );
  const rendered = page.waitForResponse((r) => r.url().endsWith('/api/media/render-headless'), {
    timeout: 240_000,
  });

  const renderButton = page.getByTestId('render-master-button');
  await expect(renderButton).toBeEnabled();
  await renderButton.click();
  expect((await rendered).status()).toBe(200);

  const notice = page.getByTestId('export-notice');
  await expect(notice).toHaveAttribute('data-severity', 'success', { timeout: 30_000 });
  await expect(notice).toContainText('Master passed all six file checks');

  const checks = page.getByTestId('file-check');
  await expect(checks).toHaveCount(6);
  for (const check of await checks.all()) {
    await expect(check).toHaveAttribute('data-passed', 'true');
  }

  await saved;
  await page.reload();
  await expect(page.locator('input[name="username"]'), 'session must survive reload').toHaveCount(0);
  await expect(page.locator('header button[aria-label="Sign out"]')).toBeVisible();
  await selectTopic013(page);
  await openStage(page, 'Video Producer');

  await expect(page.getByTestId('file-checks')).toBeVisible();
  const reloaded = page.getByTestId('file-check');
  await expect(reloaded).toHaveCount(6);
  for (const check of await reloaded.all()) {
    await expect(check).toHaveAttribute('data-passed', 'true');
  }
  await expect(page.getByText(/VID_013_.*\.mp4/).first()).toBeVisible();
});
