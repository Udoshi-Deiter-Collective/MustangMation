import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenRequest, relativeTime, signInMethodLabel, sortSessions, tokenPrefixLabel } from './accountApi';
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

test('createTokenRequest carries an idempotency key and fresh keys per call', () => {
  const [url, method, body, options] = createTokenRequest('Claude Desktop');
  assert.equal(url, '/api/account/tokens');
  assert.equal(method, 'POST');
  assert.deepEqual(body, { name: 'Claude Desktop' });
  assert.ok(options.idempotencyKey && options.idempotencyKey.length > 10);
  assert.notEqual(createTokenRequest('x')[3].idempotencyKey, options.idempotencyKey);
});
