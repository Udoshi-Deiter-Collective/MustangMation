import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoginLimiter } from './loginLimiter';

function setup(extra: { maxTracked?: number } = {}) {
  let t = 1_000_000;
  const limiter = createLoginLimiter({ perClient: 8, perAccount: 20, now: () => t, ...extra });
  return { limiter, advance: (ms: number) => { t += ms; } };
}

test('9th failure from one client is blocked for about 15 minutes; another client is not', () => {
  const { limiter } = setup();
  for (let i = 0; i < 8; i += 1) {
    assert.deepEqual(limiter.check('c1', null), { blocked: false });
    limiter.recordFailure('c1', null);
  }
  const res = limiter.check('c1', null);
  assert.ok(res.blocked);
  if (res.blocked) assert.ok(res.retryAfterSeconds > 890 && res.retryAfterSeconds <= 900);
  assert.deepEqual(limiter.check('c2', null), { blocked: false });
});

test('account counter blocks every client for that account only', () => {
  const { limiter } = setup();
  for (let i = 0; i < 20; i += 1) limiter.recordFailure(`client-${i}`, 'X');
  assert.ok(limiter.check('fresh', 'X').blocked);
  assert.deepEqual(limiter.check('fresh', 'Y'), { blocked: false });
});

test('recordSuccess clears the client counter but not the account counter', () => {
  const { limiter } = setup();
  for (let i = 0; i < 20; i += 1) limiter.recordFailure('c1', 'X');
  limiter.recordSuccess('c1');
  assert.ok(limiter.check('c1', 'X').blocked);
  assert.deepEqual(limiter.check('c1', null), { blocked: false });
});

test('unknown accounts (null id) create no account entries', () => {
  const { limiter } = setup();
  for (let i = 0; i < 5; i += 1) limiter.recordFailure('c1', null);
  assert.deepEqual(limiter.check('c1', 'X'), { blocked: false });
});

test('entries expire after the window', () => {
  const { limiter, advance } = setup();
  for (let i = 0; i < 8; i += 1) limiter.recordFailure('c1', null);
  assert.ok(limiter.check('c1', null).blocked);
  advance(15 * 60 * 1000 + 1);
  assert.deepEqual(limiter.check('c1', null), { blocked: false });
});

test('eviction removes the oldest client key, never an account key', () => {
  const { limiter } = setup({ maxTracked: 3 });
  for (let i = 0; i < 20; i += 1) limiter.recordFailure('a', 'X'); // ip:a + account:X
  limiter.recordFailure('b', null); // 3 entries
  limiter.recordFailure('c', null); // evicts ip:a
  limiter.recordFailure('d', null); // evicts ip:b
  assert.ok(limiter.check('zzz', 'X').blocked, 'account counter survives');
  assert.deepEqual(limiter.check('a', null), { blocked: false });
});

test('perAccount 0 disables the account counter; reset clears all', () => {
  const l = createLoginLimiter({ perClient: 2, perAccount: 0 });
  for (let i = 0; i < 50; i += 1) l.recordFailure(`c${i}`, 'X');
  assert.deepEqual(l.check('new', 'X'), { blocked: false });
  l.recordFailure('c', null);
  l.recordFailure('c', null);
  assert.ok(l.check('c', null).blocked);
  l.reset();
  assert.deepEqual(l.check('c', null), { blocked: false });
});
