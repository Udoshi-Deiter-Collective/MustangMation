import { expect, test, type Page } from '@playwright/test';
import { openStoryboardPanel, reopenStoryboardNote, ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

// Real server, local FFmpeg/flite only; no paid provider is ever called. Specs share one workspace.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;
const STALE_MASTER = 'Render a master MP4 from the current storyboard, narration and captions.';

const storyboardCard = (page: Page) => page.getByTestId('storyboard-approval');
const publishBlockers = (page: Page) => page.getByTestId('publish-blocked-reason');

async function editScene(page: Page, field: 'vo' | 'kinetic', suffix: string): Promise<void> {
  await openStage(page, 'AI Animator');
  await openStoryboardPanel(page,2);
  const input=page.getByRole('textbox',{name:field==='vo'?'Narration':'On-screen text',exact:true});
  await expect(input).toBeVisible();
  await input.fill(`${await input.inputValue()} ${suffix}`);
}

/** Waits until the editor's edit has been stored, so the server provenance sees it. */
async function waitForSaved(page: Page): Promise<void> {
  await page.waitForTimeout(1500);
}

test.describe('approvals and provenance', () => {
  test('the storyboard is the only approval between a script and a publishable master', async ({ page }) => {
    test.setTimeout(400_000);
    await signIn(page);
    await selectTopic013(page);
    // The sample storyboard predates tracking; re-open a flag and approve it explicitly so a real approval is recorded.
    await openStage(page, 'AI Animator');
    await reopenStoryboardNote(page);
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await expect(page.locator('h1')).toContainText('#013');
    await expect(storyboardCard(page)).toContainText('Approved by');

    const renderButton = page.getByTestId('render-master-button');
    await page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }).click();
    await expect(page.getByRole('button', { name: 'Regenerate voiceover', exact: true })).toBeEnabled({ timeout: SLOW });
    await expect(renderButton).toBeEnabled({ timeout: SLOW });
    await renderButton.click();
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });

    await expect(publishBlockers(page)).toHaveCount(0);
    await expect(page.getByTestId('proceed-to-publish-button')).toBeEnabled();
    await expect(page.getByRole('button', { name: /^Approve / })).toHaveCount(0);
  });

  test('a narration edit puts the voiceover and master out of date, not the storyboard', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
    await editScene(page, 'vo', 'Really.');
    await waitForSaved(page);
    await openStage(page, 'Video Producer');

    await expect(storyboardCard(page)).toContainText('Approved by');
    await expect(publishBlockers(page)).toContainText(STALE_MASTER);
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeVisible();
    // The preview panel gives the same reason, so match the voiceover card's own line.
    await expect(page.getByText('Narration is out of date — scene 2 changed.', { exact: true })).toBeVisible();
    await expect(page.getByTestId('render-master-button')).toHaveCount(0);
    const primary = page.locator('.btn-primary:visible');
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText('Regenerate voiceover, then render');
  });

  test('skipping the voiceover clears the stale take, and can be undone', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('render-master-button')).toHaveCount(0);
    await page.getByTestId('voiceover-skip').click();
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeHidden();
    await expect(page.getByTestId('voiceover-skipped-note')).toBeVisible();
    await expect(page.getByTestId('render-master-button')).toBeEnabled();
    await page.getByTestId('voiceover-unskip').click();
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeVisible();
    await expect(page.getByTestId('render-master-button')).toHaveCount(0);
  });

  test('stale render is refused over the API too', async ({ page }) => {
    await signIn(page);
    const res = await page.request.post('/api/jobs', {
      headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `stale-${Date.now()}` },
      data: { kind: 'render', topicId: 13 },
    });
    expect(res.status()).toBe(409);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('NARRATION_STALE');
  });

  test('regenerate then render', async ({ page }) => {
    test.setTimeout(400_000);
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    // On a clean workspace this is "Versions (2)" (v2 Current, v1 Superseded); other specs may have rendered masters first, so assert on the increase.
    const versionsButton = page.getByRole('button', { name: /^Versions \(\d+\)/ });
    await expect(versionsButton).toBeVisible();
    const countOf = async (): Promise<number> =>
      Number(/\((\d+)\)/.exec((await versionsButton.innerText()) ?? '')?.[1] ?? '0');
    const before = await countOf();
    await page.getByRole('button', { name: 'Regenerate voiceover, then render' }).click();
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeHidden({ timeout: SLOW });
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });

    await expect.poll(countOf, { timeout: SLOW }).toBe(before + 1);
    await expect(versionsButton).toContainText(`Versions (${before + 1})`);
    if ((await versionsButton.getAttribute('aria-expanded')) !== 'true') await versionsButton.click();
    await expect(page.getByText('Current').first()).toBeVisible();
    await expect(page.getByText('Superseded').first()).toBeVisible();
  });

  test('a caption edit puts only the master out of date', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    await expect(publishBlockers(page)).toHaveCount(0);

    await editScene(page, 'kinetic', 'NOW');
    await waitForSaved(page);
    await openStage(page, 'Video Producer');
    await expect(storyboardCard(page)).toContainText('Approved by');
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeHidden();
    await expect(publishBlockers(page)).toContainText(STALE_MASTER);

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('publish-blocker')).toContainText(STALE_MASTER);
  });

  test('a storyboard that needs re-approval can be re-approved from Stage 4', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await selectTopic013(page);
    // Re-opening a flag drops the storyboard's status, so its ledger approval no longer stands (P3 WR-01).
    await openStage(page, 'AI Animator');
    await reopenStoryboardNote(page);
    await waitForSaved(page);
    await openStage(page, 'Video Producer');

    const storyboard = storyboardCard(page);
    await expect(storyboard).toContainText('Needs re-approval');
    const bar = page.getByTestId('stage4-next-bar');
    await expect(page.getByTestId('render-master-button')).toHaveCount(0);
    await expect(bar).toContainText('The storyboard changed');
    const approve = bar.getByRole('button', { name: 'Approve storyboard' });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
    await expect(storyboard).toContainText('Approved by');
    await expect(approve).toHaveCount(0);
  });
});
