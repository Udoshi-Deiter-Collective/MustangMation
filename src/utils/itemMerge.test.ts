import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import { createInitialTopics } from '../data/topics';
import type { ProductionRun, TopicItem } from '../types/pipeline';
import type { FieldChange, FieldExpectation, ItemWrite } from '../types/storage';
import { mergeItem, rebaseItem, type StoredItemState } from './itemMerge';

const topic13: TopicItem = createInitialTopics().find((t) => t.id === 13)!;
const live = (value: unknown, version = 3): StoredItemState => ({ value, version, deleted: false });
const update = (kind: 'topic' | 'run' | 'section' | 'pillar', id: number | 'banList' | 'learnedHooks', changes: FieldChange[], baseVersion = 3, expect?: FieldExpectation[]): ItemWrite =>
  ({ op: 'update', kind, id, baseVersion, changes, ...(expect ? { expect } : {}) });

test('update against current version applies', () => {
  const out = mergeItem('topic', 13, live(topic13), update('topic', 13, [{ field: 'title', base: topic13.title, next: 'Mine' }]));
  assert.equal(out.status, 'applied');
  if (out.status === 'applied') assert.equal((out.value as TopicItem).title, 'Mine');
});

test('different fields on a stale base merge', () => {
  const current = { ...topic13, title: 'Theirs' };
  const out = mergeItem('topic', 13, live(current, 5), update('topic', 13, [{ field: 'learningPearl', base: topic13.learningPearl, next: 'Mine' }], 3));
  assert.equal(out.status, 'applied');
  if (out.status === 'applied') {
    const merged = out.value as TopicItem;
    assert.equal(merged.title, 'Theirs');
    assert.equal(merged.learningPearl, 'Mine');
  }
});

test('same field, different values is a conflict that keeps the other changes', () => {
  const current = { ...topic13, title: 'Theirs' };
  const out = mergeItem('topic', 13, live(current, 5), update('topic', 13, [
    { field: 'title', base: topic13.title, next: 'Mine' },
    { field: 'learningPearl', base: topic13.learningPearl, next: 'Mine pearl' },
  ], 3));
  assert.equal(out.status, 'conflict');
  if (out.status === 'conflict') {
    assert.deepEqual(out.conflicts, [{ field: 'title', yours: 'Mine', theirs: 'Theirs', base: topic13.title }]);
    const merged = out.merged as TopicItem;
    assert.equal(merged.title, 'Theirs');
    assert.equal(merged.learningPearl, 'Mine pearl');
  }
});

test('update already present is unchanged', () => {
  const out = mergeItem('topic', 13, live({ ...topic13, title: 'Same' }), update('topic', 13, [{ field: 'title', base: topic13.title, next: 'Same' }]));
  assert.equal(out.status, 'unchanged');
});

test('derived fields are last-writer-wins', () => {
  const run: ProductionRun = { ...SAMPLE_RUN_TOPIC_13, updatedAt: 'theirs' };
  const runOut = mergeItem('run', 13, live(run), update('run', 13, [{ field: 'updatedAt', base: 'older', next: 'mine' }]));
  assert.equal(runOut.status, 'applied');
  if (runOut.status === 'applied') assert.equal((runOut.value as ProductionRun).updatedAt, 'mine');
  const topicOut = mergeItem('topic', 13, live({ ...topic13, priority: 9 }), update('topic', 13, [{ field: 'priority', base: 2, next: 4 }]));
  assert.equal(topicOut.status, 'applied');
});

test('banList members merge from both writers', () => {
  const out = mergeItem('section', 'banList', live(['a', 'b', 'y']), update('section', 'banList', [{ field: 'has:x', next: true, after: 'has:b' }]));
  assert.equal(out.status, 'applied');
  if (out.status === 'applied') assert.deepEqual(out.value, ['a', 'b', 'x', 'y']);
});

test('removing an already removed phrase is unchanged', () => {
  const out = mergeItem('section', 'banList', live(['b']), update('section', 'banList', [{ field: 'has:a', base: true }]));
  assert.equal(out.status, 'unchanged');
});

test('keyed entries merge unless the same entry clashes', () => {
  const h1 = { id: 'h1', formula: 'f1', bestPillars: 'p', sourceTopicId: 1, winMetric: 'm' };
  const h2 = { id: 'h2', formula: 'f2', bestPillars: 'p', sourceTopicId: 1, winMetric: 'm' };
  const current = [h1, { ...h2, formula: 'theirs' }];
  const ok = mergeItem('section', 'learnedHooks', live(current), update('section', 'learnedHooks', [{ field: 'id:h1', base: h1, next: { ...h1, formula: 'mine' } }]));
  assert.equal(ok.status, 'applied');
  const clash = mergeItem('section', 'learnedHooks', live(current), update('section', 'learnedHooks', [{ field: 'id:h2', base: h2, next: { ...h2, formula: 'mine' } }]));
  assert.equal(clash.status, 'conflict');
  if (clash.status === 'conflict') assert.equal(clash.conflicts[0].field, 'id:h2');
});

test('editing a deleted or missing item conflicts on $item', () => {
  const write = update('topic', 13, [{ field: 'title', base: 'a', next: 'b' }]);
  for (const current of [null, { value: null, version: 4, deleted: true }]) {
    const out = mergeItem('topic', 13, current, write);
    assert.equal(out.status, 'conflict');
    if (out.status === 'conflict') assert.deepEqual(out.conflicts, [{ field: '$item', theirs: null }]);
  }
});

test('delete rules', () => {
  const del = (baseVersion: number): ItemWrite => ({ op: 'delete', kind: 'topic', id: 13, baseVersion });
  const ok = mergeItem('topic', 13, live(topic13, 3), del(3));
  assert.deepEqual(ok, { status: 'applied', value: null, deleted: true });
  const stale = mergeItem('topic', 13, live({ ...topic13, title: 'Edited' }, 4), del(3));
  assert.equal(stale.status, 'conflict');
  if (stale.status === 'conflict') {
    assert.equal(stale.conflicts[0].field, '$item');
    assert.equal((stale.conflicts[0].theirs as TopicItem).title, 'Edited');
  }
  assert.equal(mergeItem('topic', 13, null, del(1)).status, 'unchanged');
  assert.equal(mergeItem('topic', 13, { value: null, version: 5, deleted: true }, del(1)).status, 'unchanged');
});

test('create rules', () => {
  const create: ItemWrite = { op: 'create', kind: 'topic', id: 13, value: { ...topic13 } };
  assert.equal(mergeItem('topic', 13, null, create).status, 'applied');
  const revived = mergeItem('topic', 13, { value: null, version: 5, deleted: true }, create);
  assert.equal(revived.status, 'applied');
  assert.equal(mergeItem('topic', 13, live(topic13), create).status, 'unchanged');
  const different = mergeItem('topic', 13, live({ ...topic13, title: 'Other' }), create);
  assert.equal(different.status, 'conflict');
});

test('server-owned and identity fields are rejected, stripped audio ignored', () => {
  const run = live(SAMPLE_RUN_TOPIC_13);
  const owned = mergeItem('run', 13, run, update('run', 13, [{ field: 'stage5.receipts', next: [] }]));
  assert.equal(owned.status, 'rejected');
  if (owned.status === 'rejected') assert.match(owned.error, /recorded by the server/);
  const acked = mergeItem('run', 13, run, update('run', 13, [{ field: 'claimAcknowledgements', next: {} }]));
  assert.equal(acked.status, 'rejected');
  if (acked.status === 'rejected') assert.match(acked.error, /recorded by the server/);
  assert.equal(mergeItem('topic', 13, live(topic13), update('topic', 13, [{ field: 'id', base: 13, next: 14 }])).status, 'rejected');
  const audio = mergeItem('run', 13, run, update('run', 13, [{ field: 'stage4.ttsAudioBase64', next: 'AAAA' }]));
  assert.equal(audio.status, 'unchanged');
});

test('expect entries conflict when the field moved', () => {
  const out = mergeItem('topic', 13, live({ ...topic13, status: 'producing' }), update('topic', 13,
    [{ field: 'title', base: topic13.title, next: 'Mine' }], 3, [{ field: 'status', base: 'queued' }]));
  assert.equal(out.status, 'conflict');
  if (out.status === 'conflict') {
    assert.deepEqual(out.conflicts, [{ field: 'status', theirs: 'producing', base: 'queued' }]);
  }
});

test('rebaseItem keeps local-only, takes server-only, flags both-changed', () => {
  const base = { ...topic13 };
  const local = { ...base, title: 'Local title', learningPearl: 'Local pearl' };
  const server = { ...base, learningPearl: 'Server pearl', status: 'scripting' as const };
  const out = rebaseItem('topic', 13, base, local, server);
  const value = out.value as TopicItem;
  assert.equal(value.title, 'Local title');
  assert.equal(value.status, 'scripting');
  assert.equal(value.learningPearl, 'Server pearl');
  assert.deepEqual(out.conflicts.map((c) => c.field), ['learningPearl']);
});

test('rebaseItem handles server deletes and local deletes', () => {
  const local = { ...topic13, title: 'Edited' };
  const gone = rebaseItem('topic', 13, topic13, local, null);
  assert.equal(gone.value, null);
  assert.deepEqual(gone.conflicts.map((c) => c.field), ['$item']);
  assert.deepEqual(rebaseItem('topic', 13, topic13, null, topic13), { value: null, conflicts: [] });
  assert.equal(rebaseItem('topic', 13, topic13, null, { ...topic13, title: 'x' }).conflicts[0].field, '$item');
});

test('SEC-02-02: prototype-bearing field names are rejected before any merge', () => {
  const run = structuredClone(SAMPLE_RUN_TOPIC_13) as ProductionRun;
  for (const [kind, id, value, field] of [
    ['topic', 13, topic13, '__proto__'],
    ['topic', 13, topic13, 'constructor'],
    ['topic', 13, topic13, 'prototype'],
    ['run', 13, run, 'stage2.__proto__'],
    ['run', 13, run, 'stage3.constructor'],
    ['section', 'learnedHooks', [], 'id:__proto__'],
  ] as const) {
    const out = mergeItem(kind, id, live(value), update(kind, id, [{ field, next: { title: 'inherited' } }]));
    assert.equal(out.status, 'rejected', `${kind} ${field}`);
    if (out.status === 'rejected') assert.match(out.error, /not allowed/);
  }
  const expectOnly = mergeItem('topic', 13, live(topic13), update('topic', 13, [{ field: 'title', base: topic13.title, next: 'Mine' }], 3, [{ field: '__proto__' }]));
  assert.equal(expectOnly.status, 'rejected');
});

test('SEC-02-02: the audit reproduction cannot produce an item without its title', () => {
  const out = mergeItem('topic', 13, live(topic13), update('topic', 13, [
    { field: '__proto__', next: { ...topic13 } },
    { field: 'title', base: topic13.title },
  ]));
  assert.equal(out.status, 'rejected');
});

test('telemetry merges per platform and conflicts only on the same platform', () => {
  const run = (tiktok: number, ig: number) => ({ topicId: 1, stage5: { telemetry: [{ platform: 'TikTok', views48h: tiktok }, { platform: 'IG Reels', views48h: ig }] } });
  const merged = rebaseItem('run', 1, run(0, 0), run(5, 0), run(0, 1200));
  assert.deepEqual(merged, { value: run(5, 1200), conflicts: [] });
  const clash = rebaseItem('run', 1, run(0, 0), run(5, 0), run(9, 1200));
  assert.equal(clash.conflicts.length, 1);
  assert.deepEqual(clash.value, run(9, 1200));
});
