import { expect, test } from '@playwright/test';
import { guideCamera } from './support/verioCapture';
import { signIn, openAdminFromMenu } from './support/studio';
import { guides } from '../src/data/guides';

test('the production welcome guide leads into campaigns, help and account setup', async ({ page }, info) => {
  const camera = guideCamera(page, info);
  await camera.prepare();
  if (camera.capture) {
    await page.goto('/studio');
    await expect(page.locator('input[name="email"]')).toBeVisible();
    await camera.take('01-login');
  }
  await signIn(page, 'admin', { keepOnboarding: true });
  const welcome = page.getByRole('dialog', { name: 'Welcome to Verio Forge', exact: true });
  await expect(welcome).toBeVisible();
  await camera.take('16-welcome');
  await welcome.getByRole('button', { name: 'Make a video', exact: true }).click();
  await expect(welcome.getByRole('listitem')).toHaveCount(5);
  await welcome.getByRole('button', { name: 'Guides', exact: true }).click();
  for (const guide of guides) {
    await expect(welcome.getByRole('link', { name: new RegExp(guide.title) })).toHaveAttribute(
      'download',
      guide.filename,
    );
  }
  await welcome.getByRole('button', { name: 'Start here', exact: true }).click();
  await welcome.getByRole('button', { name: /Campaign workspace/ }).click();
  await expect(welcome).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Verio Forge home', exact: true })).toBeVisible();
  const sidebar = page.getByRole('navigation', { name: 'Creative tools' });
  await expect(sidebar.locator('p')).toHaveText(['Workspace', 'Production', 'Distribution']);
  await page.getByRole('button', { name: 'Help & shortcuts' }).click();
  await expect(page.getByRole('heading', { name: 'Download guides' })).toBeVisible();
  for (const guide of guides) {
    await expect(page.getByRole('link', { name: new RegExp(guide.title) })).toHaveAttribute(
      'href',
      '/api/docs/' + guide.filename,
    );
  }
  await page.goto('/production');
  await expect(page.getByRole('button', { name: /^Account: / })).toBeVisible();
  await expect(welcome).toHaveCount(0);
  await openAdminFromMenu(page);
  await expect(page.locator('aside[aria-label="Admin categories"]')).toBeVisible();
  await camera.take('11-admin');
});

test('the Verio Forge PDF guides and earlier bookmarks give the same downloads', async ({ page }) => {
  await signIn(page, 'editor', { campaigns: true });
  for (const guide of guides) {
    const url = '/api/docs/' + guide.filename;
    const current = await page.request.get(url);
    expect(current.status()).toBe(200);
    expect(current.headers()['content-type']).toContain('application/pdf');
    expect(current.headers()['content-disposition']).toBe('attachment; filename="' + guide.filename + '"');
    const body = await current.body();
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    const prior = await page.request.get(url.replace('/Verio_', '/Mustangmation_'));
    expect(prior.status()).toBe(200);
    expect(prior.headers()['content-disposition']).toBe(current.headers()['content-disposition']);
    expect((await prior.body()).equals(body)).toBe(true);
  }
  expect((await page.request.get('/api/docs/unlisted.pdf')).status()).toBe(404);
});
