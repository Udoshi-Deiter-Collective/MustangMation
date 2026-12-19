import { expect, test } from '@playwright/test';
import { claimsNode, ensureClaimsSignedOff } from './support/claims';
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
    await expect(page.getByRole('button', { name: 'Approve storyboard' })).toBeVisible();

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
    // Tests in this file share one workspace (serial, one DATA_DIR). The previous test's "Re-open
    // flag" rebuilds Stage 4 without a master. Without a passing master, "Render a master MP4…"
    // would keep Proceed disabled whatever the checkbox does, so render a real one (local FFmpeg,
    // a few seconds) to make the checkbox the only blocker. An identical finished render is reused.
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await page.getByTestId('render-master-button').click();
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success', { timeout: 120_000 });

    const checkbox = page.getByTestId('youtube-unlisted-checkbox');
    const proceed = page.getByTestId('proceed-to-publish-button');
    const blocked = page.getByTestId('publish-blocked-reason');
    const unlistedBlocker = blocked.getByRole('listitem').filter({ hasText: 'YouTube Unlisted Copyright Pre-Check' });

    const claimsBlocker = blocked.getByRole('listitem').filter({ hasText: /Claims haven't been signed off/ });

    // No other spec signs off Topic 013's claims (claims.spec works on its own topic), so they are unsigned here,
    // unless this very test signed them off on an earlier attempt (a CI retry): then nothing changed since.
    await expect(claimsNode(page)).toContainText(/Approved|Not signed off|Needs re-sign-off/);
    const claimsText = await claimsNode(page).innerText();
    const signedOffByEarlierAttempt = !/Not signed off|Needs re-sign-off/.test(claimsText);

    await checkbox.uncheck();
    await expect(checkbox).not.toBeChecked();
    await expect(proceed).toBeDisabled();
    await expect(claimsBlocker).toHaveCount(signedOffByEarlierAttempt ? 0 : 1);

    await ensureClaimsSignedOff(page);
    await openStage(page, 'Video Producer');
    await expect(claimsBlocker).toHaveCount(0);
    await expect(unlistedBlocker).toHaveCount(1);
    // The checkbox must be the sole blocker, or the enable assertion below would prove nothing.
    await expect(blocked.getByRole('listitem')).toHaveCount(1);

    await checkbox.check();
    await expect(checkbox).toBeChecked();
    await expect(unlistedBlocker).toHaveCount(0);
    await expect(proceed).toBeEnabled();
    await expect(blocked).toHaveCount(0);

    await checkbox.uncheck();
    await expect(proceed).toBeDisabled();
    await expect(unlistedBlocker).toHaveCount(1);

    // Drop the master so later specs see the same workspace as before: toggling the emblem
    // clears masterRender (and the unlisted flag) by design.
    const emblem = page.getByRole('checkbox', { name: /Include MustangMation corner emblem/ });
    await emblem.click();
    await emblem.click();
    await expect(blocked).toContainText('Render a master MP4');
  });

  test('a server error shows a copyable reference', async ({ page, context, baseURL }) => {
    const FAKE_ID = '0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b';
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
    // Network mock only: no test-only server route or fault toggle ships in production builds.
    await page.route('**/api/jobs', (route) =>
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

    await page.unroute('**/api/jobs');
  });
});
