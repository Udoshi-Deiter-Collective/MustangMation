import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { ProductionRun } from '../types/pipeline';
import { claimFlagKey, claimLocationLabel, claimSegments, lintClaimText, lintRun, quotePresent, segmentText } from './claimLint';

test('flags exact wording from the live run', () => {
  const a = lintClaimText('This video reveals exactly how many years it takes');
  assert.equal(a.length, 1);
  assert.ok(a[0].quote.includes('exactly how many years'));
  assert.ok(a[0].issue.startsWith("'Exactly' implies precision"));
  const b = lintClaimText('Learn the exact years your money doubles');
  assert.equal(b.length, 1);
  assert.ok(b[0].quote.includes('exact years'));
});

test('flags guarantees, absolutes and over-precise figures', () => {
  const g = lintClaimText('This trick is guaranteed to save you money');
  assert.equal(g.length, 1);
  assert.equal(g[0].quote.toLowerCase(), 'guaranteed');
  const a = lintClaimText('Send this to the friend who always clicks pay later');
  assert.equal(a.length, 1);
  assert.equal(a[0].quote.toLowerCase(), 'always');
  assert.equal(lintClaimText('Your balance grows to about $1,234.56 by 2030').length, 1);
});

test('leaves plain text alone', () => {
  assert.deepEqual(lintClaimText("That's exactly right, and fees add up"), []);
  assert.deepEqual(lintClaimText('BNPL fees run 4–6% per purchase'), []);
});

test('claimSegments enumerates claim-bearing locations', () => {
  const refs = claimSegments(SAMPLE_RUN_TOPIC_13).map((s) => s.location.ref);
  for (const ref of ['stat:0', 'payoff', 'sendTrigger', 'scene:1:voiceover', 'scene:1:kineticText', 'tiktok.caption']) {
    assert.ok(refs.includes(ref), ref);
  }
  const bare: ProductionRun = { topicId: 1, format: 'rapid-30s', updatedAt: 'x' };
  assert.deepEqual(claimSegments(bare), []);
});

test('lintRun flags are lint-sourced with stable keys', () => {
  const run = structuredClone(SAMPLE_RUN_TOPIC_13);
  assert.ok(run.stage2);
  run.stage2.payoffStatement = 'You will learn exactly how many years it takes';
  const one = lintRun(run);
  const two = lintRun(run);
  assert.ok(one.length >= 1);
  assert.ok(one.every((f) => f.source === 'lint' && /^[a-f0-9]{16}$/.test(f.key)));
  assert.deepEqual(one.map((f) => f.key), two.map((f) => f.key));
  const loc = { kind: 'script' as const, ref: 'payoff' };
  assert.notEqual(claimFlagKey('lint', loc, 'exactly'), claimFlagKey('lint', loc, 'exactly how'));
  assert.equal(claimFlagKey('lint', loc, ' Exactly '), claimFlagKey('lint', loc, 'exactly'));
});

test('the related-video line posted in the YouTube description is linted (WR-02)', () => {
  const run = structuredClone(SAMPLE_RUN_TOPIC_13);
  assert.ok(run.stage5);
  run.stage5.package.youtubeShorts.relatedVideoLink = 'Guaranteed returns explained';
  const flags = lintRun(run).filter((f) => f.location.kind === 'package' && f.location.ref === 'youtubeShorts.relatedVideoLink');
  assert.equal(flags.length, 1);
  assert.equal(claimLocationLabel(flags[0].location), 'Related video link');
});

test('location labels', () => {
  assert.equal(claimLocationLabel({ kind: 'scene', ref: 'scene:3:voiceover' }), 'Scene 3 narration');
  assert.equal(claimLocationLabel({ kind: 'label', ref: 'scene:2:labels' }), 'On-screen label, scene 2');
  assert.equal(claimLocationLabel({ kind: 'package', ref: 'youtubeShorts.description' }), 'Description');
  assert.equal(claimLocationLabel({ kind: 'package', ref: 'tiktok.caption' }), 'TikTok caption');
});

test('segmentText and quotePresent', () => {
  assert.equal(segmentText(SAMPLE_RUN_TOPIC_13, { kind: 'script', ref: 'payoff' }), SAMPLE_RUN_TOPIC_13.stage2?.payoffStatement);
  assert.equal(segmentText(SAMPLE_RUN_TOPIC_13, { kind: 'scene', ref: 'scene:999:voiceover' }), null);
  assert.equal(quotePresent('It takes  EXACTLY\n7 years', 'exactly 7'), true);
  assert.equal(quotePresent('about 7 years', 'exactly 7'), false);
});
