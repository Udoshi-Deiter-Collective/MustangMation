import { expect, test } from '@playwright/test';
import { openAdminFromMenu, openStage, selectTopic013, signIn } from './support/studio';

const STUDIO = { 'X-Studio-Request': '1' };

test.describe('roles', () => {
  test('an editor cannot see or call admin-only surfaces', async ({ page }) => {
    await signIn(page, 'editor');
    await expect(page.locator('header button[aria-label="Admin"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export JSON' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: /^Account: / }).click();
    const accountMenu = page.getByRole('menu', { name: 'Account menu' });
    await expect(accountMenu.getByText('Editor', { exact: true })).toBeVisible();
    await expect(accountMenu.getByRole('menuitem', { name: /^Admin$/ })).toHaveCount(0);

    const exported = await page.request.get('/api/workspace/export');
    expect(exported.status()).toBe(403);
    expect(await exported.text()).toContain('FORBIDDEN');

    const imported = await page.request.post('/api/workspace/import', { headers: STUDIO, data: {} });
    expect(imported.status()).toBe(403);

    const settings = await page.request.put('/api/admin/settings', { headers: STUDIO, data: {} });
    expect(settings.status()).toBe(403);

    const summary = await page.request.get('/api/settings/summary');
    expect(summary.status()).toBe(200);
    expect(Object.keys((await summary.json()) as Record<string, unknown>)).not.toContain('credentials');
  });

  test('an editor keeps the production publishing controls (D-13)', async ({ page }) => {
    await signIn(page, 'editor');
    await selectTopic013(page);
    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('platform-card-youtube')).toBeVisible();
    await expect(page.getByTestId('stage5-next-action')).toBeEnabled();
  });

  test('an admin sees the admin surfaces and both seeded accounts', async ({ page }) => {
    await signIn(page, 'admin');
    await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible();
    await openAdminFromMenu(page);
    await page.locator('aside[aria-label="Admin categories"]').getByRole('button', { name: 'Users & access' }).click();
    await expect(page.getByText('E2E Admin').first()).toBeVisible();
    await expect(page.getByText('E2E Editor').first()).toBeVisible();
  });
});
