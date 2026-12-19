import { expect, test, type Locator, type Page } from '@playwright/test';
import { createSampleCopyTopic, removeSampleCopyTopic } from './support/claims';
import { expectFocusOn, expectFocusVisible, pressUntilFocused } from './support/keyboard';
import { expectNoSeriousViolations } from './support/axe';
import { signIn, studioCredentials, type StageName } from './support/studio';
import { CLAIMS_NEED_RESIGN, CLAIMS_NOT_SIGNED_OFF, CLAIMS_STATE_UNKNOWN, MASTER_NOT_CURRENT, MASTER_QA_NOT_MEASURED } from '../src/utils/productionRun';

// D-13 / A11Y-01: the critical path is completable with the keyboard alone, and every overlay hands focus back.
// Test bodies use only page.keyboard.* plus the helpers; the pointer-free rule is checked by a grep in the plan.
// Real server, local FFmpeg and flite; no paid provider is called.
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const SLOW = 180_000;
const ONBOARDING_KEY = 'mustangmation_studio_onboarding_v1';

let topicCode = '';
let claimsTopicCode = '';

/** Tab forward, then backward, until `target` has focus. The DOM order of sidebar, header and main differs per step. */
async function reach(page: Page, target: Locator): Promise<void> {
  try {
    await pressUntilFocused(page, target, { max: 120 });
  } catch {
    await pressUntilFocused(page, target, { key: 'Shift+Tab', max: 900 });
  }
}

async function activate(page: Page, target: Locator, key: 'Enter' | 'Space' = 'Enter'): Promise<void> {
  await reach(page, target);
  await page.keyboard.press(key);
}

function stageButton(page: Page, name: StageName): Locator {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByRole('navigation', { name: 'Pipeline stages' }).getByRole('button', { name: new RegExp(escaped) });
}

async function goToStage(page: Page, name: StageName): Promise<void> {
  const button = stageButton(page, name);
  const alreadyThere = (await button.getAttribute('aria-current')) === 'page';
  await activate(page, button);
  // Re-activating the open stage is not a route change, so only a real change moves focus to the heading.
  if (!alreadyThere) await expectFocusOn(page, page.locator('#stage-heading'), `${name} heading`);
}

function trayButton(page: Page): Locator {
  return page.locator('header').getByRole('button', { name: /^Jobs / });
}

async function suppressOnboarding(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    try {
      window.localStorage.setItem(key, 'seen');
    } catch {
      // Ignore storage errors on non-origin documents.
    }
  }, ONBOARDING_KEY);
}

test.describe('keyboard-only operation', () => {
  test.beforeAll(async ({ browser }) => {
    topicCode = await createSampleCopyTopic(browser, 'Keyboard e2e');
    claimsTopicCode = await createSampleCopyTopic(browser, 'Keyboard overlays');
  });

  test.afterAll(async ({ browser }) => {
    await removeSampleCopyTopic(browser, topicCode);
    await removeSampleCopyTopic(browser, claimsTopicCode);
  });

  test('keyboard-only: sign-in to publish-ready', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const { email, password } = studioCredentials('admin');
    await suppressOnboarding(page);
    await page.goto('/');
    await expect(page.locator('input[name="email"]')).toBeVisible();

    // Sign-in: Tab to Email, type, Tab to Password, type, Enter.
    await reach(page, page.locator('input[name="email"]'));
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await expectFocusOn(page, page.locator('input[name="password"]'), 'password field');
    await page.keyboard.type(password);
    await page.keyboard.press('Enter');
    await expect(page.locator('header button[aria-label="Sign out"]')).toBeVisible();

    // Topic selection from The List.
    await goToStage(page, 'The List');
    const cell = page.getByRole('button', { name: new RegExp(`^Pillar \\d+ topic ${topicCode}:`) });
    await activate(page, cell);
    await expect(page.locator('h1').first()).toBeVisible();

    // Stage 2: add a source from the keyboard; focus returns to the opener.
    await goToStage(page, 'AI Script Writer');
    const addSource = page.getByTestId('citation-add').first();
    await expect(addSource).toBeVisible();
    await activate(page, addSource);
    const url = page.getByLabel('URL', { exact: true });
    await expectFocusOn(page, url, 'citation URL field');
    await page.keyboard.type('https://example.org/source');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Keyboard Publisher');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Source saved.').first()).toBeVisible();
    await expectFocusOn(page, page.getByTestId('citation-add').first(), 'Add source after save');

    // Stage 3: approve the storyboard.
    await goToStage(page, 'AI Animator');
    const approveStoryboard = page.getByRole('button', { name: 'Approve storyboard' });
    if (await approveStoryboard.isVisible()) {
      await activate(page, approveStoryboard);
      await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
    }

    // Stage 4: voiceover, render, word timings, master approval.
    await goToStage(page, 'Video Producer');
    await activate(page, page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }));
    const approveVoiceover = page.getByRole('button', { name: 'Approve voiceover' });
    await expect(approveVoiceover).toBeEnabled({ timeout: SLOW });
    await activate(page, approveVoiceover);
    await expect(page.getByText('Voiceover approved.').first()).toBeVisible();

    // Timings are corrected before the render: saving them after it would make the master stale.
    const disclosure = page.getByRole('button', { name: 'Caption word timings' });
    await activate(page, disclosure, 'Space');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const firstStart = page.getByRole('textbox', { name: /^Start of ".*" in seconds$/ }).first();
    await expect(firstStart).toBeVisible({ timeout: 60_000 });
    await reach(page, firstStart);
    await page.keyboard.press('ArrowUp'); // nudges the word 0.05 s later and commits it
    const save = page.getByRole('button', { name: 'Save timings' });
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');
    await reach(page, save);
    await page.keyboard.press('Enter');
    await expect(page.getByText(/timings saved/i).first()).toBeVisible({ timeout: 30_000 });
    await expectFocusOn(page, save, 'Save timings keeps focus');
    await pressUntilFocused(page, disclosure, { key: 'Shift+Tab', max: 1500 });
    await page.keyboard.press('Space');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await expectFocusOn(page, disclosure, 'word timing disclosure');

    const render = page.getByTestId('render-master-button');
    await expect(render).toBeEnabled();
    await activate(page, render);
    await expectFocusOn(page, render, 'render button stays focused after start');
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    await expect(page.getByText('File QA').first()).toBeVisible();
    await expectNoSeriousViolations(page, testInfo, { label: 'keyboard stage4 after render', mode: 'gate' });

    const approveMaster = page.getByRole('button', { name: 'Approve master' });
    await expect(approveMaster).toBeEnabled({ timeout: SLOW });
    await activate(page, approveMaster);
    await expect(page.getByText('Master approved.').first()).toBeVisible();

    // Stage 5: claims sign-off inside the sheet, entirely from the keyboard.
    await goToStage(page, 'Publisher & Monitor');
    const review = page.getByRole('button', { name: 'Review and sign off claims' });
    await expect(review).toBeEnabled({ timeout: 30_000 });
    await activate(page, review);
    const sheet = page.getByTestId('claims-sheet');
    await expect(sheet.getByTestId('claims-signoff')).toBeVisible();
    await expect(sheet.getByText('Loading claims…')).toBeHidden();
    for (let guard = 0; guard < 20; guard += 1) {
      const open = sheet.getByRole('button', { name: 'Acknowledge flag…' });
      if ((await open.count()) === 0) break;
      await activate(page, open.first());
      const reason = sheet.getByLabel('Why is this wording acceptable?');
      await expectFocusOn(page, reason, 'acknowledgement reason');
      await page.keyboard.type('Keyboard fixture wording accepted for test.');
      await activate(page, sheet.getByRole('button', { name: 'Save acknowledgement' }));
      await expect(sheet.getByRole('button', { name: 'Save acknowledgement' })).toBeHidden();
    }
    const signoff = sheet.getByTestId('claims-signoff');
    await expect(signoff).toBeEnabled();
    await activate(page, signoff);
    await expect(page.getByText('Claims signed off.').first()).toBeVisible();
    await expect(sheet).toBeHidden();
    // The blocker (and its opener) is gone once claims are signed off; focus must not be stranded on <body>.
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await expectFocusVisible(page, 'focus after claims sign-off');

    // Publish-ready: Mark published is reachable by Tab. Claims are signed off, so either it is enabled and
    // activating it publishes the topic, or its own help text names the specific remaining blocker (never a claims one).
    const markPublished = page.getByRole('button', { name: 'Mark published' });
    await reach(page, markPublished);
    await expectFocusOn(page, markPublished, 'Mark published');
    if ((await markPublished.getAttribute('aria-disabled')) === 'true') {
      await expect(markPublished).toHaveAttribute('aria-describedby', /\bmark-published-help\b/);
      const help = page.locator('#mark-published-help');
      await expect(help).toBeVisible();
      await expect(help).toContainText('Not available yet:');
      const helpText = (await help.textContent()) ?? '';
      for (const claimsBlocker of [CLAIMS_NOT_SIGNED_OFF, CLAIMS_NEED_RESIGN, CLAIMS_STATE_UNKNOWN]) {
        expect(helpText, 'claims were signed off, so no claims blocker may remain').not.toContain(claimsBlocker);
      }
      const named = [MASTER_QA_NOT_MEASURED, MASTER_NOT_CURRENT, 'Requires publishing metadata, passed QA, and an unlisted claim check'];
      expect(
        named.some((text) => helpText.includes(text)),
        `help text must name a specific remaining blocker, got: ${helpText}`,
      ).toBe(true);
    } else {
      await page.keyboard.press('Enter');
      await expect(markPublished).toBeHidden({ timeout: 30_000 });
      await expect(page.getByText(`Marked Topic #${topicCode} as published.`).first()).toBeVisible();
    }
  });

  test('overlay focus restoration', async ({ page }) => {
    test.setTimeout(600_000);
    await signIn(page);

    // Add Topic: initial focus in the title field, Escape returns to the opener.
    await goToStage(page, 'The List');
    const addTopic = page.getByRole('button', { name: 'Add topic', exact: true });
    await activate(page, addTopic);
    await expectFocusOn(page, page.getByLabel('Topic title *'), 'Add topic title field');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectFocusOn(page, addTopic, 'Add topic opener');

    // Import confirm: the file chooser stands in for the OS dialog.
    // The file input itself is display:none; the sidebar Import button opens the chooser and is the opener.
    const importInput = page.getByRole('button', { name: 'Import', exact: true });
    await reach(page, importInput);
    const chooserPromise = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    const chooser = await chooserPromise; // file chooser
    const bundle = { topics: [{ id: 1, title: 'Bundle topic' }], pillars: [], runs: {} };
    await chooser.setFiles({ name: 'bundle.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) }); // file chooser
    const importDialog = page.getByTestId('import-confirm-dialog');
    await expect(importDialog).toBeVisible();
    await expectFocusOn(page, importDialog.getByRole('button', { name: 'Cancel' }), 'import confirm initial focus');
    await page.keyboard.press('Escape');
    await expect(importDialog).toBeHidden();
    await expectFocusOn(page, importInput, 'import control after the confirm closes');

    // Citation form on the claims topic (no sources yet).
    await activate(page, page.getByRole('button', { name: new RegExp(`^Pillar \\d+ topic ${claimsTopicCode}:`) }));
    await goToStage(page, 'AI Script Writer');
    const addSource = page.getByTestId('citation-add').first();
    await activate(page, addSource);
    await expectFocusOn(page, page.getByLabel('URL', { exact: true }), 'citation form initial focus');
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('URL', { exact: true })).toHaveCount(0);
    await expectFocusOn(page, page.getByTestId('citation-add').first(), 'Add source after Escape');

    // Claims sheet from the Stage 5 blocker.
    await goToStage(page, 'Publisher & Monitor');
    const review = page.getByRole('button', { name: 'Review and sign off claims' });
    await expect(review).toBeEnabled({ timeout: 30_000 });
    await activate(page, review);
    const sheet = page.getByTestId('claims-sheet');
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expectFocusOn(page, review, 'Review and sign off claims after Escape');

    // Jobs tray, job cost dialog and job cancel on the first topic (it has a finished master).
    await goToStage(page, 'The List');
    await activate(page, page.getByRole('button', { name: new RegExp(`^Pillar \\d+ topic ${topicCode}:`) }));
    await goToStage(page, 'Video Producer');
    const tray = page.getByRole('dialog', { name: 'Jobs' });
    const jobsButton = trayButton(page);
    await activate(page, jobsButton);
    await expect(tray).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tray).toBeHidden();
    await expectFocusOn(page, jobsButton, 'Jobs button after Escape');

    const newTake = page.getByTestId('render-job-panel').getByRole('button', { name: 'New take' }).first();
    await expect(newTake).toBeVisible({ timeout: 30_000 });
    await activate(page, newTake);
    const cost = page.getByRole('alertdialog');
    await expect(cost.getByRole('button', { name: 'Make new take' })).toBeVisible();
    await expect(cost.getByRole('button', { name: 'Make new take' })).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cost).toBeHidden();
    await expectFocusOn(page, newTake, 'New take after the cost dialog closes');

    // A forced render is always new work, so there is a running job to cancel.
    const started = await page.request.post('/api/jobs', {
      data: { kind: 'render', topicId: Number(topicCode), force: true },
      headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `e2e-kbd-${Date.now()}` },
    });
    expect(started.status()).toBe(202);
    const jobId = ((await started.json()) as { job: { id: string } }).job.id;
    await activate(page, jobsButton);
    await expect(tray).toBeVisible();
    const row = tray.locator(`[data-job-id="${jobId}"]`);
    const cancelRow = row.getByRole('button', { name: /^Cancel job: / });
    await activate(page, cancelRow);
    const cancelDialog = page.getByRole('alertdialog');
    await expectFocusOn(page, cancelDialog.getByRole('button', { name: 'Keep job' }), 'job cancel initial focus');
    await page.keyboard.press('Escape');
    await expect(cancelDialog).toBeHidden();
    await expectFocusOn(page, cancelRow, 'row cancel button after Escape');
    await page.keyboard.press('Enter');
    await expectFocusOn(page, cancelDialog.getByRole('button', { name: 'Keep job' }), 'job cancel reopened');
    await activate(page, cancelDialog.getByRole('button', { name: 'Cancel job', exact: true }));
    await expect(page.getByText('Job cancelled.').first()).toBeVisible({ timeout: 30_000 });
    await expectFocusOn(page, row.getByRole('button', { name: 'Open topic' }), 'row Open topic after cancel');
    await page.keyboard.press('Escape');
    await expect(tray).toBeHidden();
    await expectFocusOn(page, jobsButton, 'Jobs button after the tray closes');

    // Sign-out confirm: only opens while work runs, so hold the script request open (browser-side stub only).
    await goToStage(page, 'AI Script Writer');
    let releaseScript!: () => void;
    const scriptHeld = new Promise<void>((resolve) => { releaseScript = resolve; });
    await page.route('**/api/pipeline/script', async (route) => {
      await scriptHeld;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Held and refused by the keyboard test.' }) });
    });
    await activate(page, page.getByRole('button', { name: 'Regenerate script' }));
    const signOut = page.locator('header button[aria-label="Sign out"]');
    await activate(page, signOut);
    const logout = page.getByRole('alertdialog', { name: 'Sign out during active work?' });
    await expect(logout).toBeVisible();
    await expectFocusOn(page, logout.getByRole('button', { name: 'Stay signed in' }), 'sign-out confirm initial focus');
    await page.keyboard.press('Escape');
    await expect(logout).toBeHidden();
    await expectFocusOn(page, signOut, 'Sign out after Escape');
    releaseScript();
    await expect(page.getByTestId('stage-error')).toBeVisible();
    await page.unroute('**/api/pipeline/script');
  });
});
