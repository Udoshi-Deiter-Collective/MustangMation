import { expect, test } from '@playwright/test';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { reopenStoryboardNote, ensureStoryboardApproved, openStage, signIn } from './support/studio';

// Sources are notes for the editor: they are kept, and they never stop a publish.
// The suite works on a topic of its own, so a CI retry starts clean and no other spec is affected.
test.describe.configure({ mode: 'serial' });

const SLOW = 180_000;
const SOURCE_URL = 'https://source.invalid/report';

let topicCode = '';

test.describe('sources and caption timings', () => {
  test.beforeAll(async ({ browser }) => {
    topicCode = await createSampleCopyTopic(browser, 'Sources e2e');
  });

  // Leave the workspace as it was found: later specs (e.g. the catalogue checks) expect only the 013 sample.
  test.afterAll(async ({ browser }) => {
    await removeSampleCopyTopic(browser, topicCode);
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await selectTopic(page, topicCode);
  });

  test('a source can be added and replaced, and the same link is refused twice', async ({ page }) => {
    await openStage(page, 'AI Script Writer');
    await page.getByTestId('citation-add').first().click();
    await page.getByLabel('URL', { exact: true }).fill(SOURCE_URL);
    await page.getByLabel('Publisher or page title').fill('Test Publisher');
    await page.getByLabel('Date', { exact: true }).fill(new Date().toISOString().slice(0, 10));
    await page.getByRole('radio', { name: 'Accessed' }).check();
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.getByText('Source saved.').first()).toBeVisible();
    await expect(page.getByTestId('citation-row').first()).toContainText('Added by');
    await expect(page.getByTestId('stat-unsourced').first()).toBeVisible();

    await page.getByTestId('citation-add').first().click();
    await page.getByLabel('URL', { exact: true }).fill(SOURCE_URL);
    await page.getByLabel('Publisher or page title').fill('Duplicate');
    await page.getByRole('button', { name: 'Save source' }).click();
    const duplicate = 'That source is already listed.';
    const url = page.getByLabel('URL', { exact: true });
    await expect(url).toHaveAttribute('aria-invalid', 'true');
    await expect(url).toHaveAccessibleDescription(duplicate);
    await expect(page.locator('p').filter({ hasText: duplicate })).toBeVisible();
    await expect(page.getByTestId('live-assertive')).toHaveText(duplicate);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('citation-row')).toHaveCount(1);

    await page.getByRole('button', { name: /^Replace source for/ }).first().click();
    await page.getByLabel('Publisher or page title').fill('Test Publisher Revised');
    await page.getByRole('button', { name: 'Save source' }).click();
    await expect(page.getByTestId('citation-row').first()).toContainText('Test Publisher Revised');
  });

  test('stats without a source do not block publishing; a caption timing change does need a new render', async ({ page }) => {
    test.setTimeout(400_000);
    await openStage(page, 'AI Animator');
    await reopenStoryboardNote(page);
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    const render = page.getByTestId('render-master-button');
    await page.getByRole('button', { name: /^(Generate|Regenerate) voiceover$/ }).click();
    await expect(page.getByRole('button', { name: 'Regenerate voiceover', exact: true })).toBeEnabled({ timeout: SLOW });
    await expect(render).toBeEnabled({ timeout: SLOW });
    await render.click();
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: SLOW });
    const blocked = page.getByTestId('publish-blocked-reason');
    await expect(blocked).toHaveCount(0);

    // Moving word 1 earlier cannot overlap a neighbour.
    await page.getByRole('button', { name: 'Caption word timings' }).click();
    const rows = page.getByTestId('word-row');
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    await rows.first().getByRole('button', { name: /^Move .* earlier by/ }).click();
    await page.getByRole('button', { name: 'Save timings' }).click();
    await expect(page.getByText('Timings saved. The master needs a new render.').first()).toBeVisible();
    await expect(blocked).toContainText('Render a master MP4 from the current storyboard, narration and captions.');
    await expect(page.getByTestId('storyboard-approval')).toContainText('Approved by');
  });
});
