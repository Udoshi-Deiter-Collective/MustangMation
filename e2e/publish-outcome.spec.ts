import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { MasterRenderResult } from '../src/types/media';
import type { PublishReceipt } from '../src/types/pipeline';
import type { TopicProvenance } from '../src/types/provenance';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { openStage, signIn } from './support/studio';

const receipt = (over: Pick<PublishReceipt, 'platform' | 'platformId' | 'status' | 'externalPostId'>): PublishReceipt => ({
  id: `zn_${over.platformId}`, publishedAt: new Date().toISOString(), ...over,
});
const RECEIPTS: PublishReceipt[] = [
  receipt({ platform: 'YouTube Shorts', platformId: 'youtube', status: 'unlisted_checking', externalPostId: 'abcdefghijk' }),
  receipt({ platform: 'TikTok', platformId: 'tiktok', status: 'draft', externalPostId: 'v_inbox' }),
  receipt({ platform: 'Instagram Reels', platformId: 'instagram', status: 'published', externalPostId: '1' }),
  receipt({ platform: 'Facebook Reels', platformId: 'facebook', status: 'published', externalPostId: '2' }),
];
let topicCode = '';

test.beforeAll(async ({ browser }) => { topicCode = await createSampleCopyTopic(browser, 'Publish outcome e2e'); });
test.afterAll(async ({ browser }) => { await removeSampleCopyTopic(browser, topicCode); });

test('publishing says what is live and how to finish the rest', async ({ page }) => {
  const filename = `VID_${topicCode}_master.mp4`;
  const masterRender = {
    filename, downloadUrl: `/api/media/download/${topicCode}/${filename}`, narration: 'local-narration', source: 'studio-render',
    report: {
      filename, sizeBytes: 1, durationSec: 30, width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac',
      videoBitrateMbps: 6, maxSilenceSec: 0, passedAllHardChecks: true, qaSchema: 'measured-1', qaChecks: [],
    },
  } as unknown as MasterRenderResult;
  // Everything a publish depends on is answered here, so no platform is ever contacted.
  await page.route('**/api/settings/summary', async (route) => {
    const body = (await (await route.fetch()).json()) as Record<string, unknown>;
    await route.fulfill({ json: { ...body, publishTransport: 'zernio', platformReadiness: { youtube: true, tiktok: true, instagram: true, facebook: true } } });
  });
  await page.route('**/api/topics/*/provenance', async (route) => {
    const body = (await (await route.fetch()).json()) as TopicProvenance;
    await route.fulfill({ json: { ...body, masterCurrent: true } });
  });
  await page.route('**/api/publish/**', async (route) => {
    // The real server stores receipts before it answers. This fake cannot, so later refreshes, which would drop them, wait.
    await page.route('**/api/workspace/changes**', () => undefined);
    await route.fulfill({ json: { results: RECEIPTS.map((r) => ({ platformId: r.platformId, ok: true, receipt: r })), receiptsRecorded: true } });
  });

  await signIn(page);
  const saved = await page.request.patch(`/api/workspace/items/run/${Number(topicCode)}`, {
    headers: { 'X-Studio-Request': '1', 'Idempotency-Key': randomUUID() },
    data: { baseVersion: 1, changes: [{ field: 'stage4.masterRender', next: masterRender }] },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await page.reload();
  await selectTopic(page, topicCode);
  await openStage(page, 'Publisher & Monitor');

  const batch = page.getByTestId('stage5-next-action');
  await expect(batch).toHaveText('Publish to 4 platforms');
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(batch).toBeDisabled();
  await expect(page.getByTestId('stage5-next-bar')).toContainText('Select a destination');
  await page.getByRole('checkbox', { name: /Instagram Reels/ }).check();
  await page.getByRole('checkbox', { name: /Facebook Reels/ }).check();
  await expect(batch).toHaveText('Publish to 2 platforms');
  await batch.click();
  const review = page.getByTestId('publish-checkpoint-dialog');
  await expect(review.getByRole('listitem')).toHaveCount(2);
  await expect(review).not.toContainText('YouTube Shorts');
  await expect(review).not.toContainText('TikTok');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Select all available' }).click();
  await page.getByRole('button', { name: 'Publish to 4 platforms' }).click();
  const dialog = page.getByTestId('publish-checkpoint-dialog');
  await expect(dialog.getByRole('listitem').filter({ hasText: 'YouTube Shorts' })).toContainText('Uploads as Unlisted');
  await expect(dialog.getByRole('listitem').filter({ hasText: 'TikTok' })).toContainText('Goes to your TikTok drafts');
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Instagram' })).toContainText('Goes public right away');
  await page.screenshot({ path: test.info().outputPath('dialog.png') });
  await dialog.getByRole('checkbox').check();
  await page.getByTestId('publish-checkpoint-confirm').click();

  const feedback = page.getByTestId('publish-feedback');
  await expect(feedback).toContainText('Live on Instagram Reels and Facebook Reels. Not public yet: YouTube Shorts (unlisted) and TikTok (in drafts).');
  await expect(feedback.getByRole('link', { name: 'Open in YouTube Studio' })).toHaveAttribute('href', 'https://studio.youtube.com/video/abcdefghijk/edit');
  await expect(page.getByText('To make it public:')).toHaveCount(2);
  await expect(page.getByTestId('not-public-reminder')).toContainText('were not public when uploaded');
  // Two posts are live, so the topic is published without a second step; the reminder for the others stays.
  await expect(page.getByTestId('stage5-next-bar')).toContainText('is marked published');
  // Every connected platform has the video now, so the page no longer offers to post it again as the next step.
  await expect(page.getByTestId('stage5-next-bar')).toContainText('Sent everywhere');
  await expect(page.getByTestId('youtube-checked')).toBeVisible();
  await feedback.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('feedback.png') });
  const history = page.getByText('Upload history (4)');
  await history.scrollIntoViewIfNeeded();
  await history.click();
  await page.screenshot({ path: test.info().outputPath('receipts.png') });
});
