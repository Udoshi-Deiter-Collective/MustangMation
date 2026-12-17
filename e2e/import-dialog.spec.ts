import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';

test('the import dialog keeps keyboard focus inside while it is busy', async ({ page }) => {
  await signIn(page);
  // Network mock only: the import is held, then refused, so the run's workspace is never replaced.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/workspace/import', async (route) => {
    await held;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Import refused by the test.' }) });
  });
  const bundle = { topics: [{ id: 1, title: 'Bundle topic' }], pillars: [], runs: {} };
  await page.locator('input[aria-label="Import studio workspace JSON"]').first().setInputFiles({
    name: 'bundle.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)),
  });
  const dialog = page.getByTestId('import-confirm-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('confirm-import').click();
  await expect(dialog.locator('[aria-busy="true"]')).toBeVisible();

  const focusInDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="import-confirm-dialog"]')));
  await expect.poll(focusInDialog).toBe(true);
  await page.keyboard.press('Tab');
  expect(await focusInDialog()).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await focusInDialog()).toBe(true);

  release();
  await expect(page.getByTestId('import-confirm-error')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await page.unroute('**/api/workspace/import');
});
