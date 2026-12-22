import test from 'node:test';
import assert from 'node:assert/strict';
import { applyManualMetric, emptyTelemetryRow, formatRetention, measuredRow, mergeCollected, telemetrySource } from './telemetryRows';
import { computeTelemetryRates } from './feedbackEngine';

const counts = { views48h: 1000, likes: 50, shares: 10, saves: null };
const at = '2026-12-22T00:00:00.000Z';

test('collected counts fill the row and retention stays unknown, not 0', () => {
  const row = mergeCollected(emptyTelemetryRow('FB Reels'), { receiptId: 'zn_1', at, counts });
  assert.equal(row.views48h, 1000);
  assert.equal(row.saves, null);
  assert.equal(row.holdRate3sPct, null);
  assert.equal(formatRetention(row, 'holdRate3sPct', Date.parse(at)), 'pending');
  assert.equal(formatRetention(row, 'holdRate3sPct', Date.parse(at) + 7 * 86_400_000), 'n/a');
  assert.deepEqual(telemetrySource(row), { label: 'Zernio', tone: 'success' });
  const done = mergeCollected(row, { receiptId: 'zn_1', at, retention: { holdRate3sPct: 70, passRate5sPct: null, avgViewedPct: 90 }, retentionFinal: true });
  assert.equal(done.views48h, 1000);
  assert.equal(done.holdRate3sPct, 70);
  assert.equal(formatRetention(done, 'passRate5sPct'), 'n/a');
});

test('Instagram 5s pass is n/a immediately because it is never reported', () => {
  const row = mergeCollected(emptyTelemetryRow('IG Reels'), { receiptId: 'zn_1', at, counts });
  assert.equal(formatRetention(row, 'passRate5sPct'), 'n/a');
  assert.equal(formatRetention(row, 'holdRate3sPct', Date.parse(at)), 'pending');
  assert.equal(formatRetention(row, 'holdRate3sPct', Date.parse(at) + 7 * 86_400_000), 'n/a');
});

test('manual values are never overwritten, including a manual 0', () => {
  const manual = applyManualMetric(applyManualMetric(emptyTelemetryRow('TikTok'), 'views48h', 5), 'shares', 0);
  const row = mergeCollected(manual, { receiptId: 'zn_1', at, counts });
  assert.equal(row.views48h, 5);
  assert.equal(row.shares, 0);
  assert.equal(row.likes, 50);
  assert.equal(telemetrySource(row).label, 'Zernio + manual');
});

test('values from before automatic collection count as manual through every later pass', () => {
  const legacy = { ...emptyTelemetryRow('TikTok'), views48h: 777, holdRate3sPct: 61 };
  const first = mergeCollected(legacy, { receiptId: 'zn_1', at, counts });
  const second = mergeCollected(first, { receiptId: 'zn_1', at, retention: { holdRate3sPct: 10, passRate5sPct: 20, avgViewedPct: 30 } });
  assert.equal(second.views48h, 777);
  assert.equal(second.holdRate3sPct, 61);
  assert.equal(second.passRate5sPct, 20);
});

test('simulated values are replaced entirely', () => {
  const sim = { ...emptyTelemetryRow('TikTok'), simulated: true, views48h: 84200, holdRate3sPct: 74, topCommentTheme: 'sample' };
  const row = mergeCollected(sim, { receiptId: 'zn_1', at, counts });
  assert.equal(row.views48h, 1000);
  assert.equal(row.holdRate3sPct, null);
  assert.notEqual(row.topCommentTheme, 'sample');
  assert.equal(row.simulated, false);
});

test('a newer post replaces the collected figures of the previous one', () => {
  const old = mergeCollected(emptyTelemetryRow('TikTok'), { receiptId: 'zn_1', at, counts, retention: { holdRate3sPct: 70, passRate5sPct: 60, avgViewedPct: 90 }, retentionFinal: true });
  const row = mergeCollected(old, { receiptId: 'zn_2', at, counts: { ...counts, views48h: 3 } });
  assert.equal(row.views48h, 3);
  assert.equal(row.holdRate3sPct, null);
  assert.equal(row.retentionCollectedAt, undefined);
});

test('rates keep an unreported count as null', () => {
  const [rate] = computeTelemetryRates([{ ...emptyTelemetryRow('YT Shorts'), views48h: 100, shares: null }]);
  assert.equal(rate.sharesPer1k, null);
  assert.equal(rate.sendsPerReachPct, null);
});

test('a row nothing has been measured for shows a dash, not 0%', () => {
  assert.equal(formatRetention(emptyTelemetryRow('TikTok'), 'holdRate3sPct'), '—');
  assert.equal(formatRetention(applyManualMetric(emptyTelemetryRow('TikTok'), 'views48h', 5), 'holdRate3sPct'), 'n/a');
});

test('typing one number into a simulated row drops the other sample numbers', () => {
  const sim = { ...emptyTelemetryRow('TikTok'), simulated: true, views48h: 84200, holdRate3sPct: 74, saves: 4120 };
  const typed = applyManualMetric(sim, 'views48h', 10);
  assert.deepEqual([typed.views48h, typed.holdRate3sPct, typed.saves], [10, 0, 0]);
  const row = mergeCollected(typed, { receiptId: 'zn_1', at, counts });
  assert.deepEqual([row.views48h, row.likes, row.holdRate3sPct], [10, 50, null]);
});

test('clearing a cell hands the metric back to collection; a typed 0 stays', () => {
  const cleared = applyManualMetric(applyManualMetric(emptyTelemetryRow('TikTok'), 'views48h', 5), 'views48h', null);
  assert.equal(cleared.manualFields, undefined);
  assert.equal(mergeCollected(cleared, { receiptId: 'zn_1', at, counts }).views48h, 1000);
  assert.equal(measuredRow(applyManualMetric(emptyTelemetryRow('TikTok'), 'passRate5sPct', 0)).passRate5sPct, 0);
});
