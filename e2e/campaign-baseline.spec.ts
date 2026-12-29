import { expect, test } from '@playwright/test';
import { signIn, openStage } from './support/studio';

test('an empty production studio has no old assignments or fake scheduled work', async ({ page }) => {
  await signIn(page, 'editor');
  await openStage(page, 'Studio Home');
  const home = page.getByTestId('studio-home');
  await expect(home.getByRole('heading', { name: 'Start your first production' })).toBeVisible();
  await expect(page.getByText(/Untitled brief/)).toHaveCount(0);
  await home.getByRole('button', { name: 'Create an ad' }).click();
  await expect(page.getByLabel('Campaign brief')).toBeVisible();
  await page.goBack();
  await home.getByRole('button', { name: 'Open topic queue' }).click();
  await expect(page.getByText(/Your queue is empty/)).toBeVisible();
  await expect(page.getByTestId('stage1-next-bar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add topic', exact: true }).click();
  await page.getByLabel('Topic title *').fill('Orchard evening');
  await page.getByLabel('Main message *').fill('Summer outdoor dinner, plan a visit');
  await page.route('**/api/workspace/ids', (route) =>
    route.fulfill({ status: 409, json: { error: 'Workspace changed' } }),
  );
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add to top of queue' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('Topic title *')).toHaveValue('Orchard evening');
  await expect(page.getByText(/Added topic to top of production queue/)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openStage(page, 'Schedule & Calendar');
  await expect(page.getByRole('heading', { name: 'Schedule & Calendar' })).toBeVisible();
  await expect(page.getByText(/Untitled brief/)).toHaveCount(0);
});
