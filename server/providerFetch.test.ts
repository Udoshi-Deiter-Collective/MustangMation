import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { runWithSpendTracking, type SpendState } from './idempotencySpend';
import { isProviderError, parseRetryAfterMs, providerFetch, type ProviderError } from './providerClient';

async function withServer<T>(handler: http.RequestListener, run: (url: string) => Promise<T>): Promise<T> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function failure(status: number, headers: Record<string, string> = {}, body = ''): Promise<ProviderError> {
  return withServer((_req, res) => { res.writeHead(status, headers); res.end(body); }, async (url) => {
    try { await providerFetch('Acme', url, {}); } catch (e) { assert.ok(isProviderError(e)); return e; }
    throw new Error('expected failure');
  });
}

test('classifies provider HTTP failures with category, retryable and Retry-After', async () => {
  const rate = await failure(429, { 'Retry-After': '7' });
  assert.deepEqual([rate.statusCode, rate.category, rate.retryable, rate.retryAfterMs], [429, 'rate_limited', true, 7000]);
  assert.equal(rate.message, 'Acme reached its quota or rate limit.');

  const date = await failure(429, { 'Retry-After': new Date(Date.now() + 3000).toUTCString() });
  assert.ok(date.retryAfterMs! >= 1000 && date.retryAfterMs! <= 3000);

  const overloaded = await failure(503);
  assert.deepEqual([overloaded.statusCode, overloaded.category, overloaded.retryable], [502, 'overloaded', true]);
  const failed = await failure(500);
  assert.deepEqual([failed.statusCode, failed.category, failed.retryable], [502, 'failed', true]);
  assert.equal(failed.message, 'Acme returned HTTP 500.');
  const rejected = await failure(401);
  assert.deepEqual([rejected.statusCode, rejected.category, rejected.retryable], [403, 'rejected', false]);
  const credits = await failure(402);
  assert.deepEqual([credits.statusCode, credits.category, credits.retryable], [402, 'no_credits', false]);
});

test('connection refused is unreachable and retryable', async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(providerFetch('Acme', `http://127.0.0.1:${port}/`, {}), (e: ProviderError) => {
    assert.deepEqual([e.statusCode, e.category, e.retryable, e.message], [502, 'unreachable', true, 'Acme could not be reached. Try again.']);
    return true;
  });
});

test('injected fetchImpl replaces the global fetch', async () => {
  let calls = 0;
  const fake = (async () => { calls += 1; return new Response('ok'); }) as typeof fetch;
  const original = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error('global fetch must not run'); }) as typeof fetch;
  try {
    const response = await providerFetch('Acme', 'https://example.invalid/', { fetchImpl: fake });
    assert.equal(await response.text(), 'ok');
  } finally { globalThis.fetch = original; }
  assert.equal(calls, 1);
});

test('cancellation rejects with JOB_CANCELLED, not a provider error', async () => {
  const pre = new AbortController(); pre.abort();
  await assert.rejects(providerFetch('Acme', 'http://127.0.0.1:1/', { signal: pre.signal }), (e: Error & { code?: string }) => {
    assert.equal(e.name, 'AbortError'); assert.equal(e.code, 'JOB_CANCELLED'); assert.equal(isProviderError(e), false); return true;
  });
  const mid = new AbortController();
  await withServer(() => { /* never answers */ }, async (url) => {
    const pending = providerFetch('Acme', url, { signal: mid.signal });
    setTimeout(() => mid.abort(), 50);
    await assert.rejects(pending, (e: Error & { code?: string }) => e.name === 'AbortError' && e.code === 'JOB_CANCELLED');
  });
});

test('parseRetryAfterMs caps and rejects junk', () => {
  assert.equal(parseRetryAfterMs('99999'), 300_000);
  assert.equal(parseRetryAfterMs('nonsense'), null);
  assert.equal(parseRetryAfterMs(null), null);
});

test('a timeout on an unpaid request is timed_out and retryable', async () => {
  await withServer(() => { /* never answers */ }, async (url) => {
    await assert.rejects(providerFetch('Acme', url, { timeoutMs: 100 }), (e: ProviderError) => {
      assert.deepEqual([e.statusCode, e.category, e.retryable, e.possiblyAccepted], [504, 'timed_out', true, undefined]);
      return true;
    });
  });
});

test('a paid request that may have reached the provider counts as spent and is never retryable (WR-08)', async () => {
  // Timed out after the request was sent.
  await withServer(() => { /* never answers */ }, async (url) => {
    const spend: SpendState = { spent: false };
    await assert.rejects(runWithSpendTracking(spend, () => providerFetch('Acme', url, { method: 'POST', body: '{}', paid: true, timeoutMs: 100 })), (e: ProviderError) => {
      assert.deepEqual([e.statusCode, e.category, e.retryable, e.possiblyAccepted], [504, 'timed_out', false, true]);
      assert.match(e.message, /^Acme may have accepted this request/);
      return true;
    });
    assert.equal(spend.spent, true);
  });
  // The connection dropped after the request was sent.
  await withServer((req) => { req.socket.destroy(); }, async (url) => {
    const spend: SpendState = { spent: false };
    await assert.rejects(runWithSpendTracking(spend, () => providerFetch('Acme', url, { method: 'POST', body: '{}', paid: true })), (e: ProviderError) => {
      assert.deepEqual([e.statusCode, e.category, e.retryable, e.possiblyAccepted], [502, 'failed', false, true]);
      return true;
    });
    assert.equal(spend.spent, true);
  });
  // Cancelled mid-request: still a cancel, but the spend is recorded.
  const mid = new AbortController();
  await withServer(() => { /* never answers */ }, async (url) => {
    const spend: SpendState = { spent: false };
    const pending = runWithSpendTracking(spend, () => providerFetch('Acme', url, { method: 'POST', body: '{}', paid: true, signal: mid.signal }));
    setTimeout(() => mid.abort(), 50);
    await assert.rejects(pending, (e: Error & { code?: string }) => e.code === 'JOB_CANCELLED');
    assert.equal(spend.spent, true);
  });
});

test('a paid request refused before connecting is still unreachable and retryable', async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  const spend: SpendState = { spent: false };
  await assert.rejects(runWithSpendTracking(spend, () => providerFetch('Acme', `http://127.0.0.1:${port}/`, { method: 'POST', body: '{}', paid: true })), (e: ProviderError) => {
    assert.deepEqual([e.statusCode, e.category, e.retryable], [502, 'unreachable', true]);
    return true;
  });
  assert.equal(spend.spent, false);
});
