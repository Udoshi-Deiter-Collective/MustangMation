import { expect, test, type Page } from '@playwright/test';
import { openStage, selectTopic013, signIn } from './support/studio';

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `Horizontal overflow (${overflow}px) detected at ${label}`).toBeLessThanOrEqual(1);
}

async function assertAtMostOnePrimaryButton(page: Page, label: string): Promise<void> {
  const visiblePrimary = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll('.btn-primary')).filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
      }).length,
  );
  expect(visiblePrimary, `Expected at most 1 visible .btn-primary at ${label}, found ${visiblePrimary}`).toBeLessThanOrEqual(1);
}

const navSteps = [
  { label: 'Studio Home', click: 'Studio Home', heading: 'Welcome back' },
  { label: 'Stage 1', click: 'The List', heading: 'Topic Production Queue' },
  { label: 'Stage 2', click: 'AI Script Writer', heading: '#013' },
  { label: 'Stage 3', click: 'AI Animator', heading: 'Storyboard & Critic Gate' },
  { label: 'Stage 4', click: 'Video Producer', heading: '9:16 Master Assembly' },
  { label: 'Stage 5', click: 'Publisher & Monitor', heading: 'Distribution & Telemetry' },
  { label: 'Video Catalogue', click: 'Video Catalogue', heading: 'Video Catalogue' },
  { label: 'Playbook', click: 'Playbook & QA Rules', heading: 'Prompt Checklist, Ban List & A/B Tests' },
] as const;

const adminSections = [
  { label: 'Overview & Routing', heading: 'Service health & provider routing' },
  { label: 'Pillars and Topics', heading: 'Pillars and Topics' },
  { label: 'AI & Media Services', heading: 'Generation, voice & caption keys' },
  { label: 'Publishing Platforms', heading: 'One-click official social accounts' },
  { label: 'Studio & Automation', heading: 'MCP access, Zernio & local media engine' },
  { label: 'Users & access', heading: 'People who can use this studio' },
] as const;

function stageNav(page: Page) {
  return page.locator('nav[aria-label="Pipeline stages"]');
}

test.describe('visual and accessibility regression', () => {
  let browserErrors: string[] = [];

  test.beforeEach(({ page }) => {
    browserErrors = [];
    page.on('pageerror', (err) => browserErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') browserErrors.push(`console.error: ${msg.text()}`);
    });
  });

  test.afterEach(() => {
    expect(browserErrors, `Unexpected browser errors:\n${browserErrors.join('\n')}`).toEqual([]);
  });

  test('sign-in screen layout and theme toggle', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[name="email"]').waitFor();
    await assertNoHorizontalOverflow(page, 'Sign-In desktop');
    await assertAtMostOnePrimaryButton(page, 'Sign-In');

    const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme || '');
    await page.locator('button[aria-label^="Switch to "]').first().click();
    const toggledTheme = await page.evaluate(() => document.documentElement.dataset.theme || '');
    expect(toggledTheme, 'Theme toggle must update documentElement.dataset.theme').not.toBe(initialTheme);
  });

  test('skip link and add-topic modal focus handling', async ({ page }) => {
    await signIn(page);
    await expect(page.locator('a.skip-link[href="#main-content"]')).toHaveCount(1);
    await openStage(page, 'The List');

    await page.getByRole('button', { name: /Add topic/ }).first().click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Add topic to queue' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  for (const mode of ['light', 'dark'] as const) {
    test(`all stages render without overflow (${mode})`, async ({ page }) => {
      await signIn(page);
      // The selected topic is per-browser view state since Phase 2, so pick it explicitly.
      await selectTopic013(page);
      await page.evaluate((m) => {
        document.documentElement.dataset.theme = m;
        localStorage.setItem('mustangmation_studio_theme_v1', m);
      }, mode);

      for (const step of navSteps) {
        await stageNav(page).getByRole('button', { name: new RegExp(step.click.replace(/[&]/g, '\\&')) }).click();
        await expect(page.locator('h1', { hasText: step.heading })).toBeVisible();
        await assertNoHorizontalOverflow(page, `${step.label} (${mode}, desktop)`);
        await assertAtMostOnePrimaryButton(page, `${step.label} (${mode})`);
      }
    });
  }

  test('video catalogue interactive flows', async ({ page }) => {
    await signIn(page);
    await stageNav(page).getByRole('button', { name: /Video Catalogue/ }).click();
    await expect(page.locator('h1', { hasText: 'Video Catalogue' })).toBeVisible();

    await page.getByRole('button', { name: /Update account metrics/ }).click();
    await expect(page.locator('#monetization-modal-title')).toBeVisible();
    await page.getByRole('button', { name: /Save account metrics/ }).click();
    await expect(page.locator('#monetization-modal-title')).toHaveCount(0);

    // One entry is enough for this flow; do not depend on how many videos earlier specs left in the catalogue.
    await page.getByRole('button', { name: /Edit 48h stats/ }).first().click();
    await page.getByRole('button', { name: /Done editing/ }).click();

    await page.getByRole('button', { name: /^Table/ }).click();
    await assertNoHorizontalOverflow(page, 'Video Catalogue table view');
    await page.getByRole('button', { name: /^Cards/ }).click();
  });

  test('mobile viewport has no overflow and the drawer dismisses with Escape', async ({ page }) => {
    await signIn(page);
    await stageNav(page).getByRole('button', { name: /Video Catalogue/ }).click();
    await expect(page.locator('h1', { hasText: 'Video Catalogue' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, 'Video Catalogue (mobile 390px)');
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await expect(page.locator('[role="dialog"][aria-label="Navigation menu"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"][aria-label="Navigation menu"]')).toHaveCount(0);
  });

  test('admin sections render and the user can sign out', async ({ page }) => {
    await signIn(page);
    await page.locator('header button[aria-label="Admin"]').click();
    for (const sec of adminSections) {
      await page
        .locator('aside[aria-label="Admin categories"]')
        .getByRole('button', { name: sec.label })
        .click();
      await expect(page.locator('h1', { hasText: sec.heading })).toBeVisible();
      await assertNoHorizontalOverflow(page, `Admin - ${sec.label}`);
      await assertAtMostOnePrimaryButton(page, `Admin - ${sec.label}`);
    }
    await page.getByRole('button', { name: /Back to studio/ }).click();
    const signOut = page.locator('header button[aria-label="Sign out"]');
    await expect(signOut).toBeVisible();
    await signOut.click();
    await expect(page.locator('input[name="email"]')).toBeVisible();
  });
});
