import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';

test('visitors can watch the episode, explore the studio and reach sign-in', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('A way to flawlessly express yourself.');
  await expectNoSeriousViolations(page, testInfo, { label: 'overview', mode: 'gate' });
  await expect(page.locator('.mm-art .current')).toHaveAttribute('src', '/overview/fender-mustang.webp');
  await page.getByRole('button', { name: 'Next scene' }).click();
  await expect(page.locator('.mm-art .current')).toHaveAttribute('src', '/overview/mustang-body.webp');
  await page.getByRole('button', { name: /Watch demo/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.locator('video').evaluate((film: HTMLVideoElement) => film.currentTime)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.getByRole('link', { name: 'Featured film' }).click();
  await page.getByRole('button', { name: 'The amplifier' }).click();
  await expect(page.getByRole('blockquote')).toContainText('The speaker moves air.');
  await page.getByRole('button', { name: 'Play from here' }).click();
  await expect.poll(() => dialog.locator('video').evaluate((film: HTMLVideoElement) => film.currentTime)).toBeGreaterThan(14);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const preview = page.locator('#workflow video');
  await page.getByRole('heading', { name: 'Direct each scene' }).evaluate(heading =>
    heading.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
  await expect.poll(() => preview.evaluate((film: HTMLVideoElement) => film.currentTime)).toBeGreaterThan(10);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.getByRole('link', { name: 'Studio tour' }).click();
  await page.getByRole('button', { name: 'Script', exact: true }).click();
  await page.getByRole('button', { name: /Enlarge Script/ }).click();
  await expect(dialog.getByRole('img')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByText('How do I get access?').click();
  await expect(page.getByText(/invite-only beta/)).toBeVisible();
  await page.getByRole('link', { name: 'Open studio' }).last().click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: /Watch demo/ }).click();
  await expect(dialog.locator('video')).toHaveAttribute('src', '/overview/one-string.mp4');
  await expect.poll(() => dialog.locator('video').evaluate((film: HTMLVideoElement) => film.currentTime)).toBeGreaterThan(0);
});

test('mobile navigation works with reduced motion and static frames', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('link', { name: 'Workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Choose a question' })).toBeInViewport();
  await expect(page.locator('#workflow video')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390);
});
