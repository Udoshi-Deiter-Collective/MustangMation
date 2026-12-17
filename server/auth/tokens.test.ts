import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_TOKEN_RE,
  MCP_TOKEN_RE,
  SESSION_TOKEN_RE,
  hashToken,
  newLinkToken,
  newMcpToken,
  newSessionToken,
  safeEqualHex,
} from './tokens';
import { limiterClientKey } from './clientKey';

function unique(make: () => string, re: RegExp) {
  const seen = new Set<string>();
  for (let i = 0; i < 1000; i += 1) {
    const token = make();
    assert.match(token, re);
    seen.add(token);
  }
  assert.equal(seen.size, 1000);
}

test('tokens are unique and well formed', () => {
  unique(newSessionToken, SESSION_TOKEN_RE);
  unique(newLinkToken, LINK_TOKEN_RE);
  unique(() => newMcpToken().secret, MCP_TOKEN_RE);
});

test('mcp prefix', () => {
  const { secret, prefix } = newMcpToken();
  assert.match(prefix, /^mm_[A-Za-z0-9_-]{6}$/);
  assert.equal(secret.slice(0, 9), prefix);
});

test('hashToken is sha256 hex and deterministic', () => {
  const h = hashToken('abc');
  assert.equal(h, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hashToken('abc'), h);
});

test('safeEqualHex', () => {
  const h = hashToken('abc');
  assert.equal(safeEqualHex(h, h), true);
  assert.equal(safeEqualHex(h, hashToken('abd')), false);
  assert.equal(safeEqualHex(h, h.slice(2)), false);
});

test('limiterClientKey', () => {
  assert.equal(limiterClientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(limiterClientKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(limiterClientKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey('2001:db8:1:2:ffff::1'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey(undefined), 'unknown');
});
