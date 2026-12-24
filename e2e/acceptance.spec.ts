import { expect, test } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

test('acceptance: render Topic 013 master, eleven passing file checks, survives reload', async ({ page }) => {
  test.setTimeout(300_000);

  await signIn(page);
  await selectTopic013(page);
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  await expect(page.locator('h1')).toContainText('#013');

  const submitted = page.waitForResponse(
    (r) => r.url().endsWith('/api/jobs') && r.request().method() === 'POST',
    { timeout: 60_000 },
  );

  const renderButton = page.getByTestId('render-master-button');
  await expect(renderButton).toBeEnabled();
  await renderButton.click();
  expect((await submitted).status()).toBe(202);

  const notice = page.getByTestId('export-notice');
  await expect(notice).toHaveAttribute('data-severity', 'success', { timeout: 180_000 });
  await expect(notice).toContainText('Master passed every file check');

  const checks = page.getByTestId('file-check');
  await expect(checks).toHaveCount(11);
  for (const id of ['bin-loudness', 'bin-speech-start', 'bin-proof', 'bin-safezone', 'bin-fonts']) {
    await expect(page.locator(`[data-testid="file-check"][data-check-id="${id}"]`)).toHaveAttribute('data-passed', 'true');
  }
  for (const check of await checks.all()) {
    await expect(check).toHaveAttribute('data-passed', 'true');
  }

  // The server wrote the master into the stored run itself; the reload below proves it persisted.
  await page.reload();
  await expect(page.locator('input[name="email"]'), 'session must survive reload').toHaveCount(0);
  await expect(page.locator('header button[aria-label^="Account: "]')).toBeVisible();
  await selectTopic013(page);
  await openStage(page, 'Video Producer');

  await expect(page.getByTestId('file-checks')).toHaveCount(1);
  const reloaded = page.getByTestId('file-check');
  await expect(reloaded).toHaveCount(11);
  for (const check of await reloaded.all()) {
    await expect(check).toHaveAttribute('data-passed', 'true');
  }
  await expect(page.getByText(/VID_013_.*\.mp4/).first()).toBeVisible();
});
