import { expect, test } from '@playwright/test';
import { claimsNode } from './support/claims';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

// Credential-free: the sample run's stats are unsourced and its send line contains "always".
// `.invalid` never resolves, so the link check reports "address not found" without internet.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;
const SOURCE_URL = 'https://source.invalid/report';

test.describe('claims review and sign-off', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
  });

  test('sources, flag acknowledgement and sign-off', async ({ page }) => {
    test.setTimeout(240_000);
    await ensureStoryboardApproved(page);

    await openStage(page, 'AI Script Writer');
    const addSource = page.getByTestId('citation-add').first();
    await expect(addSource).toBeVisible();
    await addSource.click();
    await page.getByLabel('URL', { exact: true }).fill(SOURCE_URL);
    await page.getByLabel('Publisher or page title').fill('Test Publisher');
    await page.getByLabel('Date', { exact: true }).fill(new Date().toISOString().slice(0, 10));
    await page.getByRole('radio', { name: 'Accessed' }).check();
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.getByText('Source saved.').first()).toBeVisible();
    await expect(page.getByTestId('citation-row').first()).toContainText('Added by');
    await expect(page.getByTestId('stat-unsourced').first()).toBeVisible();
    // Let the workspace save land so the server-side claims review sees the new source.
    await page.waitForTimeout(2500);

    await openStage(page, 'Video Producer');
    await expect(claimsNode(page)).not.toContainText('Approved');
    await claimsNode(page).getByRole('button', { name: 'Review claims' }).click();
    const sheet = page.getByTestId('claims-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('claims-stat').first()).toBeVisible();
    await expect(sheet.getByTestId('claims-link-status').first()).toContainText('Dead link · address not found', { timeout: 60_000 });
    await expect(sheet.getByText('Accepted without a source')).toBeVisible();
    await expect(sheet.getByTestId('claims-flag').first()).toContainText('Needs decision');

    const signoff = sheet.getByTestId('claims-signoff');
    await expect(signoff).toBeDisabled();
    await expect(sheet.getByText('Resolve 1 claim flag before signing off.')).toBeVisible();

    await sheet.getByRole('button', { name: 'Acknowledge flag…' }).first().click();
    await sheet.getByLabel('Why is this wording acceptable?').fill('Reviewed with the editor; wording is acceptable here.');
    await sheet.getByRole('button', { name: 'Save acknowledgement' }).click();
    await expect(sheet.getByTestId('claims-flag').first()).toContainText('Acknowledged by');

    // The dead link does not block sign-off (D-04).
    await expect(signoff).toBeEnabled();
    await signoff.click();
    await expect(page.getByText('Claims signed off.').first()).toBeVisible();
    await expect(claimsNode(page)).toContainText('Approved');
  });

  test('a source change after sign-off needs a new sign-off, the storyboard stays approved', async ({ page }) => {
    test.setTimeout(120_000);
    await openStage(page, 'AI Script Writer');
    await page.getByRole('button', { name: /^Replace source for/ }).first().click();
    await page.getByLabel('Publisher or page title').fill('Test Publisher Revised');
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.getByText('Source saved.').first()).toBeVisible();
    await page.waitForTimeout(1500);

    await openStage(page, 'Video Producer');
    await expect(claimsNode(page)).toContainText('Needs re-sign-off');
    await expect(claimsNode(page)).toContainText('Research sources changed');
    await expect(
      page.locator('section[aria-labelledby="approval-chain-heading"] li').filter({ has: page.getByText('Storyboard', { exact: true }) }).last(),
    ).toContainText('Approved');

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('claims-blocker')).toContainText('Claims need re-sign-off.');
  });

  test('a word-timing save resets the master and leaves claims alone', async ({ page }) => {
    test.setTimeout(400_000);
    await openStage(page, 'Video Producer');
    // Moving word 1 earlier cannot overlap a neighbour. Needs a rendered master with approved voiceover; local FFmpeg renders in seconds.
    const voiceover = page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ });
    if (await voiceover.isVisible()) await voiceover.click();
    const approveVoiceover = page.getByRole('button', { name: 'Approve voiceover' });
    if (await approveVoiceover.isVisible()) {
      await expect(approveVoiceover).toBeEnabled({ timeout: SLOW });
      await approveVoiceover.click();
    }
    const staleVoiceover = page.getByRole('button', { name: 'Regenerate voiceover, then render' });
    if (await staleVoiceover.isVisible()) {
      await staleVoiceover.click();
      await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    }
    const render = page.getByTestId('render-master-button');
    if (await render.isEnabled()) {
      await render.click();
      await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    }
    const approveMaster = page.getByRole('button', { name: 'Approve master' });
    await expect(approveMaster).toBeEnabled({ timeout: SLOW });
    await approveMaster.click();
    await expect(page.getByText('Master approved.').first()).toBeVisible();
    const claimsBefore = await claimsNode(page).innerText();

    await page.getByRole('button', { name: 'Caption word timings' }).click();
    const rows = page.getByTestId('word-row');
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    await rows.first().getByRole('button', { name: /^Move .* earlier by/ }).click();
    await page.getByRole('button', { name: 'Save timings' }).click();
    await expect(page.getByText('Timings saved. The master needs a new render.').first()).toBeVisible();

    const master = page
      .locator('section[aria-labelledby="approval-chain-heading"] li')
      .filter({ has: page.getByText('Master', { exact: true }) })
      .last();
    await expect(master).toContainText('Captions changed after the master was approved.');
    expect(await claimsNode(page).innerText()).toBe(claimsBefore);
  });
});
