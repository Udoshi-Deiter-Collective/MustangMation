import { expect, test, type Page } from '@playwright/test';
import { ensureStoryboardApproved, openJobsTrayFromMenu, openStage, selectTopic013, signIn, signInFresh } from './support/studio';

// Real server, local FFmpeg/flite only; no paid provider is ever called. Specs share one workspace.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;

async function openProducer(page: Page): Promise<void> {
  await signIn(page);
  await selectTopic013(page);
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  await expect(page.locator('h1')).toContainText('#013');
}

/** Starts a render that is really running: a new take when an identical one already finished. */
async function startRender(page: Page): Promise<string> {
  const panel = page.getByTestId('render-job-panel');
  if (await panel.isVisible()) {
    const newTake = panel.getByRole('button', { name: 'New take' }).first();
    if (await newTake.isVisible()) {
      await newTake.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Make new take' }).click();
      await expect(panel.getByRole('button', { name: 'Cancel job' })).toBeVisible({ timeout: 30_000 });
      return jobId(page);
    }
  }
  const button = page.getByTestId('render-master-button');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(panel).toBeVisible({ timeout: 30_000 });
  return jobId(page);
}

async function jobId(page: Page): Promise<string> {
  const id = page.getByTestId('render-job-panel').locator('span.font-mono').first();
  await expect(id).toBeVisible();
  return (await id.innerText()).trim();
}

/** Cleans up so a render never keeps running into the next spec. */
async function cancelIfRunning(page: Page): Promise<void> {
  const cancel = page.getByTestId('render-job-panel').getByRole('button', { name: 'Cancel job' });
  if (await cancel.isVisible()) {
    await cancel.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel job' }).click();
  }
}

test.describe('jobs UI', () => {
  test('jobs indicator and tray follow a render', async ({ page }) => {
    test.setTimeout(300_000);
    await openProducer(page);
    await startRender(page);

    await expect(page.getByTestId('user-menu-jobs-badge')).toHaveAttribute('aria-label', 'Jobs: 1 active', { timeout: 30_000 });
    await openJobsTrayFromMenu(page);
    const tray = page.getByRole('dialog', { name: 'Jobs' });
    await expect(tray.getByRole('list', { name: 'Active jobs' }).getByText('Master render · 013')).toBeVisible();
    const panel = page.getByTestId('render-job-panel');
    await expect(panel.getByRole('list', { name: 'Steps' })).toBeVisible();

    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    const recent = tray.getByRole('list', { name: 'Recent jobs' });
    await expect(recent.getByText('Master render · 013').first()).toBeVisible();
    await expect(recent.getByText('Done').first()).toBeVisible();

    await recent.getByRole('button', { name: 'Open topic' }).first().click();
    await expect(tray).toBeHidden();
    await expect(page.locator('h1')).toContainText('#013');
  });

  test('progress survives a reload', async ({ page }) => {
    test.setTimeout(300_000);
    await openProducer(page);
    const id = await startRender(page);
    await expect(page.getByTestId('render-job-panel')).toContainText(/Narration|Captions|Encoding|QA checks/, { timeout: 60_000 });

    await page.reload();
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    const panel = page.getByTestId('render-job-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(id)).toBeVisible();
    await expect(panel.getByText('Done in')).toBeVisible({ timeout: SLOW });
  });

  test('the starter can cancel a render', async ({ page }) => {
    test.setTimeout(300_000);
    await openProducer(page);
    await startRender(page);
    const panel = page.getByTestId('render-job-panel');
    await panel.getByRole('button', { name: 'Cancel job' }).click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('button', { name: 'Keep job' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel job' }).click();
    await expect(page.getByText('Job cancelled.').first()).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText('Cancelled by', { timeout: 60_000 });
  });

  test('tray dialogs keep keyboard focus and hand it back (P3 WR-10)', async ({ page }) => {
    test.setTimeout(300_000);
    await openProducer(page);

    // Once an earlier test has rendered a master, the monitor shows it and hides the storyboard overlays.
    const storyboardView = page.getByRole('button', { name: /^Storyboard/ }).and(page.locator('.ember-segmented-btn'));
    if (await storyboardView.isVisible()) await storyboardView.click();

    // A click outside closes the tray and leaves focus on what was clicked.
    await openJobsTrayFromMenu(page);
    const tray = page.getByRole('dialog', { name: 'Jobs' });
    await expect(tray).toBeVisible();
    const outside = page.getByRole('button', { name: 'Safe Zone', exact: true });
    await outside.click();
    await expect(tray).toBeHidden();
    await page.waitForTimeout(200);
    await expect(outside).toBeFocused();

    // A forced render is always new work, so there is a running job to cancel (a plain submit may dedup).
    const started = await page.request.post('/api/jobs', {
      data: { kind: 'render', topicId: 13, force: true },
      headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `e2e-focus-${Date.now()}` },
    });
    expect(started.status()).toBe(202);
    const id = ((await started.json()) as { job: { id: string } }).job.id;
    await openJobsTrayFromMenu(page);
    const row = tray.locator(`[data-job-id="${id}"]`);
    await row.getByRole('button', { name: 'Cancel job' }).click({ timeout: 30_000 });
    const dialog = page.getByRole('alertdialog');
    const keep = dialog.getByRole('button', { name: 'Keep job' });
    const confirm = dialog.getByRole('button', { name: 'Cancel job' });
    await expect(keep).toBeFocused();
    // Tab cycles inside the dialog and reaches the confirm button.
    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(keep).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page.getByText('Job cancelled.').first()).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toBeHidden();
    // The row's Cancel job button is gone, so focus lands on its Open topic.
    await expect(tray.locator(`[data-job-id="${id}"]`).getByRole('button', { name: 'Open topic' })).toBeFocused();
  });

  test('another account can neither see nor cancel the job', async ({ page, browser }) => {
    test.setTimeout(300_000);
    await openProducer(page);
    const { context, page: editor } = await signInFresh(browser, 'editor');
    try {
      // A local render only runs for a few seconds, so submit through the API and cancel at once.
      const started = await page.request.post('/api/jobs', {
        data: { kind: 'render', topicId: 13, force: true },
        headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `e2e-owner-${Date.now()}` },
      });
      expect(started.status()).toBe(202);
      const id = ((await started.json()) as { job: { id: string } }).job.id;

      // Jobs belong to the account workspace they were started in: for the editor's account this job does not exist,
      // so cancelling, reading and listing it all answer as for an unknown job (404), never 403.
      const res = await editor.request.post(`/api/jobs/${id}/cancel`, { headers: { 'X-Studio-Request': '1' } });
      expect(res.status()).toBe(404);
      expect(((await res.json()) as { code: string }).code).toBe('JOB_NOT_FOUND');
      expect((await editor.request.get(`/api/jobs/${id}`)).status()).toBe(404);
      const listed = (await (await editor.request.get('/api/jobs')).json()) as { active: { id: string }[]; recent: { id: string }[] };
      expect([...listed.active, ...listed.recent].map((j) => j.id)).not.toContain(id);
      expect((await page.request.get(`/api/jobs/${id}`)).status()).toBe(200);

      // The editor's tray never shows the other account's job.
      await openJobsTrayFromMenu(editor);
      const dialog = editor.getByRole('dialog', { name: 'Jobs' });
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      await expect(dialog.locator(`[data-job-id="${id}"]`)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('a duplicate submission joins the running job', async ({ page }) => {
    test.setTimeout(300_000);
    await openProducer(page);
    const post = (data: Record<string, unknown>) =>
      page.request.post('/api/jobs', {
        data,
        headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `e2e-dup-${Date.now()}-${Math.random()}` },
      });
    const first = await post({ kind: 'render', topicId: 13, force: true });
    expect(first.status()).toBe(202);
    const id = ((await first.json()) as { job: { id: string } }).job.id;

    const res = await post({ kind: 'render', topicId: 13 });
    expect(res.status()).toBe(202);
    const body = (await res.json()) as { job: { id: string }; deduplicated: string | null };
    expect(body.deduplicated).toBe('running');
    expect(body.job.id).toBe(id);
  });
});
