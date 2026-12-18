import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyGeminiFailure, geminiRequestOptions, geminiRetryAttempts } from './geminiPolicy';

function apiError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

test('Gemini failures map to categories that say whether to retry or change settings', () => {
  const cases: [unknown, string, number, boolean][] = [
    [apiError(503, 'This model is currently experiencing high demand.'), 'overloaded', 503, true],
    [apiError(429, 'Quota exceeded for metric: generate_requests_per_day, limit: 0'), 'no_quota', 429, false],
    [apiError(429, 'Quota exceeded for metric: generate_requests_per_minute, limit: 10'), 'rate_limited', 429, true],
    [apiError(404, 'models/gemini-x is not found'), 'model_unavailable', 502, false],
    [apiError(403, 'PERMISSION_DENIED'), 'rejected', 502, false],
    [apiError(401, 'API key not valid'), 'rejected', 502, false],
    [Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'timed_out', 504, true],
    [new Error('socket hang up'), 'failed', 502, true],
  ];
  for (const [error, category, status, retryable] of cases) {
    const failure = classifyGeminiFailure(error);
    assert.deepEqual([failure.category, failure.status, failure.retryable], [category, status, retryable], String((error as Error).message));
    assert.ok(failure.action.length > 0);
  }
});

test('the status can come from the HTTP response the SDK attaches', () => {
  assert.equal(classifyGeminiFailure({ httpMeta: { response: { status: 404 } } }).category, 'model_unavailable');
});

test('generation retries only transient server errors, briefly, and never retries a timeout', () => {
  const options = geminiRequestOptions('generate');
  assert.deepEqual(options.retry_codes, ['500', '502', '503', '504']);
  assert.ok(!options.retry_codes?.includes('429'), 'quota errors must fail fast');
  assert.equal(options.retries?.strategy, 'attempt-count-backoff');
  if (options.retries?.strategy !== 'attempt-count-backoff') return;
  assert.equal(options.retries.maxRetries, 2);
  assert.equal(options.retries.retryConnectionErrors, false);
  assert.ok((options.retries.backoff?.maxInterval ?? Infinity) <= 8_000);
  assert.equal(options.timeout_ms, 90_000);
});

test('Admin model checks make exactly one attempt', () => {
  assert.deepEqual(geminiRequestOptions('check').retries, { strategy: 'none' });
});

test('GEMINI_RETRY_ATTEMPTS is clamped to 1–5', (context) => {
  const saved = process.env.GEMINI_RETRY_ATTEMPTS;
  context.after(() => {
    if (saved === undefined) delete process.env.GEMINI_RETRY_ATTEMPTS;
    else process.env.GEMINI_RETRY_ATTEMPTS = saved;
  });
  for (const [value, expected] of [['1', 1], ['9', 5], ['0', 1], ['many', 3], ['', 3]] as const) {
    process.env.GEMINI_RETRY_ATTEMPTS = value;
    assert.equal(geminiRetryAttempts(), expected, value);
  }
});

test('job-run Gemini calls never retry inside the SDK', () => {
  assert.equal(geminiRequestOptions('job').retries?.strategy, 'none');
  assert.notEqual(geminiRequestOptions('generate').retries?.strategy, 'none');
});
