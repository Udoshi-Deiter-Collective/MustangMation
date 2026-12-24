import test from 'node:test';
import assert from 'node:assert/strict';
import { providerError } from './providerClient';
import { setLogDestination } from './logger';
import { categorizeProviderFailure, httpStatusCategory, instrumentFetch, trackProviderCall } from './providerLog';

function capture(context: test.TestContext) {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  context.after(() => setLogDestination('stdout'));
  return () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
}

test('trackProviderCall logs one ok line with taskId and latency', async (context) => {
  const logs = capture(context);
  const result = await trackProviderCall({ provider: 'runway', operation: 'text_to_video', model: 'gen4.5' }, async () => ({ id: 'abc' }), (r) => ({ taskId: r.id }));
  assert.deepEqual(result, { id: 'abc' });
  const [line] = logs();
  assert.equal(line.msg, 'provider call');
  assert.equal(line.provider, 'runway');
  assert.equal(line.model, 'gen4.5');
  assert.equal(line.operation, 'text_to_video');
  assert.equal(line.taskId, 'abc');
  assert.equal(line.category, 'ok');
  assert.equal(line.attempt, 1);
  assert.equal(line.level, 'info');
  assert.equal(typeof line.latencyMs, 'number');
});

test('trackProviderCall rethrows the original error and logs a categorized warning', async (context) => {
  const logs = capture(context);
  const failure = providerError(429, 'x');
  await assert.rejects(trackProviderCall({ provider: 'openai', operation: 'chat.completions' }, async () => { throw failure; }), (e) => e === failure);
  const [line] = logs();
  assert.equal(line.category, 'rate_limited');
  assert.equal(line.errorStatus, 429);
  assert.equal(line.level, 'warn');
});

test('categorizeProviderFailure maps provider, timeout and SDK errors', () => {
  assert.equal(categorizeProviderFailure(providerError(502, 'x', { category: 'overloaded', retryable: true })), 'overloaded');
  assert.equal(categorizeProviderFailure(providerError(402, 'x')), 'no_quota');
  assert.equal(categorizeProviderFailure(providerError(403, 'x')), 'rejected');
  assert.equal(categorizeProviderFailure(providerError(404, 'x')), 'model_unavailable');
  assert.equal(categorizeProviderFailure(providerError(503, 'x')), 'overloaded');
  assert.equal(categorizeProviderFailure(providerError(504, 'x')), 'timed_out');
  assert.equal(categorizeProviderFailure(Object.assign(new Error('t'), { name: 'TimeoutError' })), 'timed_out');
  assert.equal(categorizeProviderFailure(Object.assign(new Error('limit: 0'), { status: 429 })), 'no_quota');
  assert.equal(categorizeProviderFailure(new Error('boom')), 'failed');
  class APIConnectionTimeoutError extends Error {}
  assert.equal(categorizeProviderFailure(new APIConnectionTimeoutError('Request timed out.')), 'timed_out');
  const cancelled = Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
  assert.equal(categorizeProviderFailure(cancelled), 'failed');
});

test('httpStatusCategory maps status codes', () => {
  assert.equal(httpStatusCategory(200), 'ok');
  assert.equal(httpStatusCategory(401), 'rejected');
  assert.equal(httpStatusCategory(429), 'rate_limited');
  assert.equal(httpStatusCategory(500), 'failed');
});

test('instrumentFetch logs method, host, normalized path and status without query or headers', async (context) => {
  const logs = capture(context);
  const fake = async () => new Response('{}', { status: 200 });
  const traced = instrumentFetch('youtube', fake as typeof fetch);
  const response = await traced('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet', {
    method: 'POST', headers: { Authorization: 'Bearer SECRET-TOKEN' },
  });
  assert.equal(response.status, 200);
  const [line] = logs();
  assert.equal(line.provider, 'youtube');
  assert.equal(line.operation, 'POST www.googleapis.com/upload/youtube/:id/videos');
  assert.equal(line.httpStatus, 200);
  assert.equal(line.category, 'ok');
  const raw = JSON.stringify(line);
  assert.ok(!raw.includes('uploadType') && !raw.includes('SECRET-TOKEN'));
});

test('instrumentFetch logs failures and rethrows', async (context) => {
  const logs = capture(context);
  const traced = instrumentFetch('tiktok', (async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }) as unknown as typeof fetch);
  await assert.rejects(traced('https://open.tiktokapis.com/v2/post/publish/status/fetch/'));
  assert.equal(logs()[0].category, 'timed_out');
});
