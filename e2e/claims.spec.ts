import { expect, test, type Page } from '@playwright/test';
import { claimsNode, createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/claims';
import { ensureStoryboardApproved, openStage, signIn } from './support/studio';

// Credential-free: the sample run's stats are unsourced and its send line contains "always".
// `.invalid` never resolves, so the link check reports "address not found" without internet.
//
// The suite works on a topic of its own (a fresh copy of the Topic 013 sample, created in beforeAll), so:
// - a CI retry, which re-runs the whole serial group and its beforeAll, starts from a clean topic rather than one an
//   earlier attempt already signed off, acknowledged and edited;
// - no other spec depends on, or is affected by, what this suite signs off.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;
const SOURCE_URL = 'https://source.invalid/report';

let topicCode = '';

function chainNode(page: Page, label: 'Storyboard' | 'Voiceover' | 'Master') {
  return page
    .locator('section[aria-labelledby="approval-chain-heading"] li')
    .filter({ has: page.getByText(label, { exact: true }) })
    .last();
}

/** `Review claims` is enabled only once this browser's edits have reached the server (WR-05): a save-landed signal. */
async function waitForEditsSaved(page: Page): Promise<void> {
  await expect(claimsNode(page).getByRole('button', { name: 'Review claims' })).toBeEnabled({ timeout: 30_000 });
}

test.describe('claims review and sign-off', () => {
  test.beforeAll(async ({ browser }) => {
    topicCode = await createSampleCopyTopic(browser, 'Claims e2e');
  });

  // Leave the workspace as it was found: later specs (e.g. the catalogue checks) expect only the 013 sample.
  test.afterAll(async ({ browser }) => {
    await removeSampleCopyTopic(browser, topicCode);
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await selectTopic(page, topicCode);
  });

  test('sources, flag acknowledgement and sign-off', async ({ page }) => {
    test.setTimeout(240_000);
    // The sample storyboard predates tracking; re-open a flag and approve it so the ledger records a real approval.
    await openStage(page, 'AI Animator');
    await page.getByRole('button', { name: 'Re-open flag' }).first().click();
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

    // The same URL again on the same stat is refused with the UI-SPEC copy (WR-03).
    await page.getByTestId('citation-add').first().click();
    await page.getByLabel('URL', { exact: true }).fill(SOURCE_URL);
    await page.getByLabel('Publisher or page title').fill('Duplicate');
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.locator('.field-helper', { hasText: 'That source is already listed.' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('citation-row')).toHaveCount(1);

    await openStage(page, 'Video Producer');
    await waitForEditsSaved(page);
    await expect(claimsNode(page)).toContainText('Not signed off');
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
    await expect(claimsNode(page)).not.toContainText(/Not signed off|Needs re-sign-off/);
  });

  test('a source change after sign-off needs a new sign-off, the storyboard stays approved', async ({ page }) => {
    test.setTimeout(120_000);
    await openStage(page, 'AI Script Writer');
    await page.getByRole('button', { name: /^Replace source for/ }).first().click();
    await page.getByLabel('Publisher or page title').fill('Test Publisher Revised');
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.getByText('Source saved.').first()).toBeVisible();

    await openStage(page, 'Video Producer');
    await waitForEditsSaved(page);
    await expect(claimsNode(page)).toContainText('Needs re-sign-off');
    await expect(claimsNode(page)).toContainText('Research sources changed');
    await expect(chainNode(page, 'Storyboard')).toContainText('Approved');

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('claims-blocker')).toContainText('Claims need re-sign-off.');
  });

  test('a word-timing save resets the master and leaves claims alone', async ({ page }) => {
    test.setTimeout(400_000);
    await openStage(page, 'Video Producer');
    // A stable Stage 4 anchor first, so nothing below runs against a half-hydrated page.
    await expect(page.getByTestId('render-master-button')).toBeVisible();
    await expect(chainNode(page, 'Storyboard')).toContainText('Approved');

    // This topic never had a voiceover: generate the free local one (no paid call), approve it, render, approve.
    await page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }).click();
    const approveVoiceover = page.getByRole('button', { name: 'Approve voiceover' });
    await expect(approveVoiceover).toBeEnabled({ timeout: SLOW });
    await approveVoiceover.click();
    await expect(page.getByText('Voiceover approved.').first()).toBeVisible();

    const render = page.getByTestId('render-master-button');
    await expect(render).toBeEnabled();
    await render.click();
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    const approveMaster = page.getByRole('button', { name: 'Approve master' });
    await expect(approveMaster).toBeEnabled({ timeout: SLOW });
    await approveMaster.click();
    await expect(page.getByText('Master approved.').first()).toBeVisible();
    // Compare settled states only: the transient "Saving your latest edits…" helper is not part of the claims state.
    await waitForEditsSaved(page);
    const claimsBefore = await claimsNode(page).innerText();

    // Moving word 1 earlier cannot overlap a neighbour.
    await page.getByRole('button', { name: 'Caption word timings' }).click();
    const rows = page.getByTestId('word-row');
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    await rows.first().getByRole('button', { name: /^Move .* earlier by/ }).click();
    await page.getByRole('button', { name: 'Save timings' }).click();
    await expect(page.getByText('Timings saved. The master needs a new render.').first()).toBeVisible();

    await expect(chainNode(page, 'Master')).toContainText('Captions changed after the master was approved.');
    await waitForEditsSaved(page);
    expect(await claimsNode(page).innerText()).toBe(claimsBefore);
  });
});
