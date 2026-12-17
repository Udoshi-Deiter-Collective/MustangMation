import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import {
  KDF_CONCURRENCY,
  KDF_QUEUE_LIMIT,
  KdfBusyError,
  PASSWORD_POLICY_MESSAGES,
  checkPasswordPolicy,
  hashPassword,
  needsRehash,
  verifyPassword,
} from './passwords';
import { normalizeEmail } from './email';

const EMAIL = 'sanjay.u@example.com';

test('policy: length bounds count code points', () => {
  assert.equal(checkPasswordPolicy('abcdefghijk', EMAIL), 'PASSWORD_TOO_SHORT');
  assert.equal(checkPasswordPolicy('zebra quartz jumps', EMAIL), null);
  assert.equal(checkPasswordPolicy('x'.repeat(257), EMAIL), 'PASSWORD_TOO_LONG');
  assert.equal(checkPasswordPolicy('😀'.repeat(12), EMAIL), null);
  assert.equal(checkPasswordPolicy('😀'.repeat(11), EMAIL), 'PASSWORD_TOO_SHORT');
});

test('policy: no composition rules', () => {
  assert.equal(checkPasswordPolicy('a few random words', EMAIL), null);
  assert.equal(checkPasswordPolicy('qzxvbnmlkjhg', EMAIL), null);
});

test('policy: common passwords rejected case-insensitively', () => {
  assert.equal(checkPasswordPolicy('password1234', EMAIL), 'PASSWORD_COMMON');
  assert.equal(checkPasswordPolicy('Password1234', EMAIL), 'PASSWORD_COMMON');
  assert.equal(checkPasswordPolicy('123456789012', EMAIL), 'PASSWORD_COMMON');
});

test('policy: email local part', () => {
  assert.equal(checkPasswordPolicy('my sanjay.u secret pw', EMAIL), 'PASSWORD_CONTAINS_EMAIL');
  assert.equal(checkPasswordPolicy('my SANJAY.U secret pw', EMAIL), 'PASSWORD_CONTAINS_EMAIL');
  assert.equal(checkPasswordPolicy('abababababab', 'ab@x.io'), null);
});

test('policy messages', () => {
  assert.equal(PASSWORD_POLICY_MESSAGES.PASSWORD_TOO_SHORT, 'Use at least 12 characters.');
  assert.equal(PASSWORD_POLICY_MESSAGES.PASSWORD_TOO_LONG, 'Use at most 256 characters.');
  assert.equal(PASSWORD_POLICY_MESSAGES.PASSWORD_COMMON, 'That password is too common. Pick something less guessable.');
  assert.equal(PASSWORD_POLICY_MESSAGES.PASSWORD_CONTAINS_EMAIL, "Don't include your email name in your password.");
});

test('hash format, salting, verify, rehash', async () => {
  const a = await hashPassword('correct horse battery');
  const b = await hashPassword('correct horse battery');
  assert.match(a, /^scrypt\$ln=17,r=8,p=1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('correct horse battery', a), true);
  assert.equal(await verifyPassword('wrong horse battery', a), false);
  assert.equal(needsRehash(a), false);
  assert.equal(needsRehash(a.replace('ln=17', 'ln=15')), true);
});

test('verify never throws on missing or malformed hashes', async () => {
  assert.equal(await verifyPassword('x', null), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.equal(await verifyPassword('x', 'scrypt$ln=30,r=8,p=1$AAAA$AAAA'), false);
  assert.equal(await verifyPassword('x', 'scrypt$ln=17,r=8,p=1$AAAA$AAAA'), false);
});

test('normalizeEmail', () => {
  assert.equal(normalizeEmail('  Sanjay@Example.COM '), 'sanjay@example.com');
  assert.equal(normalizeEmail('admin@localhost'), 'admin@localhost');
  for (const bad of ['no-at-sign', 'a@', '@b', 'a b@c', 123, null, undefined, 'a@b\u0000c', `${'a'.repeat(250)}@b.co`]) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
});

test('KDF runs are capped and a full queue is refused as busy, not as a wrong password (IN-A04)', async () => {
  // The cheapest parameters parse() accepts, so the flood stays fast.
  const salt = randomBytes(16);
  const key = scryptSync('a cheap test password'.normalize('NFKC'), salt, 32, { N: 2 ** 14, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const stored = `scrypt$ln=14,r=8,p=1$${salt.toString('base64')}$${key.toString('base64')}`;
  const total = KDF_CONCURRENCY + KDF_QUEUE_LIMIT + 3;
  const results = await Promise.allSettled(Array.from({ length: total }, () => verifyPassword('a cheap test password', stored)));
  const ok = results.filter((r) => r.status === 'fulfilled');
  const busy = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, KDF_CONCURRENCY + KDF_QUEUE_LIMIT);
  assert.ok(ok.every((r) => r.status === 'fulfilled' && r.value === true));
  assert.equal(busy.length, 3);
  for (const r of busy) {
    assert.ok(r.status === 'rejected' && r.reason instanceof KdfBusyError);
    assert.equal((r.reason as KdfBusyError).statusCode, 429);
  }
  // Slots are released: the next call runs normally.
  assert.equal(await verifyPassword('a cheap test password', stored), true);
});
