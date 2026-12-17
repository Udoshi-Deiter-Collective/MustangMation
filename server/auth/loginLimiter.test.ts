import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoginLimiter, UNKNOWN_ACCOUNT_PREFIX } from './loginLimiter';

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

test('recordSuccess takes one failure off the client counter and leaves the account counter (IN-A05)', () => {
  const { limiter } = setup();
  for (let i = 0; i < 20; i += 1) limiter.recordFailure('c1', 'X');
  limiter.recordSuccess('c1');
  assert.ok(limiter.check('c1', 'X').blocked);
  assert.equal(limiter.clientFailures('c1'), 19);
  assert.ok(limiter.check('c1', null).blocked, 'one success does not wipe 19 failures');

  // Alternating 7 guesses with one valid sign-in no longer resets the limit.
  const { limiter: l2 } = setup();
  let blockedAt = -1;
  for (let round = 0; round < 10 && blockedAt < 0; round += 1) {
    for (let i = 0; i < 7; i += 1) {
      if (l2.check('spray', null).blocked) { blockedAt = round; break; }
      l2.recordFailure('spray', null);
    }
    l2.recordSuccess('spray');
  }
  assert.ok(blockedAt >= 0 && blockedAt <= 2, `spraying should be blocked within a few rounds (round ${blockedAt})`);

  const { limiter: l3 } = setup();
  l3.recordFailure('typo', null);
  l3.recordSuccess('typo');
  assert.equal(l3.clientFailures('typo'), 0);
  l3.recordSuccess('never-failed');
  assert.equal(l3.clientFailures('never-failed'), 0);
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

test('verdicts name their scope; the client limit wins when both trip', () => {
  const { limiter } = setup();
  for (let i = 0; i < 20; i += 1) limiter.recordFailure(`client-${i}`, 'X');
  assert.deepEqual(limiter.check('fresh', 'X'), { blocked: true, retryAfterSeconds: 900, scope: 'account' });
  for (let i = 0; i < 8; i += 1) limiter.recordFailure('c1', null);
  const both = limiter.check('c1', 'X');
  assert.ok(both.blocked && both.scope === 'client');
  assert.equal(limiter.clientFailures('c1'), 8);
  assert.equal(limiter.clientFailures('nobody'), 0);
});

test('unknown-email keys count like accounts but are evictable', () => {
  const { limiter } = setup({ maxTracked: 3 });
  const unknown = `${UNKNOWN_ACCOUNT_PREFIX}abc`;
  for (let i = 0; i < 20; i += 1) limiter.recordFailure(`c${i % 2}`, unknown);
  assert.ok(limiter.check('fresh', unknown).blocked);
  limiter.recordFailure('d', null); // the map is full: the oldest non-account key goes first
  limiter.recordFailure('e', null);
  limiter.recordFailure('f', null);
  assert.deepEqual(limiter.check('fresh', unknown), { blocked: false });
});
