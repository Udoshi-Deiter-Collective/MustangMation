import { expect, test, type Locator, type Page } from '@playwright/test';
import { createSampleCopyTopic, removeSampleCopyTopic } from './support/sampleTopic';
import { expectFocusOn, pressUntilFocused } from './support/keyboard';
import { expectNoSeriousViolations } from './support/axe';
import { signIn, studioCredentials, type StageName } from './support/studio';

// D-13 / A11Y-01: the critical path is completable with the keyboard alone, and every overlay hands focus back.
// Test bodies use only page.keyboard.* plus the helpers; the pointer-free rule is checked by a grep in the plan.
// Real server, local FFmpeg and flite; no paid provider is called.
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const SLOW = 180_000;
const ONBOARDING_KEY = 'mustangmation_studio_onboarding_v1';

let topicCode = '';
let sourcesTopicCode = '';
let hasKeyboardMaster = false;

/** Tab forward, then backward, until `target` has focus. The DOM order of sidebar, header and main differs per step. */
async function reach(page: Page, target: Locator): Promise<void> {
  // Move toward the control in DOM order. This keeps a long queue or timing grid out of the
  // path when returning to the sidebar. Only real Tab presses change focus.
  await expect(target).toBeVisible();
  const backwards = await target.evaluate((el) => {
    const active = document.activeElement;
    return !!active && active !== document.body && Boolean(active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
  });
  try {
    await pressUntilFocused(page, target, { key: backwards ? 'Shift+Tab' : 'Tab', max: 120 });
  } catch (err) {
    // A focused target without a visible ring is a finding, not a reason to keep looking.
    if (!(err instanceof Error && err.message.startsWith('Target not focused'))) throw err;
    await pressUntilFocused(page, target, { key: backwards ? 'Tab' : 'Shift+Tab', max: 900 });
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
  // The five stages fold away under "Active production" on the other screens.
  if (!(await button.isVisible())) await activate(page, page.getByTestId('sidebar-active-production-toggle'));
  const alreadyThere = (await button.getAttribute('aria-current')) === 'page';
  await activate(page, button);
  // Re-activating the open stage is not a route change, so only a real change moves focus to the heading.
  if (!alreadyThere) await expectFocusOn(page, page.locator('#stage-heading'), `${name} heading`);
}

function accountButton(page: Page): Locator {
  return page.getByRole('button', { name: /^Account: / });
}

/** Jobs, Admin and Sign out live in the account menu. */
async function chooseFromAccountMenu(page: Page, item: Locator): Promise<void> {
  await activate(page, accountButton(page));
  await expect(page.getByRole('menu', { name: 'Account menu' })).toBeVisible();
  await pressUntilFocused(page, item, { key: 'ArrowDown', max: 12 });
  await page.keyboard.press('Enter');
}

function topicRow(page: Page, code: string): Locator {
  return page.getByRole('row').filter({ has: page.getByRole('cell', { name: code, exact: true }) }).first();
}

async function selectBrief(page: Page, code: string) {
  const search = page.getByRole('searchbox', { name: 'Search topics' });
  await reach(page, search);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(code);
  await activate(page, topicRow(page, code));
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
    hasKeyboardMaster = false;
    topicCode = await createSampleCopyTopic(browser, 'Keyboard e2e');
    sourcesTopicCode = await createSampleCopyTopic(browser, 'Keyboard overlays');
  });

  test.afterAll(async ({ browser }) => {
    await removeSampleCopyTopic(browser, topicCode);
    await removeSampleCopyTopic(browser, sourcesTopicCode);
  });

  test('keyboard-only: sign-in to publish-ready', async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const { email, password } = studioCredentials('admin');
    await suppressOnboarding(page);
    await page.goto('/production');
    await expect(page.locator('input[name="email"]')).toBeVisible();

    // Sign-in: Tab to Email, type, Tab to Password, type, Enter.
    await reach(page, page.locator('input[name="email"]'));
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await expectFocusOn(page, page.locator('input[name="password"]'), 'password field');
    await page.keyboard.type(password);
    await page.keyboard.press('Enter');
    await expect(accountButton(page)).toBeVisible();

    // Topic selection from The List.
    await goToStage(page, 'The List');
    await selectBrief(page, topicCode);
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
    const approveStoryboard = page.getByTestId('stage3-next-bar').getByRole('button', { name: /^Approve/ });
    await activate(page, approveStoryboard);
    await expect(page.getByText('Storyboard approved.').first()).toBeVisible();

    // Stage 4: voiceover, word timings, render.
    await goToStage(page, 'Video Producer');
    await activate(page, page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }));
    await expect(page.getByRole('button', { name: 'Regenerate voiceover', exact: true })).toBeEnabled({ timeout: SLOW });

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
    // One button carries the stage's next step, so it keeps focus while it turns into "Continue to publish".
    const barAction = page.getByTestId('stage4-next-bar').locator('.btn-primary');
    await expectFocusOn(page, barAction, 'main button stays focused after the render starts');
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    await expect(page.getByText('File QA').first()).toBeVisible();
    await expectNoSeriousViolations(page, testInfo, { label: 'keyboard stage4 after render', mode: 'gate' });

    // Stage 5 opens from the bar with focus on its heading, and Mark published works from the keyboard.
    const proceed = page.getByTestId('proceed-to-publish-button');
    await expect(proceed).toBeEnabled({ timeout: SLOW });
    await activate(page, proceed);
    await expectFocusOn(page, page.locator('#stage-heading'), 'Stage 5 heading');
    const markPublished = page.getByRole('button', { name: 'Mark published' });
    await activate(page, markPublished);
    await expect(page.getByText(`Marked Topic #${topicCode} as published.`).first()).toBeVisible();
    await expect(markPublished).toBeHidden({ timeout: 30_000 });
    hasKeyboardMaster = true;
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

    // Citation form on the second topic (no sources yet).
    await selectBrief(page, sourcesTopicCode);
    await goToStage(page, 'AI Script Writer');
    const addSource = page.getByTestId('citation-add').first();
    await activate(page, addSource);
    await expectFocusOn(page, page.getByLabel('URL', { exact: true }), 'citation form initial focus');
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('URL', { exact: true })).toHaveCount(0);
    await expectFocusOn(page, page.getByTestId('citation-add').first(), 'Add source after Escape');

    // The cost dialog requires a finished job. A focused run or retry has a fresh project.
    await goToStage(page, 'The List');
    await selectBrief(page, topicCode);
    if (!hasKeyboardMaster) {
      await goToStage(page, 'AI Animator');
      await activate(page, page.getByTestId('stage3-next-bar').getByRole('button', { name: /^Approve/ }));
      await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
      await goToStage(page, 'Video Producer');
      const render = page.getByTestId('render-master-button');
      await expect(render).toBeEnabled({ timeout: SLOW });
      await activate(page, render);
      await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    } else {
      await goToStage(page, 'Video Producer');
    }
    const tray = page.getByRole('dialog', { name: 'Jobs' });
    const jobsButton = accountButton(page);
    const jobsItem = page.getByTestId('menu-jobs-item');
    await chooseFromAccountMenu(page, jobsItem);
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
    await chooseFromAccountMenu(page, jobsItem);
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
    await chooseFromAccountMenu(page, page.getByRole('menuitem', { name: /^Sign out$/ }));
    const logout = page.getByRole('alertdialog', { name: 'Sign out during active work?' });
    await expect(logout).toBeVisible();
    await expectFocusOn(page, logout.getByRole('button', { name: 'Stay signed in' }), 'sign-out confirm initial focus');
    await page.keyboard.press('Escape');
    await expect(logout).toBeHidden();
    await expectFocusOn(page, jobsButton, 'Account button after Escape');
    releaseScript();
    await expect(page.getByTestId('stage-error')).toBeVisible();
    await page.unroute('**/api/pipeline/script');
  });
});
