import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectStartedJobs } from './startedJobs';

test('nothing is baselined or announced before the store has loaded', () => {
  const r = detectStartedJobs(null, false, []);
  assert.equal(r.seen, null);
  assert.deepEqual(r.started, []);
});

test('jobs already running in the first loaded snapshot are the baseline, not announcements', () => {
  const before = detectStartedJobs(null, false, []);
  const first = detectStartedJobs(before.seen, true, ['a', 'b']);
  assert.deepEqual(first.started, []);
  assert.deepEqual([...(first.seen ?? [])], ['a', 'b']);
});

test('a job that starts after the baseline is announced once', () => {
  const first = detectStartedJobs(null, true, ['a']);
  const second = detectStartedJobs(first.seen, true, ['a', 'c']);
  assert.deepEqual(second.started, ['c']);
  const third = detectStartedJobs(second.seen, true, ['a', 'c']);
  assert.deepEqual(third.started, []);
});
