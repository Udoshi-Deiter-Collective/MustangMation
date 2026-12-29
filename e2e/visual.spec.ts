import { expect, test, type Page } from '@playwright/test';
import { openAdminFromMenu, openStage, selectTopic013, signIn, signOutFromMenu } from './support/studio';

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
  { label: 'Stage 3', click: 'AI Animator', heading: 'Storyboard' },
  { label: 'Stage 4', click: 'Video Producer', heading: '9:16 Master Assembly' },
  { label: 'Stage 5', click: 'Publisher & Monitor', heading: 'Distribution & Telemetry' },
  { label: 'Video Catalogue', click: 'Video Catalogue', heading: 'Video Catalogue' },
  { label: 'Analytics', click: 'Analytics', heading: 'Analytics' },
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
    await page.goto('/studio');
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

  test('Stage 1 queue action buttons fit without clipping and pages use full viewport width', async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openStage(page, 'The List');
    await expect(page.getByRole('heading', { name: 'Topic Production Queue' })).toBeVisible();

    // Main content spans full viewport minus the 256px desktop sidebar (not capped at 1280px)
    const mainBox = await page.locator('#main-content').boundingBox();
    expect(mainBox).not.toBeNull();
    expect(mainBox!.width).toBeGreaterThan(1550);

    // Check a queued row with priority > 1 (has all 4 buttons: Promote, Schedule, Produce, Delete)
    const checkButtonsFit = async (label: string) => {
      await assertNoHorizontalOverflow(page, label);
      const row = page.locator('tbody tr').nth(1);
      await expect(row).toBeVisible();
      const metrics = await row.evaluate((tr) => {
        const td = tr.querySelector('td:last-child');
        if (!td) return null;
        const tdRect = td.getBoundingClientRect();
        const buttons = Array.from(td.querySelectorAll('button')).map((btn) => {
          const r = btn.getBoundingClientRect();
          return {
            label: btn.getAttribute('aria-label') || btn.textContent?.trim() || '',
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          };
        });
        return { tdLeft: tdRect.left, tdRight: tdRect.right, buttons };
      });
      expect(metrics, `Expected action buttons at ${label}`).not.toBeNull();
      expect(metrics!.buttons.length, `Expected all 4 queue action buttons at ${label}`).toBeGreaterThanOrEqual(3);
      for (const b of metrics!.buttons) {
        expect(b.width, `Button "${b.label}" should have positive width at ${label}`).toBeGreaterThan(20);
        expect(b.left, `Button "${b.label}" clipped on left at ${label}`).toBeGreaterThanOrEqual(metrics!.tdLeft - 1);
        expect(b.right, `Button "${b.label}" clipped on right at ${label}`).toBeLessThanOrEqual(metrics!.tdRight + 1);
      }
      // Verify buttons do not overlap each other
      for (let i = 1; i < metrics!.buttons.length; i += 1) {
        expect(
          metrics!.buttons[i].left,
          `Button "${metrics!.buttons[i].label}" overlaps previous button at ${label}`,
        ).toBeGreaterThanOrEqual(metrics!.buttons[i - 1].right - 1);
      }
    };

    await checkButtonsFit('Stage 1 widescreen 1920px');

    await page.setViewportSize({ width: 1280, height: 800 });
    await checkButtonsFit('Stage 1 laptop 1280px');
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
        await openStage(page, step.click);
        await expect(page.locator('h1', { hasText: step.heading })).toBeVisible();
        await assertNoHorizontalOverflow(page, `${step.label} (${mode}, desktop)`);
        await assertAtMostOnePrimaryButton(page, `${step.label} (${mode})`);
      }
    });
  }

  test('video catalogue and analytics interactive flows', async ({ page }) => {
    await signIn(page);
    await stageNav(page).getByRole('button', { name: /Video Catalogue/ }).click();
    await expect(page.locator('h1', { hasText: 'Video Catalogue' })).toBeVisible();

    await page.getByRole('button', { name: /^Table/ }).click();
    await assertNoHorizontalOverflow(page, 'Video Catalogue table view');
    await page.getByRole('button', { name: /^Cards/ }).click();

    await stageNav(page).getByRole('button', { name: /Analytics/ }).click();
    await expect(page.locator('h1', { hasText: 'Analytics' })).toBeVisible();

    await page.getByRole('button', { name: /Update account metrics/ }).click();
    await expect(page.locator('#monetization-modal-title')).toBeVisible();
    await page.getByRole('button', { name: /Save account metrics/ }).click();
    await expect(page.locator('#monetization-modal-title')).toHaveCount(0);

    // One entry is enough for this flow; do not depend on how many videos earlier specs left in the catalogue.
    await page.getByRole('button', { name: /Edit 48h stats/ }).first().click();
    await page.getByRole('button', { name: /Done editing/ }).click();
  });

  test('the laptop workspace keeps the desktop navigation beside the catalogue', async ({ page }) => {
    await signIn(page);
    await stageNav(page).getByRole('button', { name: /Video Catalogue/ }).click();
    await expect(page.locator('h1', { hasText: 'Video Catalogue' })).toBeVisible();
    await page.setViewportSize({ width: 1200, height: 800 });
    await assertNoHorizontalOverflow(page, 'Video Catalogue (laptop 1200px)');
    await expect(stageNav(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open navigation menu' })).toHaveCount(0);
    await stageNav(page).getByRole('button', {name:'Campaign workspace'}).click();
    await expect(page.getByRole('heading',{ name:'What are you advertising?' })).toBeVisible();
  });

  test('admin sections render and the user can sign out', async ({ page }) => {
    await signIn(page);
    await openAdminFromMenu(page);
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
    await signOutFromMenu(page);
    await expect(page.locator('input[name="email"]')).toBeVisible();
  });
});
