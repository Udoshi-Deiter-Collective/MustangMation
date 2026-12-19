import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { claimsNode, createSampleCopyTopic, ensureClaimsSignedOff, removeSampleCopyTopic, selectTopic } from './support/claims';
import { openStage, selectTopic013, signIn, signInFresh } from './support/studio';

// Gating axe scans (D-12): every critical-path scan point must be free of serious and critical WCAG 2.x A/AA
// violations, in both themes. Real server, local FFmpeg and flite only; no paid provider is ever called.
test.describe.configure({ mode: 'serial' });
// A missing control must fail in seconds, not wait out the 15 minute test budget.
test.use({ actionTimeout: 30_000 });

const SLOW = 180_000;
const THEME_KEY = 'mustangmation_studio_theme_v1';
const ONBOARDING_KEY = 'mustangmation_studio_onboarding_v1';
const DESKTOP = { width: 1280, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;

type Theme = 'light' | 'dark';

async function applyTheme(page: Page, theme: Theme): Promise<void> {
  await page.addInitScript(
    ([themeKey, onboardingKey, value]) => {
      try {
        window.localStorage.setItem(themeKey, value);
        window.localStorage.setItem(onboardingKey, 'seen');
      } catch {
        // Ignore storage errors on non-origin documents.
      }
    },
    [THEME_KEY, ONBOARDING_KEY, theme] as const,
  );
}

function gate(page: Page, testInfo: TestInfo, theme: Theme, point: string, include?: string): Promise<void> {
  return expectNoSeriousViolations(page, testInfo, { label: `${theme} ${point}`, mode: 'gate', include });
}

async function assertTheme(page: Page, theme: Theme): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

function trayButton(page: Page) {
  return page.locator('header').getByRole('button', { name: /^Jobs / });
}

async function waitForEditsSaved(page: Page): Promise<void> {
  await expect(page.getByText('Saving your latest edits…')).toBeHidden({ timeout: 30_000 });
}

/** Admin creates an invite and returns the one-time link (never accepted). */
async function createInviteLink(browser: Browser): Promise<string> {
  const { context, page } = await signInFresh(browser, 'admin');
  try {
    await page.locator('header button[aria-label="Admin"]').click();
    await page.locator('aside[aria-label="Admin categories"]').getByRole('button', { name: 'Users & access' }).click();
    await page.getByRole('button', { name: 'Create invite' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Invite someone' });
    await dialog.getByLabel('Name').fill('Axe Invitee');
    await dialog.getByLabel('Email').fill(`axe-invitee-${randomBytes(4).toString('hex')}@example.test`);
    await dialog.getByRole('button', { name: 'Create invite link' }).click();
    return await page.locator('#one-time-link').inputValue();
  } finally {
    await context.close();
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`critical path has no serious or critical axe violations (${theme})`, async ({ page, browser }, testInfo) => {
    test.setTimeout(900_000);
    const topicCode = await createSampleCopyTopic(browser, `axe ${theme}`);
    try {
      await page.setViewportSize(DESKTOP);
      await applyTheme(page, theme);

      // 1-2. Sign-in, signed out, then with the wrong-password error.
      await page.goto('/');
      await expect(page.locator('input[name="email"]')).toBeVisible();
      await assertTheme(page, theme);
      await gate(page, testInfo, theme, 'sign-in');
      await page.locator('input[name="email"]').fill('nobody@example.test');
      await page.locator('input[name="password"]').fill('definitely-wrong-password');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('[role="alert"]').first()).toBeVisible();
      await gate(page, testInfo, theme, 'sign-in error');

      // 3. One-time link page (once; the page has no theme-specific markup beyond tokens, so light is enough).
      if (theme === 'light') {
        const link = await createInviteLink(browser);
        const context = await browser.newContext();
        try {
          const invitee = await context.newPage();
          await applyTheme(invitee, theme);
          await invitee.goto(link);
          await expect(invitee.getByRole('heading', { name: /^Welcome, / })).toBeVisible();
          await gate(invitee, testInfo, theme, 'one-time link');
        } finally {
          await context.close();
        }
      }

      await signIn(page);
      await assertTheme(page, theme);

      // 4-5. Stage 1 and the Add topic modal.
      await openStage(page, 'The List');
      await expect(page.locator('h1').first()).toBeVisible();
      await gate(page, testInfo, theme, 'stage 1');
      await page.getByRole('button', { name: /Add topic/ }).first().click();
      await expect(page.getByRole('dialog').getByRole('heading', { name: 'Add topic to queue' })).toBeVisible();
      await gate(page, testInfo, theme, 'add topic modal', '[role="dialog"]');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // 18. Import confirm: the dialog opens on file choice; Cancel leaves the workspace untouched.
      const bundle = { topics: [{ id: 1, title: 'Bundle topic' }], pillars: [], runs: {} };
      await page.locator('input[aria-label="Import studio workspace JSON"]').first().setInputFiles({
        name: 'bundle.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)),
      });
      const importDialog = page.getByTestId('import-confirm-dialog');
      await expect(importDialog).toBeVisible();
      await gate(page, testInfo, theme, 'import confirm', '[data-testid="import-confirm-dialog"]');
      await importDialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(importDialog).toBeHidden();

      // 6-7. Stage 2 populated, and the citation form open.
      await selectTopic(page, topicCode);
      await openStage(page, 'AI Script Writer');
      const addSource = page.getByTestId('citation-add').first();
      await expect(addSource).toBeVisible();
      await gate(page, testInfo, theme, 'stage 2');
      await addSource.click();
      await expect(page.getByLabel('URL', { exact: true })).toBeVisible();
      await gate(page, testInfo, theme, 'stage 2 citation form');
      await page.getByRole('button', { name: 'Cancel' }).click();

      // 19. Sign-out confirm. It only opens while work is running, so hold the script request open with a route
      // stub (browser context only; the server never sees it) and sign out while "Regenerate script" is pending.
      let releaseScript!: () => void;
      const scriptHeld = new Promise<void>((resolve) => { releaseScript = resolve; });
      await page.route('**/api/pipeline/script', async (route) => {
        await scriptHeld;
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Held and refused by the a11y test.' }) });
      });
      await page.getByRole('button', { name: 'Regenerate script' }).click();
      await page.locator('header button[aria-label="Sign out"]').click();
      const logout = page.getByRole('alertdialog', { name: 'Sign out during active work?' });
      await expect(logout).toBeVisible();
      await gate(page, testInfo, theme, 'sign-out confirm', '[role="alertdialog"]');
      await logout.getByRole('button', { name: 'Stay signed in' }).click();
      await expect(logout).toBeHidden();
      releaseScript();
      await expect(page.getByTestId('stage-error')).toBeVisible();
      await page.unroute('**/api/pipeline/script');

      // 8. Stage 3.
      await openStage(page, 'AI Animator');
      await expect(page.locator('h1').first()).toContainText(`#${topicCode}`);
      await gate(page, testInfo, theme, 'stage 3');
      const approve = page.getByRole('button', { name: 'Approve storyboard' });
      if (await approve.isVisible()) {
        await approve.click();
        await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
      }

      // 9. Stage 4: voiceover section (empty, generated) and the word-timing editor.
      await openStage(page, 'Video Producer');
      await expect(page.getByTestId('render-master-button')).toBeVisible();
      await gate(page, testInfo, theme, 'stage 4 voiceover section');
      await page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }).click();
      const approveVoiceover = page.getByRole('button', { name: 'Approve voiceover' });
      await expect(approveVoiceover).toBeEnabled({ timeout: SLOW });
      await approveVoiceover.click();
      await expect(page.getByText('Voiceover approved.').first()).toBeVisible();
      await page.getByRole('button', { name: 'Caption word timings' }).click();
      await expect(page.getByTestId('word-row').first()).toBeVisible({ timeout: 60_000 });
      await gate(page, testInfo, theme, 'stage 4 word-timing editor');
      // The expanded editor at phone width: the timing table scrolls inside a labelled region (B-WR-05).
      await page.setViewportSize(PHONE);
      await gate(page, testInfo, theme, 'stage 4 word-timing editor at 390px');
      await page.setViewportSize(DESKTOP);

      // 10-11. Master render in progress, and the Jobs tray.
      const render = page.getByTestId('render-master-button');
      await expect(render).toBeEnabled();
      await render.click();
      await expect(page.getByTestId('render-job-panel')).toBeVisible({ timeout: 30_000 });
      await gate(page, testInfo, theme, 'stage 4 job in progress');
      await trayButton(page).click();
      const tray = page.getByRole('dialog', { name: 'Jobs' });
      await expect(tray).toBeVisible();
      await gate(page, testInfo, theme, 'jobs tray');
      await page.keyboard.press('Escape');
      await expect(tray).toBeHidden();

      // 13-14. Completed render: file QA report, and the cost dialog behind "New take" (a finished master asks before
      // spending again; this is the variant that needs no provider credentials).
      await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
      await expect(page.getByText('File QA').first()).toBeVisible();
      await gate(page, testInfo, theme, 'stage 4 file QA');
      const panel = page.getByTestId('render-job-panel');
      await panel.getByRole('button', { name: 'New take' }).first().click();
      const cost = page.getByRole('alertdialog');
      await expect(cost.getByRole('button', { name: 'Make new take' })).toBeVisible();
      await gate(page, testInfo, theme, 'job cost dialog', '[role="alertdialog"]');
      await page.keyboard.press('Escape');
      await expect(cost).toBeHidden();

      const approveMaster = page.getByRole('button', { name: 'Approve master' });
      await expect(approveMaster).toBeEnabled({ timeout: SLOW });
      await approveMaster.click();
      await expect(page.getByText('Master approved.').first()).toBeVisible();
      await waitForEditsSaved(page);

      // 15-16. Stage 5 with blockers, then the claims sheet.
      await openStage(page, 'Publisher & Monitor');
      await expect(page.locator('h1').first()).toContainText(`#${topicCode}`);
      await gate(page, testInfo, theme, 'stage 5 with blockers');
      await openStage(page, 'Video Producer');
      await claimsNode(page).getByRole('button', { name: 'Review claims' }).click();
      const sheet = page.getByTestId('claims-sheet');
      await expect(sheet.getByTestId('claims-signoff')).toBeVisible();
      await expect(sheet.getByText('Loading claims…')).toBeHidden();
      await gate(page, testInfo, theme, 'claims sheet');
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();

      // 12. Cancel dialog. A forced render is always new work, so there is a running job to cancel.
      const started = await page.request.post('/api/jobs', {
        data: { kind: 'render', topicId: Number(topicCode), force: true },
        headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `e2e-axe-${theme}-${Date.now()}` },
      });
      expect(started.status()).toBe(202);
      const jobId = ((await started.json()) as { job: { id: string } }).job.id;
      await trayButton(page).click();
      await tray.locator(`[data-job-id="${jobId}"]`).getByRole('button', { name: 'Cancel job' }).click({ timeout: 30_000 });
      const cancelDialog = page.getByRole('alertdialog');
      await expect(cancelDialog.getByRole('button', { name: 'Keep job' })).toBeVisible();
      await gate(page, testInfo, theme, 'job cancel dialog', '[role="alertdialog"]');
      await cancelDialog.getByRole('button', { name: 'Cancel job' }).click();
      await expect(page.getByText('Job cancelled.').first()).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press('Escape');

      // 17. Stage 5 publishable once claims are signed off. The cancelled forced take leaves the approved master.
      await ensureClaimsSignedOff(page);
      await openStage(page, 'Publisher & Monitor');
      await expect(page.locator('h1').first()).toContainText(`#${topicCode}`);
      await gate(page, testInfo, theme, 'stage 5 publishable');

      // Phone width (UI-SPEC): Stage 4 for Topic 013, then the signed-out sign-in in a fresh context.
      await page.setViewportSize(PHONE);
      // The stage navigation is a drawer at this width and closes after each pick.
      const openDrawer = () => page.getByRole('button', { name: 'Open navigation menu' }).click();
      await openDrawer();
      await selectTopic013(page);
      await openDrawer();
      await openStage(page, 'Video Producer');
      await expect(page.locator('h1')).toContainText('#013');
      await gate(page, testInfo, theme, 'stage 4 at 390px');
      await page.setViewportSize(DESKTOP);

      const phoneContext = await browser.newContext({ viewport: PHONE });
      try {
        const phone = await phoneContext.newPage();
        await applyTheme(phone, theme);
        await phone.goto('/');
        await expect(phone.locator('input[name="email"]')).toBeVisible();
        await gate(phone, testInfo, theme, 'sign-in at 390px');
      } finally {
        await phoneContext.close();
      }
    } finally {
      await removeSampleCopyTopic(browser, topicCode);
    }
  });
}
