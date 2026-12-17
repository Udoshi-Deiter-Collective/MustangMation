import { expect, test } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test.describe.configure({ mode: 'serial' });

test.describe('failure paths', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);
  });

  test('an unapproved storyboard cannot be rendered and the UI says why', async ({ page }) => {
    await openStage(page, 'AI Animator');
    await page.getByRole('button', { name: 'Re-open flag' }).first().click();
    await expect(page.getByRole('button', { name: 'Approve gate' })).toBeVisible();

    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('render-master-button')).toBeDisabled();
    await expect(page.getByTestId('render-blocked-reason')).toContainText('Approve the storyboard in Stage 3');

    const res = await page.request.post('/api/media/render-headless', {
      headers: { 'X-Studio-Request': '1' },
      data: {
        topicCode: '013',
        title: 'Unapproved storyboard',
        format: 'rapid-30s',
        storyboard: { verificationStatus: 'revision_requested', scenes: [] },
      },
    });
    expect(res.status()).toBe(400);
    const body = (await res.json()) as { error: string; correlationId: string };
    expect(body.error).toBe('Approve a storyboard before rendering a master.');
    expect(body.correlationId).toMatch(UUID);
    expect(res.headers()['x-correlation-id']).toBe(body.correlationId);

    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('render-master-button')).toBeEnabled();
    await expect(page.getByTestId('render-blocked-reason')).toBeHidden();
  });

  test('an unset YouTube unlisted check blocks publishing with an explanation', async ({ page }) => {
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');

    const checkbox = page.getByTestId('youtube-unlisted-checkbox');
    if (await checkbox.isChecked()) await checkbox.uncheck();

    await expect(page.getByTestId('proceed-to-publish-button')).toBeDisabled();
    await expect(page.getByTestId('publish-blocked-reason')).toContainText('YouTube Unlisted Copyright Pre-Check');

    await checkbox.check();
    // The whole blocked-reason panel disappears once no blockers remain, so count matches rather than read text.
    await expect(
      page.getByTestId('publish-blocked-reason').filter({ hasText: 'YouTube Unlisted Copyright Pre-Check' }),
    ).toHaveCount(0);
  });

  test('a server error shows a copyable reference', async ({ page, context, baseURL }) => {
    const FAKE_ID = '0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b';
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
    // Network mock only: no test-only server route or fault toggle ships in production builds.
    await page.route('**/api/media/render-headless', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        headers: { 'X-Correlation-Id': FAKE_ID },
        body: JSON.stringify({
          error: `The server could not complete this request. Details are in the server log. Reference ${FAKE_ID}.`,
          correlationId: FAKE_ID,
        }),
      }),
    );

    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await page.getByTestId('render-master-button').click();

    const notice = page.getByTestId('export-notice');
    await expect(notice).toHaveAttribute('data-severity', 'error');
    await expect(notice).toContainText('Reference');

    const chip = notice.getByTestId('error-reference');
    await expect(chip).toContainText(`Reference: ${FAKE_ID.slice(0, 8)}`);
    await chip.getByTestId('copy-error-reference').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(FAKE_ID);

    await page.unroute('**/api/media/render-headless');
  });
});
