import test from 'node:test';
import assert from 'node:assert/strict';
import { importPlan } from '../campaign/importPlan';
import { emptyCampaign, type Variant } from '../campaign/model';
import { variantsFromCsv } from '../campaign/batch';

function campaign() {
  const c = emptyCampaign();
  c.variants = variantsFromCsv('key,headline\nTokyo,Weekend in Tokyo\nOsaka,Osaka by night', c, []);
  c.results = ['Original', 'Tokyo', 'Osaka'].map((key, i) => ({
    key,
    impressions: 250,
    clicks: 21,
    spend: 10,
    conversions: i + 1,
    revenue: 50 * (i + 1),
  }));
  return c;
}
test('a partial import keeps the exact identities of unrelated ads and their results', () => {
  const c = campaign();
  const rows = variantsFromCsv('key,headline\ntokyo,New season\nRome,Via Giulia', c, []);
  const plan = importPlan(c, { kind: 'creative', rows }, 'update');
  assert.deepEqual(
    plan.variants.map((v) => v.key),
    ['Tokyo', 'Osaka', 'Rome'],
  );
  assert.deepEqual(plan.changed, ['Tokyo']);
  assert.deepEqual(plan.added, ['Rome']);
  assert.deepEqual(plan.cleared, ['Tokyo']);
  assert.equal(plan.selection, 'Tokyo');
  assert.deepEqual(
    plan.results.map((row) => row.key),
    ['Original', 'Osaka'],
  );
  assert.equal(c.variants[0].headline, 'Weekend in Tokyo');
  assert.equal(c.results.length, 3);
});
test('reordered keys, field order and normalized case do not create a new review', () => {
  const c = campaign();
  const rows = c.variants
    .map((v) => Object.fromEntries(Object.entries({ ...v, key: v.key.toUpperCase() }).reverse()) as Variant)
    .reverse();
  const plan = importPlan(c, { kind: 'creative', rows }, 'update');
  assert.equal(plan.identical, true);
  assert.deepEqual(plan.results, c.results);
  assert.deepEqual(plan.variants, c.variants);
  const replace = importPlan(c, { kind: 'creative', rows: [rows[0]] }, 'replace');
  assert.deepEqual(replace.removed, ['Tokyo']);
  assert.deepEqual(replace.cleared, ['Tokyo']);
});
test('totals update without summing or removing unrelated measurements', () => {
  const c = campaign();
  const rows = [{ ...c.results[1], clicks: 24 }];
  const plan = importPlan(c, { kind: 'performance', rows }, 'update');
  assert.deepEqual(
    plan.results.map((r) => r.clicks),
    [21, 24, 21],
  );
  assert.deepEqual(plan.variants, c.variants);
  assert.deepEqual(importPlan(c, { kind: 'performance', rows }, 'replace').removed, ['Original', 'Osaka']);
});
test('the merged campaign must fit the variant limit and serialized storage limit', () => {
  const c = campaign();
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...c.variants[0], key: 'R' + i }));
  assert.match(importPlan(c, { kind: 'creative', rows }, 'update').issue, /up to 100/);
  const large = rows.map((v) => ({ ...v, sequence: { narration: 'a'.repeat(1800) } }));
  assert.match(importPlan(c, { kind: 'creative', rows: large }, 'replace').issue, /too large/);
});
