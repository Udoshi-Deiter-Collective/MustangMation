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
    // Tests in this file share one workspace (serial, one DATA_DIR). The previous test's "Re-open
    // flag" rebuilds Stage 4 without a master, and isolated runs start with none. Without a passing
    // master, "Render a master MP4…" would keep Proceed disabled whatever the checkbox does, so give
    // the run a passing master (network mock, no FFmpeg cost) to make the checkbox the only blocker.
    await page.route('**/api/media/render-headless', async (route) => {
      const { format } = route.request().postDataJSON() as { format: string };
      const durationSec = format === 'crosspost-65s' ? 65 : 30;
      const passing = (id: string, label: string) => ({ id, label, passed: true, measured: 'ok', requirement: label });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          filename: 'VID_013_e2e_mock_master.mp4',
          downloadUrl: '/api/media/download/013/VID_013_e2e_mock_master.mp4',
          narration: 'local-synthesis',
          source: 'studio-render',
          report: {
            filename: 'VID_013_e2e_mock_master.mp4',
            sizeBytes: 20_000_000,
            durationSec,
            width: 1080,
            height: 1920,
            fps: 30,
            videoCodec: 'h264',
            audioCodec: 'aac',
            videoBitrateMbps: 6.2,
            maxSilenceSec: 0.2,
            qaChecks: [
              passing('duration', 'Duration'),
              passing('resolution', 'Resolution'),
              passing('fps', 'Frame rate'),
              passing('codec', 'Codec'),
              passing('bitrate', 'Bitrate'),
              passing('silence', 'Silence'),
            ],
            passedAllHardChecks: true,
          },
        }),
      });
    });

    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await page.getByTestId('render-master-button').click();
    await expect(page.getByTestId('export-notice')).toHaveAttribute('data-severity', 'success');
    await page.unroute('**/api/media/render-headless');

    const checkbox = page.getByTestId('youtube-unlisted-checkbox');
    const proceed = page.getByTestId('proceed-to-publish-button');
    const blocked = page.getByTestId('publish-blocked-reason');
    const unlistedBlocker = blocked.getByRole('listitem').filter({ hasText: 'YouTube Unlisted Copyright Pre-Check' });

    await checkbox.uncheck();
    await expect(checkbox).not.toBeChecked();
    await expect(proceed).toBeDisabled();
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

    // Drop the mocked master so later specs see the same workspace as before: toggling the emblem
    // clears masterRender (and the unlisted flag) by design.
    const emblem = page.getByRole('checkbox', { name: /Include Mustangmation corner emblem/ });
    await emblem.click();
    await emblem.click();
    await expect(blocked).toContainText('Render a master MP4');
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
