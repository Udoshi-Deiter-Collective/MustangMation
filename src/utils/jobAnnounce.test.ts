import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indeterminateValueText, progressAnnouncement } from './jobAnnounce';
import { makeJob } from './jobFixture';

test('step change is announced by name', () => {
  const prev = makeJob({ state: 'running', step: 'narration' });
  const next = makeJob({ state: 'running', step: 'captions' });
  assert.equal(progressAnnouncement(prev, next), 'Captions');
});

test('milestones are announced, ticks between them are not', () => {
  const at = (pct: number) => makeJob({ state: 'running', step: 'encoding', progressPct: pct });
  assert.equal(progressAnnouncement(at(10), at(30)), 'Master render: encoding, 25 percent.');
  assert.equal(progressAnnouncement(at(30), at(40)), null);
  assert.equal(progressAnnouncement(at(74), at(100)), 'Master render: encoding, 100 percent.');
  assert.equal(progressAnnouncement(at(10), at(80)), 'Master render: encoding, 75 percent.');
});

test('terminal transitions use the shared announcement text', () => {
  const prev = makeJob({ state: 'running', step: 'encoding' });
  const next = makeJob({ state: 'succeeded', step: 'qa_checks' });
  assert.equal(progressAnnouncement(prev, next), 'Master render finished for topic 013.');
});

test('no change and first sight announce nothing', () => {
  const job = makeJob({ state: 'running', step: 'narration' });
  assert.equal(progressAnnouncement(job, job), null);
  assert.equal(progressAnnouncement(null, job), null);
});

test('indeterminateValueText spells out elapsed time', () => {
  const started = Date.parse('2026-01-01T00:00:00.000Z');
  const job = makeJob({ state: 'running', step: 'processing', provider: 'runway', startedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(indeterminateValueText(job, started + 102_000), 'Processing at Runway, 1 minute 42 seconds elapsed');
  assert.equal(indeterminateValueText(job, started + 1_000), 'Processing at Runway, 1 second elapsed');
  assert.equal(indeterminateValueText(job, started + 120_000), 'Processing at Runway, 2 minutes elapsed');
});

test('determinate encoding value text carries the percent', () => {
  const job = makeJob({ state: 'running', step: 'encoding', progressPct: 64 });
  assert.equal(indeterminateValueText(job, Date.now()), 'Encoding 64%');
});
