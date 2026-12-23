import { expect, test, type Page } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

// Real server, local FFmpeg/flite only; no paid provider is ever called. Specs share one workspace.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;
const STALE_MASTER = 'Render a master MP4 from the current storyboard, narration and captions.';

function chainNode(page: Page, label: 'Storyboard' | 'Voiceover' | 'Claims' | 'Master') {
  return page
    .locator('section[aria-labelledby="approval-chain-heading"] li')
    .filter({ has: page.getByText(label, { exact: true }) })
    .last();
}

async function editScene(page: Page, field: 'vo' | 'kinetic', suffix: string): Promise<void> {
  await openStage(page, 'AI Animator');
  const input = page.locator(`#scene-${field}-2`);
  await expect(input).toBeVisible();
  await input.fill(`${await input.inputValue()} ${suffix}`);
}

/** Waits until the editor's edit has been stored, so the server provenance sees it. */
async function waitForSaved(page: Page): Promise<void> {
  await page.waitForTimeout(1500);
}

test.describe('approvals and provenance', () => {
  test('approve the chain', async ({ page }) => {
    test.setTimeout(400_000);
    await signIn(page);
    await selectTopic013(page);
    // The sample storyboard predates tracking; re-open a flag and approve it explicitly so a real approval is recorded.
    await openStage(page, 'AI Animator');
    await page.getByRole('button', { name: 'Re-open flag' }).first().click();
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await expect(page.locator('h1')).toContainText('#013');
    await expect(chainNode(page, 'Storyboard')).toContainText('Approved');
    await expect(chainNode(page, 'Storyboard')).toContainText('Approved by');

    const voiceover = page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ });
    await voiceover.click();
    const approveVoiceover = page.getByRole('button', { name: 'Approve voiceover' });
    await expect(approveVoiceover).toBeEnabled({ timeout: SLOW });
    await approveVoiceover.click();
    await expect(page.getByText('Voiceover approved.').first()).toBeVisible();

    const renderButton = page.getByTestId('render-master-button');
    await expect(renderButton).toBeEnabled();
    await renderButton.click();
    const approveMaster = page.getByRole('button', { name: 'Approve master' });
    await expect(approveMaster).toBeEnabled({ timeout: SLOW });
    await approveMaster.click();
    await expect(page.getByText('Master approved.').first()).toBeVisible();

    // The chain reads in dependency order, Claims between Voiceover and Master.
    const labels = await page
      .locator('section[aria-labelledby="approval-chain-heading"] ol > li')
      .evaluateAll((items) =>
        items.map((li) => /^(Storyboard|Voiceover|Claims|Master)/.exec((li.textContent ?? '').trim())?.[1] ?? ''),
      );
    expect(labels).toEqual(['Storyboard', 'Voiceover', 'Claims', 'Master']);

    for (const label of ['Storyboard', 'Voiceover', 'Master'] as const) {
      await expect(chainNode(page, label)).toContainText('Approved');
    }
  });

  test('narration edit resets voiceover and master only', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
    await editScene(page, 'vo', 'Really.');
    await waitForSaved(page);
    await openStage(page, 'Video Producer');

    await expect(chainNode(page, 'Storyboard')).toContainText('Approved');
    await expect(chainNode(page, 'Voiceover')).toContainText('Needs re-approval');
    await expect(chainNode(page, 'Voiceover')).toContainText('Narration changed in scene 2');
    await expect(chainNode(page, 'Master')).toContainText('Waiting on voiceover');

    await expect(page.getByText('Narration is out of date', { exact: true })).toBeVisible();
    await expect(page.getByText(/scene 2 changed/)).toBeVisible();
    await expect(page.getByTestId('render-master-button')).toBeDisabled();
    const primary = page.locator('.btn-primary:visible');
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText('Regenerate voiceover, then render');
  });

  test('skipping the voiceover clears the stale take, and can be undone', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('render-master-button')).toBeDisabled();
    await page.getByTestId('voiceover-skip').click();
    await expect(chainNode(page, 'Voiceover')).toContainText('Skipped');
    await expect(page.getByText('Narration is out of date', { exact: true })).toBeHidden();
    await expect(page.getByTestId('voiceover-skipped-note')).toBeVisible();
    await expect(page.getByTestId('render-master-button')).toBeEnabled();
    await page.getByTestId('voiceover-unskip').click();
    await expect(chainNode(page, 'Voiceover')).toContainText('Needs re-approval');
    await expect(page.getByTestId('render-master-button')).toBeDisabled();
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

  test('caption edit resets only the master', async ({ page }) => {
    test.setTimeout(400_000);
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Video Producer');
    // Re-approve what the previous steps reset so only the caption edit changes anything.
    for (const name of ['Approve voiceover', 'Approve master']) {
      const button = page.getByRole('button', { name });
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled({ timeout: SLOW });
      await button.click();
    }
    await expect(chainNode(page, 'Master')).toContainText('Approved');

    await editScene(page, 'kinetic', 'NOW');
    await waitForSaved(page);
    await openStage(page, 'Video Producer');
    await expect(chainNode(page, 'Voiceover')).toContainText('Approved');
    await expect(chainNode(page, 'Master')).toContainText('Needs re-approval');
    await expect(chainNode(page, 'Master')).toContainText('Captions changed after the master was approved.');

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('publish-blocker')).toContainText(STALE_MASTER);
  });

  test('a storyboard that needs re-approval can be re-approved from Stage 4', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await selectTopic013(page);
    // Re-opening a flag drops the storyboard's status, so its ledger approval no longer stands (P3 WR-01).
    await openStage(page, 'AI Animator');
    await page.getByRole('button', { name: 'Re-open flag' }).first().click();
    await waitForSaved(page);
    await openStage(page, 'Video Producer');

    const storyboard = chainNode(page, 'Storyboard');
    await expect(storyboard).toContainText('Needs re-approval');
    await expect(page.getByTestId('render-master-button')).toBeDisabled();
    await expect(page.getByTestId('render-blocked-reason')).toContainText('storyboard');
    const approve = storyboard.getByRole('button', { name: 'Approve storyboard' });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
    await expect(storyboard).toContainText('Approved by');
    await expect(storyboard.getByRole('button', { name: 'Approve storyboard' })).toHaveCount(0);
  });
});
