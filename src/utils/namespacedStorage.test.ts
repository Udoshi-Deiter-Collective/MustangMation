import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adoptLegacyKeys, namespacedStorage } from './namespacedStorage';
import { LEGACY_DRAFTS_KEY, LEGACY_PENDING_KEY, OUTBOX_KEY_PREFIX, adoptOutboxes, writeOutbox, type OutboxRecord, type SyncStorage } from './syncOutbox';
import type { ItemWrite } from '../types/storage';
import { VIEW_STORAGE_KEY, loadViewState, saveViewState } from './viewState';

function memory(): SyncStorage & { dump(): string[] } {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    dump: () => [...map.keys()],
  };
}

test('namespaced storage reads, writes and enumerates only its own keys', () => {
  const base = memory();
  const u1 = namespacedStorage(base, 'u1');
  const u2 = namespacedStorage(base, 'u2');
  u1.setItem('k', 'v');
  u2.setItem('other', 'x');
  assert.equal(base.getItem('mm_user:u1:k'), 'v');
  assert.equal(u1.getItem('k'), 'v');
  assert.equal(u2.getItem('k'), null);
  assert.equal(u1.length, 1);
  assert.equal(u1.key(0), 'k');
  assert.equal(u1.key(1), null);
  u1.removeItem('k');
  assert.equal(base.getItem('mm_user:u1:k'), null);
  assert.equal(u2.getItem('other'), 'x');
});

test('invalid user ids throw', () => {
  const base = memory();
  assert.throws(() => namespacedStorage(base, 'a:b'));
  assert.throws(() => namespacedStorage(base, 'x'.repeat(65)));
  assert.throws(() => namespacedStorage(base, ''));
});

test('adoptOutboxes never sees another namespace', () => {
  const base = memory();
  const record: OutboxRecord = {
    v: 3, owner: 'tab-a', updatedAt: 0, released: true,
    queue: [{ key: 'k1', writes: [{ op: 'delete', kind: 'topic', id: 1 } as unknown as ItemWrite] }],
    unsent: [], drafts: [], alerts: [],
  };
  writeOutbox(namespacedStorage(base, 'u2'), record);
  const own = adoptOutboxes(namespacedStorage(base, 'u1'), 'tab-b', 10 * 60_000);
  assert.deepEqual(own.queue, []);
  const theirs = adoptOutboxes(namespacedStorage(base, 'u2'), 'tab-b', 10 * 60_000);
  assert.equal(theirs.queue.length, 1);
});

test('admin adopts legacy keys exactly once; editor leaves them', () => {
  const base = memory();
  base.setItem(`${OUTBOX_KEY_PREFIX}tab`, '{}');
  base.setItem(LEGACY_PENDING_KEY, 'p');
  base.setItem(LEGACY_DRAFTS_KEY, 'd');
  base.setItem(VIEW_STORAGE_KEY, '{"activeTopicId":3,"activeStage":2}');
  assert.equal(adoptLegacyKeys(base, 'e1', { role: 'editor' }), 0);
  assert.equal(base.length, 4);
  assert.equal(adoptLegacyKeys(base, 'a1', { role: 'admin' }), 4);
  assert.deepEqual(base.dump().filter((k) => !k.startsWith('mm_user:a1:')), []);
  assert.equal(adoptLegacyKeys(base, 'a1', { role: 'admin' }), 0);
  assert.deepEqual(loadViewState(namespacedStorage(base, 'a1')), { activeTopicId: 3, activeStage: 2 });
});

test('legacy value does not overwrite an existing namespaced key', () => {
  const base = memory();
  namespacedStorage(base, 'a1').setItem(LEGACY_PENDING_KEY, 'new');
  base.setItem(LEGACY_PENDING_KEY, 'old');
  adoptLegacyKeys(base, 'a1', { role: 'admin' });
  assert.equal(namespacedStorage(base, 'a1').getItem(LEGACY_PENDING_KEY), 'new');
  assert.equal(base.getItem(LEGACY_PENDING_KEY), null);
  assert.ok(base.dump().some((k) => k.includes(':legacy-')));
});

test('view state round-trips through a namespace', () => {
  const ns = namespacedStorage(memory(), 'u1');
  saveViewState({ activeTopicId: 5, activeStage: 'catalogue' }, ns);
  assert.deepEqual(loadViewState(ns), { activeTopicId: 5, activeStage: 'catalogue' });
});
