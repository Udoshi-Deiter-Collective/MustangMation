import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createInitialTopics, CONTENT_PILLARS } from '../data/topics';
import { combineWorkspace, resolveActiveTopicId, splitWorkspaceUpdate } from './workspaceView';
import type { WorkspaceData } from '../types/storage';

function fixture(): WorkspaceData {
  return {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: {},
    learnedHooks: [],
    learnedTemplates: [],
    banList: [],
    abHypotheses: [],
    monetization: { affiliateEligible: false } as unknown as WorkspaceData['monetization'],
  };
}

describe('resolveActiveTopicId', () => {
  it('keeps a live wanted topic', () => {
    assert.equal(resolveActiveTopicId(fixture(), 13), 13);
  });
  it('falls back for unknown ids', () => {
    const data = fixture();
    assert.equal(resolveActiveTopicId(data, 999999), data.topics.find((t) => !t.archived)?.id);
  });
  it('falls back for archived ids', () => {
    const data = fixture();
    const topics = data.topics.map((t) => (t.id === 13 ? { ...t, archived: true } : t));
    const next = { ...data, topics };
    const expected = topics.find((t) => !t.archived)?.id;
    assert.notEqual(expected, 13);
    assert.equal(resolveActiveTopicId(next, 13), expected);
  });
  it('uses the first topic when all are archived', () => {
    const data = fixture();
    const topics = data.topics.map((t) => ({ ...t, archived: true }));
    assert.equal(resolveActiveTopicId({ ...data, topics }, 13), topics[0].id);
  });
});

describe('combineWorkspace', () => {
  it('defaults the view and keeps data references', () => {
    const data = fixture();
    const combined = combineWorkspace(data, { activeTopicId: null, activeStage: null });
    assert.equal(combined.activeStage, 'home');
    assert.equal(combined.activeTopicId, data.topics.find((t) => !t.archived)?.id);
    assert.equal(combined.topics, data.topics);
    assert.equal(combined.pillars, data.pillars);
  });
});

describe('splitWorkspaceUpdate', () => {
  const prev = combineWorkspace(fixture(), { activeTopicId: 13, activeStage: 1 });
  it('view-only change', () => {
    const out = splitWorkspaceUpdate(prev, { ...prev, activeStage: 3 });
    assert.deepEqual(out.view, { activeTopicId: 13, activeStage: 3 });
    assert.equal(out.data, undefined);
  });
  it('data-only change', () => {
    const topics = prev.topics.map((t) => (t.id === 13 ? { ...t, title: 'Changed title' } : t));
    const out = splitWorkspaceUpdate(prev, { ...prev, topics });
    assert.equal(out.view, undefined);
    assert.equal(out.data?.topics.find((t) => t.id === 13)?.title, 'Changed title');
    assert.equal('activeStage' in (out.data ?? {}), false);
  });
  it('both', () => {
    const topics = prev.topics.map((t) => (t.id === 13 ? { ...t, title: 'X' } : t));
    const out = splitWorkspaceUpdate(prev, { ...prev, topics, activeStage: 2 });
    assert.ok(out.view && out.data);
  });
  it('nothing', () => {
    assert.deepEqual(splitWorkspaceUpdate(prev, prev), {});
    assert.deepEqual(splitWorkspaceUpdate(prev, { ...prev, topics: structuredClone(prev.topics) }), {});
  });
});
