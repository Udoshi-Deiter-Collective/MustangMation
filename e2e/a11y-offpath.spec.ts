import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/claims';
import { openStage, signIn } from './support/studio';

// Reported-only axe scans (D-16): off-path surfaces never fail on findings, they feed 06-A11Y-BACKLOG.md. The test
// fails only when a surface cannot be reached. Light theme only; the critical path covers both themes.
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

function report(page: Page, testInfo: TestInfo, point: string, include?: string): Promise<void> {
  return expectNoSeriousViolations(page, testInfo, { label: `light ${point}`, mode: 'report', include });
}

const ADMIN_SECTIONS = [
  'Overview & Routing',
  'Pillars and Topics',
  'AI & Media Services',
  'Publishing Platforms',
  'Studio & Automation',
  'Users & access',
] as const;

test('off-path surfaces are scanned and reported', async ({ page, browser }, testInfo) => {
  test.setTimeout(300_000);

  // Onboarding: a context without the "seen" flag, so the first-run modal opens.
  const fresh = await browser.newContext();
  try {
    const onboarding = await fresh.newPage();
    await signIn(onboarding, 'admin', { keepOnboarding: true });
    await expect(onboarding.getByRole('dialog')).toBeVisible();
    await report(onboarding, testInfo, 'onboarding');
  } finally {
    await fresh.close();
  }

  await signIn(page);

  // Upload modal: Stage 4 of a topic with no rendered master offers an external upload.
  const topicCode = await createSampleCopyTopic(browser, 'axe offpath');
  try {
    await selectTopic(page, topicCode);
    await openStage(page, 'Video Producer');
    await page.getByRole('button', { name: /^Upload (external )?video/ }).first().click();
    const upload = page.getByRole('dialog');
    await expect(upload).toBeVisible();
    await report(page, testInfo, 'upload modal', '[role="dialog"]');
    await upload.getByRole('button', { name: /Cancel|Close/ }).first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    await removeSampleCopyTopic(browser, topicCode);
  }

  // Catalogue.
  await page.reload();
  await openStage(page, 'Video Catalogue');
  await expect(page.locator('h1', { hasText: 'Video Catalogue' })).toBeVisible();
  await report(page, testInfo, 'catalogue');

  // Admin: overview, every section, and the invite dialog.
  await page.locator('header button[aria-label="Admin"]').click();
  const nav = page.locator('aside[aria-label="Admin categories"]');
  await expect(nav).toBeVisible();
  for (const section of ADMIN_SECTIONS) {
    await nav.getByRole('button', { name: section }).click();
    await expect(page.locator('h1').first()).toBeVisible();
    await report(page, testInfo, `admin ${section}`);
  }
  await page.getByRole('button', { name: 'Create invite' }).first().click();
  const invite = page.getByRole('dialog', { name: 'Invite someone' });
  await expect(invite).toBeVisible();
  await report(page, testInfo, 'admin invite dialog', '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(invite).toBeHidden();
  await page.getByRole('button', { name: /Back to studio/ }).click();

  // Account page and its token dialog.
  await page.getByRole('button', { name: /^Account: / }).click();
  await page.getByRole('menuitem', { name: 'Account settings' }).click();
  const accountNav = page.locator('aside[aria-label="Account sections"]');
  await expect(accountNav).toBeVisible();
  await report(page, testInfo, 'account page');
  await accountNav.getByRole('button', { name: 'MCP tokens' }).click();
  await report(page, testInfo, 'account tokens');
  await page.getByRole('button', { name: 'Create token' }).first().click();
  await expect(page.locator('#token-name')).toBeVisible();
  await report(page, testInfo, 'account token dialog', '[role="dialog"]');
  await page.keyboard.press('Escape');
});
