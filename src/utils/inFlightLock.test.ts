import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInFlightLock } from './inFlightLock';

test('a second submission for the same key is refused while the first is in flight (P3 WR-07)', async () => {
  const lock = createInFlightLock<number>();
  let release: () => void = () => {};
  let sent = 0;
  const first = lock.run(13, async () => {
    sent += 1;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return 'job-1';
  }, 'busy');
  assert.equal(lock.isHeld(13), true);
  await assert.rejects(lock.run(13, async () => {
    sent += 1;
    return 'job-2';
  }, 'busy'), /busy/);
  // Another topic is independent.
  assert.equal(await lock.run(14, async () => 'other', 'busy'), 'other');
  release();
  assert.equal(await first, 'job-1');
  assert.equal(sent, 1);
  assert.equal(lock.isHeld(13), false);
});

test('a failed submission releases the lock', async () => {
  const lock = createInFlightLock<number>();
  await assert.rejects(lock.run(13, async () => {
    throw new Error('network');
  }, 'busy'), /network/);
  assert.equal(await lock.run(13, async () => 'retry', 'busy'), 'retry');
});
