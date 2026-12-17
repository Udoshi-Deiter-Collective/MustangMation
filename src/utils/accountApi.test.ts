import test from 'node:test';
import assert from 'node:assert/strict';
import { createToken, createTokenRequest, relativeTime, signInMethodLabel, sortSessions, tokenPrefixLabel } from './accountApi';
import type { AccountSession } from '../types/auth';

test('signInMethodLabel', () => {
  assert.equal(signInMethodLabel({ password: true, oidc: false }), 'Password');
  assert.equal(signInMethodLabel({ password: false, oidc: true }), 'Authentik');
  assert.equal(signInMethodLabel({ password: true, oidc: true }), 'Password and Authentik');
  assert.equal(signInMethodLabel({ password: false, oidc: true }, 'Okta'), 'Okta');
});

test('relativeTime', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
  assert.equal(relativeTime(ago(30), now), 'just now');
  assert.equal(relativeTime(ago(300), now), '5 minutes ago');
  assert.equal(relativeTime(ago(3 * 3600), now), '3 hours ago');
  assert.equal(relativeTime(ago(2 * 86400), now), '2 days ago');
  assert.equal(relativeTime(ago(-500), now), 'just now');
});

test('sortSessions puts current first then newest', () => {
  const s = (id: string, current: boolean, lastSeenAt: string): AccountSession => ({
    id, current, device: 'x', method: 'password', createdAt: lastSeenAt, lastSeenAt,
  });
  const sorted = sortSessions([s('a', false, '2026-01-01T00:00:00Z'), s('b', false, '2026-02-01T00:00:00Z'), s('c', true, '2025-01-01T00:00:00Z')]);
  assert.deepEqual(sorted.map((x) => x.id), ['c', 'b', 'a']);
});

test('tokenPrefixLabel does not truncate', () => {
  assert.equal(tokenPrefixLabel('mm_a1b2c3'), 'mm_a1b2c3');
});

test('createTokenRequest is sent once: no idempotency key and no network retries', () => {
  const [url, method, body, options] = createTokenRequest('Claude Desktop');
  assert.equal(url, '/api/account/tokens');
  assert.equal(method, 'POST');
  assert.deepEqual(body, { name: 'Claude Desktop' });
  assert.equal(options.idempotencyKey, undefined);
  assert.equal(options.networkRetries, 0);
});

test('createToken is never re-sent after a network failure', async () => {
  const realFetch = globalThis.fetch;
  const seen: Array<Record<string, string>> = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  try {
    await assert.rejects(createToken('Claude Desktop'), /could not be reached/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0]['Idempotency-Key'], undefined);
});
