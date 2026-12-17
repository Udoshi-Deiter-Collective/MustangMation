import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import { createInitialTopics } from '../data/topics';
import type { ProductionRun } from '../types/pipeline';
import {
  JsonTooDeepError, LWW_FIELDS, MAX_CANONICAL_DEPTH, applyFieldUpdates, canonicalJson, describeField, describeItem, diffItem, isUnsafeFieldName,
  fieldsOf, stableEqual, stripStrippedFields,
} from './itemFields';

const topic13 = createInitialTopics().find((t) => t.id === 13)!;
const clone = <T,>(value: T): T => structuredClone(value);

test('topic fields exclude identity', () => {
  const fields = fieldsOf('topic', 13, topic13);
  assert.ok(fields.has('title'));
  assert.ok(fields.has('learningPearl'));
  assert.ok(fields.has('status'));
  assert.ok(!fields.has('id'));
});

test('run fields flatten stages, drop identity and embedded audio', () => {
  const run = clone(SAMPLE_RUN_TOPIC_13);
  run.stage4 = { ...run.stage4!, ttsAudioBase64: 'AAAA' };
  const fields = fieldsOf('run', 13, run);
  assert.ok(fields.has('stage3.scenes'));
  assert.ok(fields.has('stage3.criticFlags'));
  assert.ok(fields.has('stage3.verificationStatus'));
  assert.ok(fields.has('stage3.generatedAt'));
  assert.ok(fields.has('format'));
  assert.ok(!fields.has('topicId'));
  assert.ok(!fields.has('stage4.ttsAudioBase64'));
});

test('banList is a member set unless phrases repeat', () => {
  assert.deepEqual([...fieldsOf('section', 'banList', ['a', 'b'])], [['has:a', true], ['has:b', true]]);
  assert.deepEqual([...fieldsOf('section', 'banList', ['a', 'a'])], [['$list', ['a', 'a']]]);
});

test('keyed sections split by id, otherwise whole list', () => {
  const hooks = [{ id: 'h1', formula: 'x' }, { id: 'h2', formula: 'y' }];
  assert.deepEqual([...fieldsOf('section', 'learnedHooks', hooks).keys()], ['id:h1', 'id:h2']);
  assert.deepEqual([...fieldsOf('section', 'learnedHooks', [{ id: 'h1' }, { id: 'h1' }]).keys()], ['$list']);
  assert.deepEqual([...fieldsOf('section', 'learnedHooks', [{ formula: 'x' }]).keys()], ['$list']);
});

test('monetization splits by top-level key', () => {
  assert.deepEqual([...fieldsOf('section', 'monetization', { a: 1, b: 2 }).keys()], ['a', 'b']);
});

test('applyFieldUpdates creates and removes stage objects', () => {
  const bare: ProductionRun = { topicId: 13, format: 'rapid-30s', updatedAt: 't' };
  const withRender = applyFieldUpdates('run', 13, bare, [{ field: 'stage4.masterRender', next: { filename: 'a', downloadUrl: 'b' } }]) as ProductionRun;
  assert.deepEqual(withRender.stage4, { masterRender: { filename: 'a', downloadUrl: 'b' } });
  assert.equal(bare.stage4, undefined);
  const removed = applyFieldUpdates('run', 13, withRender, [{ field: 'stage4.masterRender' }]) as ProductionRun;
  assert.equal('stage4' in removed, false);
});

test('applyFieldUpdates positions list members', () => {
  assert.deepEqual(applyFieldUpdates('section', 'banList', ['a', 'b'], [{ field: 'has:c', next: true, after: null }]), ['c', 'a', 'b']);
  assert.deepEqual(applyFieldUpdates('section', 'banList', ['a', 'b'], [{ field: 'has:c', next: true, after: 'has:b' }]), ['a', 'b', 'c']);
  assert.deepEqual(applyFieldUpdates('section', 'banList', ['a', 'b'], [{ field: 'has:c', next: true, after: 'has:zzz' }]), ['a', 'b', 'c']);
  assert.deepEqual(applyFieldUpdates('section', 'banList', ['a', 'b'], [
    { field: 'has:c', next: true, after: null }, { field: 'has:d', next: true, after: null },
  ]), ['c', 'd', 'a', 'b']);
  assert.deepEqual(applyFieldUpdates('section', 'banList', ['a', 'b'], [{ field: 'has:a' }]), ['b']);
  const hooks = [{ id: 'h1', formula: 'x' }];
  assert.deepEqual(applyFieldUpdates('section', 'learnedHooks', hooks, [{ field: 'id:h0', next: { id: 'h0' }, after: null }]), [{ id: 'h0' }, { id: 'h1', formula: 'x' }]);
});

test('diffItem returns only changed fields and omits absent sides', () => {
  const next = { ...topic13, title: 'New title' };
  assert.deepEqual(diffItem('topic', 13, topic13, next), [{ field: 'title', base: topic13.title, next: 'New title' }]);
  const added = diffItem('topic', 13, topic13, { ...topic13, archived: true });
  assert.deepEqual(added, [{ field: 'archived', next: true }]);
  const removed = diffItem('topic', 13, { ...topic13, archived: true }, topic13);
  assert.deepEqual(removed, [{ field: 'archived', base: true }]);
});

test('diffItem ignores identity, stripped and server-owned fields', () => {
  const base = clone(SAMPLE_RUN_TOPIC_13);
  const next = clone(base);
  next.stage4 = { ...next.stage4!, ttsAudioBase64: 'AAAA' };
  next.stage5 = { ...next.stage5!, receipts: [{ id: 'r', platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: 'x', status: 'published', publishedAt: 't' }] };
  assert.deepEqual(diffItem('run', 13, base, next), []);
  const withOwned = diffItem('run', 13, base, next, { includeServerOwned: true });
  assert.deepEqual(withOwned.map((c) => c.field), ['stage5.receipts']);
});

test('MCP save_script style stage2 replacement diffs by field', () => {
  const base = clone(SAMPLE_RUN_TOPIC_13);
  const next = clone(base);
  next.stage2 = { ...next.stage2!, topicKeyword: 'BNPL', beats: [...next.stage2!.beats].reverse() };
  assert.deepEqual(diffItem('run', 13, base, next).map((c) => c.field), ['stage2.beats', 'stage2.topicKeyword']);
});

test('MCP save_publish_package style spread never touches receipts', () => {
  const base = clone(SAMPLE_RUN_TOPIC_13);
  base.stage5 = { ...base.stage5!, receipts: [{ id: 'r', platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: 'x', status: 'published', publishedAt: 't' }] };
  const next: ProductionRun = { ...base, stage5: { ...base.stage5!, generatedAt: 'later', package: { ...base.stage5!.package, note: 'changed' } as never } };
  assert.deepEqual(diffItem('run', 13, base, next).map((c) => c.field), ['stage5.generatedAt', 'stage5.package']);
});

test('added list members record their predecessor', () => {
  const changes = diffItem('section', 'banList', ['a', 'b'], ['x', 'a', 'b', 'c']);
  assert.deepEqual(changes, [
    { field: 'has:x', next: true, after: null },
    { field: 'has:c', next: true, after: 'has:b' },
  ]);
});

test('describe helpers', () => {
  assert.equal(describeField('run', 'stage2.payoffStatement'), 'Payoff statement');
  assert.equal(describeField('run', 'stage5.package'), 'Publishing package');
  assert.equal(describeField('section', 'has:foo'), 'Phrase "foo"');
  assert.equal(describeItem('run', 13), 'Run for topic 013');
  assert.equal(describeItem('section', 'banList'), 'Ban list');
  assert.match(describeItem('topic', 13, { topics: [topic13], pillars: [] }), /^Topic 013: /);
});

test('LWW exception is exactly the four derived fields', () => {
  assert.deepEqual(
    { run: [...LWW_FIELDS.run], topic: [...LWW_FIELDS.topic], pillar: [...LWW_FIELDS.pillar], section: [...LWW_FIELDS.section] },
    { run: ['updatedAt'], topic: ['priority', 'bumpedReason'], pillar: ['topicRange'], section: [] },
  );
});

test('stableEqual ignores key order and undefined properties', () => {
  assert.equal(stableEqual({ a: 1, b: { c: 2, d: undefined } }, { b: { c: 2 }, a: 1 }), true);
  assert.equal(stableEqual(undefined, undefined), true);
  assert.equal(stableEqual(undefined, null), false);
  assert.equal(canonicalJson({ b: 1, a: { z: 1, y: 2 } }), '{"a":{"y":2,"z":1},"b":1}');
});

function nestedArrays(depth: number): unknown {
  let value: unknown = [];
  for (let i = 1; i < depth; i += 1) value = [value];
  return value;
}

test('SEC-02-01: canonicalJson refuses hostile nesting with a typed 400 error instead of overflowing the stack', () => {
  assert.throws(() => canonicalJson(nestedArrays(5_000)), (err: unknown) => {
    assert.ok(err instanceof JsonTooDeepError, `expected JsonTooDeepError, got ${String(err)}`);
    assert.equal(err.statusCode, 400);
    assert.equal(err.code, 'JSON_TOO_DEEP');
    return true;
  });
  assert.throws(() => stableEqual(nestedArrays(5_000), []), JsonTooDeepError);
});

test('SEC-02-01: canonicalJson output is unchanged for nesting up to its bound', () => {
  const deep = nestedArrays(MAX_CANONICAL_DEPTH);
  assert.equal(canonicalJson(deep), JSON.stringify(deep));
  assert.throws(() => canonicalJson(nestedArrays(MAX_CANONICAL_DEPTH + 1)), JsonTooDeepError);
  assert.equal(canonicalJson({ b: [1, undefined, { d: 1, c: undefined }], a: null }), '{"a":null,"b":[1,null,{"d":1}]}');
});

test('stripStrippedFields removes embedded audio only', () => {
  const run = clone(SAMPLE_RUN_TOPIC_13);
  run.stage4 = { ...run.stage4!, ttsAudioBase64: 'AAAA' };
  const stripped = stripStrippedFields('run', run);
  assert.equal('ttsAudioBase64' in stripped.stage4!, false);
  assert.equal(run.stage4.ttsAudioBase64, 'AAAA');
});

test('SEC-02-02: isUnsafeFieldName flags prototype-bearing names in every field form', () => {
  for (const name of ['__proto__', 'constructor', 'prototype', 'stage2.__proto__', 'stage4.prototype', 'has:__proto__', 'id:constructor']) {
    assert.equal(isUnsafeFieldName(name), true, name);
  }
  for (const name of ['title', 'stage2.beats', 'has:get rich quick', 'id:hook-1', 'constructorNotes', '$item', '$list']) {
    assert.equal(isUnsafeFieldName(name), false, name);
  }
});

test('SEC-02-02: applyFieldUpdates never rewrites the prototype of the merged item', () => {
  const merged = applyFieldUpdates('topic', 13, clone(topic13), [
    { field: '__proto__', next: { injected: true } },
  ]) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.equal('injected' in merged, false);
  assert.equal(merged.title, topic13.title);
  const run = applyFieldUpdates('run', 13, clone(SAMPLE_RUN_TOPIC_13), [
    { field: 'stage2.__proto__', next: { injected: true } },
  ]) as { stage2: Record<string, unknown> };
  assert.equal(Object.getPrototypeOf(run.stage2), Object.prototype);
  assert.equal('injected' in run.stage2, false);
  assert.equal(({} as Record<string, unknown>).injected, undefined);
});
