import assert from 'node:assert/strict';
import test from 'node:test';
import { providerError } from '../providerClient';
import type { RetryPolicy } from './config';
import { backoffDelayMs, classifyJobFailure, decideRetry, type JobFailure } from './retryPolicy';

const policy: RetryPolicy = { maxAttempts: 3, baseDelayMs: 5000, maxDelayMs: 60000, totalCapMs: 120000 };
const retryable: JobFailure = { code: 'PROVIDER_FAILED', category: 'overloaded', status: 502, retryable: true, message: 'x', retryAfterMs: null };

test('classifies provider failures', () => {
  const noQuota = classifyJobFailure(providerError(429, 'No quota.', { category: 'no_quota', retryable: false }));
  assert.deepEqual([noQuota.retryable, noQuota.code, noQuota.message], [false, 'PROVIDER_FAILED', 'No quota.']);
  const rate = classifyJobFailure(providerError(429, 'Slow.', { category: 'rate_limited', retryable: true, retryAfterMs: 7000 }));
  assert.deepEqual([rate.retryable, rate.retryAfterMs], [true, 7000]);
  assert.equal(classifyJobFailure(providerError(502, 'u', { category: 'unreachable', retryable: true })).retryable, true);
  assert.equal(classifyJobFailure(providerError(403, 'r', { category: 'rejected', retryable: false })).retryable, false);
  assert.equal(classifyJobFailure(providerError(402, 'c', { category: 'no_credits', retryable: false })).retryable, false);
});

test('classifies local and control failures', () => {
  const v = classifyJobFailure(Object.assign(new Error('secret detail'), { statusCode: 400 }));
  assert.deepEqual([v.code, v.retryable, v.message], ['VALIDATION', false, 'The job failed. Details are in the server log.']);
  // Text written for the editor reaches them (the #015 render said only "see the server log").
  const told = classifyJobFailure(Object.assign(new Error('The voiceover runs 36.0 s against a 30.0 s storyboard.'), { statusCode: 422, safeMessage: true }));
  assert.deepEqual([told.code, told.message], ['VALIDATION', 'The voiceover runs 36.0 s against a 30.0 s storyboard.']);
  for (const code of ['NARRATION_STALE', 'RUN_CHANGED']) {
    const s = classifyJobFailure(Object.assign(new Error('x'), { code, statusCode: 409 }));
    assert.deepEqual([s.code, s.retryable, s.status], [code, false, 409]);
  }
  assert.equal(classifyJobFailure(Object.assign(new Error('x'), { name: 'AbortError' })).code, 'CANCELLED');
  assert.equal(classifyJobFailure(Object.assign(new Error('x'), { code: 'JOB_CANCELLED' })).retryable, false);
  const t = classifyJobFailure(Object.assign(new Error('x'), { code: 'TIMED_OUT' }));
  assert.deepEqual([t.retryable, t.status], [true, 504]);
  const ffmpeg = classifyJobFailure(Object.assign(new Error('The render failed in FFmpeg. Details are in the server log.'), { statusCode: 500 }));
  assert.deepEqual([ffmpeg.code, ffmpeg.category, ffmpeg.retryable, ffmpeg.message], ['LOCAL_FAILED', 'local_failed', true, 'The render failed in FFmpeg. Details are in the server log.']);
  const other = classifyJobFailure(Object.assign(new Error('/secret/path'), { statusCode: 500 }));
  assert.equal(other.message, 'The job failed. Details are in the server log.');
  const boom = classifyJobFailure(new Error('boom'));
  assert.deepEqual([boom.retryable, boom.message], [false, 'The job failed. Details are in the server log.']);
});

test('a render that lost its network twice keeps its sentence and is not run again', () => {
  const message = 'The render browser lost its network connection twice. Render again; rendering is free.';
  const failure = classifyJobFailure(Object.assign(new Error(message), { code: 'RENDER_NETWORK_LOST', statusCode: 503, safeMessage: true }));
  assert.deepEqual(failure, { code: 'RENDER_NETWORK_LOST', category: 'local_failed', status: 503, retryable: false, message, retryAfterMs: null });
  assert.deepEqual(decideRetry({ failure, spent: false, attempt: 1, firstAttemptAt: 0, now: 0 }, policy), { retry: false, delayMs: 0, reason: 'not_retryable' });
  const unmarked = classifyJobFailure(Object.assign(new Error('/secret/path'), { code: 'RENDER_NETWORK_LOST', statusCode: 503 }));
  assert.equal(unmarked.message, 'The job failed. Details are in the server log.');
});

test('backoff doubles with jitter, honours Retry-After, caps', () => {
  assert.equal(backoffDelayMs(1, policy, () => 1), 5000);
  assert.equal(backoffDelayMs(2, policy, () => 1), 10000);
  assert.equal(backoffDelayMs(4, policy, () => 1), 40000);
  assert.equal(backoffDelayMs(5, policy, () => 1), 60000);
  assert.equal(backoffDelayMs(1, policy, () => 0), 2500);
  assert.equal(backoffDelayMs(1, policy, () => 1, 20000), 20000);
  assert.equal(backoffDelayMs(1, policy, () => 1, 500000), 60000);
});

test('decideRetry', () => {
  const base = { failure: retryable, spent: false, attempt: 1, firstAttemptAt: 0, now: 0, random: () => 1 };
  assert.deepEqual(decideRetry(base, policy), { retry: true, delayMs: 5000, reason: 'retryable' });
  assert.equal(decideRetry({ ...base, spent: true }, policy).reason, 'spent');
  assert.equal(decideRetry({ ...base, failure: { ...retryable, retryable: false } }, policy).reason, 'not_retryable');
  assert.equal(decideRetry({ ...base, attempt: 3 }, policy).reason, 'attempts_exhausted');
  assert.equal(decideRetry({ ...base, now: 118000 }, policy).reason, 'time_cap');
});
