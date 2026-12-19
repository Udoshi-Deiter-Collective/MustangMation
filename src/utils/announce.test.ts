import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ANNOUNCE_DEDUP_MS, announce, resetAnnouncerForTests, subscribeAnnouncements, type Announcement } from './announce';

afterEach(() => resetAnnouncerForTests());

function collect(): Announcement[] {
  const seen: Announcement[] = [];
  subscribeAnnouncements((a) => seen.push(a));
  return seen;
}

test('defaults to polite', () => {
  const seen = collect();
  announce('Render finished for topic 013.');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].politeness, 'polite');
  assert.equal(seen[0].message, 'Render finished for topic 013.');
});

test('assertive politeness is delivered', () => {
  const seen = collect();
  announce('X', 'assertive');
  assert.equal(seen[0].politeness, 'assertive');
});

test('identical message within the window is spoken once', () => {
  const seen = collect();
  announce('Same', 'polite', 1000);
  announce('Same', 'polite', 1000 + ANNOUNCE_DEDUP_MS - 1);
  assert.equal(seen.length, 1);
});

test('identical message after the window is spoken again', () => {
  const seen = collect();
  announce('Same', 'polite', 1000);
  announce('Same', 'polite', 1000 + ANNOUNCE_DEDUP_MS + 1);
  assert.equal(seen.length, 2);
});

test('different politeness is not de-duplicated', () => {
  const seen = collect();
  announce('Same', 'polite', 1000);
  announce('Same', 'assertive', 1001);
  assert.equal(seen.length, 2);
});

test('empty and whitespace messages are ignored; long messages are capped', () => {
  const seen = collect();
  announce('');
  announce('   ');
  announce(`  ${'a'.repeat(400)}  `);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].message.length, 300);
});

test('unsubscribe stops delivery and reset clears state', () => {
  const seen: Announcement[] = [];
  const off = subscribeAnnouncements((a) => seen.push(a));
  off();
  announce('A');
  assert.equal(seen.length, 0);
  subscribeAnnouncements((a) => seen.push(a));
  announce('B', 'polite', 5000);
  assert.equal(seen.length, 1);
  resetAnnouncerForTests();
  subscribeAnnouncements((a) => seen.push(a));
  announce('B', 'polite', 5001);
  assert.equal(seen.length, 2);
});

test('allowRepeat speaks an identical message again inside the window', () => {
  const seen = collect();
  announce('Same', 'assertive', 1000, { allowRepeat: true });
  announce('Same', 'assertive', 1001, { allowRepeat: true });
  assert.equal(seen.length, 2);
});
