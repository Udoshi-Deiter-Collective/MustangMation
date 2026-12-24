import { expect, test } from '@playwright/test';
import type { PlatformTelemetryRow } from '../src/types/pipeline';
import { emptyTelemetry, mergeCollected } from '../src/utils/telemetryRows';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { openStage, signIn } from './support/studio';

const at = new Date().toISOString();
const rows: PlatformTelemetryRow[] = emptyTelemetry().map((row) => {
  if (row.platform === 'IG Reels') return mergeCollected(row, { receiptId: 'zn_ig', at, counts: { views48h: 1200, likes: 40, shares: 12, saves: 3 } });
  if (row.platform === 'YT Shorts') return mergeCollected(row, { receiptId: 'zn_yt', at, counts: { views48h: 300, likes: 4, shares: null, saves: null } });
  return row;
});
let topicCode = '';

test.beforeAll(async ({ browser }) => { topicCode = await createSampleCopyTopic(browser, 'Telemetry e2e', rows); });
test.afterAll(async ({ browser }) => { await removeSampleCopyTopic(browser, topicCode); });

test('collected, pending, unreported and typed-in telemetry are told apart', async ({ page }) => {
  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'Publisher & Monitor');
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByLabel(`${name} 48h views`) });

  await expect(row('IG Reels')).toContainText('Zernio');
  await expect(row('IG Reels').getByRole('cell').nth(2)).toHaveText('pending');
  await expect(row('IG Reels').getByRole('cell').nth(3)).toHaveText('n/a');
  await expect(row('YT Shorts').getByRole('cell').nth(6)).toHaveText('n/a');
  await expect(row('TikTok')).toContainText('Awaiting');
  if (process.env.E2E_SHOT_DIR) await row('TikTok').scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/telemetry.png` }));

  await page.getByLabel('TikTok 48h views').fill('77');
  await expect(row('TikTok')).toContainText('Manual');
  await page.getByLabel('IG Reels 48h views').fill('1250');
  await expect(row('IG Reels')).toContainText('Zernio + manual');

  await openStage(page, 'Analytics');
  await expect(page.locator('h1', { hasText: 'Analytics' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/null%|NaN/);
});
