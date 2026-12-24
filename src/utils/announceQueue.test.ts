import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANK_MS, CLEAR_AFTER_MS, createAnnouncementQueue, HOLD_MS } from './announceQueue';
import type { Politeness } from './announce';

function harness() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const shown: Array<[Politeness, string]> = [];
  const queue = createAnnouncementQueue((p, t) => shown.push([p, t]), {
    setTimer: (fn, ms) => {
      seq += 1;
      timers.set(seq, { at: now + ms, fn });
      return seq;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { queue, advance, shown, timers };
}

const nonBlank = (shown: Array<[Politeness, string]>, p: Politeness) => shown.filter(([q, t]) => q === p && t !== '').map(([, t]) => t);

test('two distinct same-politeness messages pushed together are both shown, in order', () => {
  const h = harness();
  h.queue.push('polite', 'X started for topic 4.');
  h.queue.push('polite', 'Scripting.');
  h.advance(BLANK_MS);
  assert.deepEqual(nonBlank(h.shown, 'polite'), ['X started for topic 4.']);
  h.advance(HOLD_MS + BLANK_MS);
  assert.deepEqual(nonBlank(h.shown, 'polite'), ['X started for topic 4.', 'Scripting.']);
});

test('the first message stays visible for the hold time before the second replaces it', () => {
  const h = harness();
  h.queue.push('polite', 'one');
  h.queue.push('polite', 'two');
  h.advance(BLANK_MS + HOLD_MS - 1);
  assert.deepEqual(nonBlank(h.shown, 'polite'), ['one']);
});

test('politeness levels do not block each other', () => {
  const h = harness();
  h.queue.push('polite', 'p');
  h.queue.push('assertive', 'a');
  h.advance(BLANK_MS);
  assert.deepEqual(nonBlank(h.shown, 'polite'), ['p']);
  assert.deepEqual(nonBlank(h.shown, 'assertive'), ['a']);
});

test('an identical repeat is blanked between so it is re-read', () => {
  const h = harness();
  h.queue.push('polite', 'same');
  h.queue.push('polite', 'same');
  h.advance(BLANK_MS + HOLD_MS + BLANK_MS);
  assert.deepEqual(h.shown.map(([, t]) => t), ['', 'same', '', 'same']);
});

test('text is cleared after the last message and a new push cancels the pending clear', () => {
  const h = harness();
  h.queue.push('polite', 'one');
  h.advance(BLANK_MS + HOLD_MS + CLEAR_AFTER_MS);
  assert.equal(h.shown.at(-1)?.[1], '');
  const before = h.shown.length;
  h.queue.push('polite', 'two');
  h.advance(BLANK_MS);
  assert.equal(h.shown.at(-1)?.[1], 'two');
  h.advance(CLEAR_AFTER_MS - 1 + HOLD_MS);
  assert.equal(h.shown.length > before, true);
});

test('dispose stops all pending work', () => {
  const h = harness();
  h.queue.push('polite', 'one');
  h.queue.push('polite', 'two');
  h.queue.dispose();
  h.advance(10_000);
  assert.deepEqual(nonBlank(h.shown, 'polite'), []);
  assert.equal(h.timers.size, 0);
});
