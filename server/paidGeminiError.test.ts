import assert from 'node:assert/strict';
import test from 'node:test';
import { runWithSpendTracking, type SpendState } from './idempotencySpend';
import { paidGeminiError, type ProviderError } from './providerClient';
import { classifyJobFailure, decideRetry } from './jobs/retryPolicy';

const POLICY = { maxAttempts: 3, baseDelayMs: 5_000, maxDelayMs: 60_000, totalCapMs: 120_000 };

function timeoutError(): Error {
  return Object.assign(new Error('Request timed out.'), { name: 'RequestTimeoutError' });
}

test('a paid Gemini TTS call that timed out counts as spent and is never retried automatically', () => {
  const spend: SpendState = { spent: false };
  const err = runWithSpendTracking(spend, () => paidGeminiError(timeoutError(), 'gemini-tts', undefined)) as ProviderError;
  assert.equal(spend.spent, true);
  assert.deepEqual([err.statusCode, err.category, err.retryable, err.possiblyAccepted], [504, 'timed_out', false, true]);
  assert.match(err.message, /may have accepted this request/);
  const decision = decideRetry(
    { failure: classifyJobFailure(err), spent: spend.spent, attempt: 1, firstAttemptAt: 0, now: 0 },
    POLICY,
  );
  assert.equal(decision.retry, false);
});

test('a paid Gemini call cancelled mid-request records the spend and stays a cancellation', () => {
  const spend: SpendState = { spent: false };
  const controller = new AbortController();
  controller.abort();
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const err = runWithSpendTracking(spend, () => paidGeminiError(abort, 'gemini-tts', controller.signal));
  assert.equal(spend.spent, true);
  assert.equal(err.name, 'AbortError');
});

test('a Gemini failure that returned an answer (quota, rejection) keeps its normal classification and spends nothing', () => {
  const spend: SpendState = { spent: false };
  const quota = Object.assign(new Error('Resource exhausted, limit: 0'), { status: 429 });
  const err = runWithSpendTracking(spend, () => paidGeminiError(quota, 'gemini-tts', undefined)) as ProviderError;
  assert.equal(spend.spent, false);
  assert.equal(err.category, 'no_quota');
  assert.notEqual(err.possiblyAccepted, true);
});

test('a paid Gemini call stopped by the caller\'s own deadline is a timeout, spent and not retried', () => {
  const spend: SpendState = { spent: false };
  const job = new AbortController();
  // The SDK reports an abort from the combined signal as a generic user abort.
  const sdkAbort = new Error('Request was aborted.');
  const err = runWithSpendTracking(spend, () => paidGeminiError(sdkAbort, 'gemini-tts', job.signal, true)) as ProviderError;
  assert.equal(spend.spent, true);
  assert.deepEqual([err.statusCode, err.category, err.retryable, err.possiblyAccepted], [504, 'timed_out', false, true]);
});
