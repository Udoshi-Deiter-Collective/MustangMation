import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BAN_LIST, INITIAL_AB_HYPOTHESES, INITIAL_LEARNED_HOOKS, INITIAL_LEARNED_TEMPLATES, INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../data/sampleRun';
import { CONTENT_PILLARS, createInitialTopics } from '../data/topics';
import type { PipelineWorkspaceState } from '../types/pipeline';
import type { ItemChange, ItemVersions, WorkspaceData } from '../types/storage';
import { applyFeedbackActionToWorkspace } from './feedbackEngine';
import { addTopic, deleteTopics } from './taxonomy';
import { applyChanges, diffWorkspace, itemValue, stripView } from './workspaceDiff';

function seed(): PipelineWorkspaceState {
  return structuredClone({
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    activeTopicId: 13,
    activeStage: 2,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  }) as PipelineWorkspaceState;
}

function versionsFor(data: WorkspaceData): ItemVersions {
  return {
    topic: Object.fromEntries(data.topics.map((t) => [t.id, 2])),
    pillar: Object.fromEntries(data.pillars.map((p) => [p.id, 1])),
    run: Object.fromEntries(Object.keys(data.runs).map((k) => [Number(k), 4])),
    section: { banList: 1, learnedHooks: 1, learnedTemplates: 1, abHypotheses: 1, monetization: 1 },
  };
}

test('stripView removes the per-browser view fields only', () => {
  const view = stripView(seed()) as Record<string, unknown>;
  assert.equal('activeTopicId' in view, false);
  assert.equal('activeStage' in view, false);
  assert.ok(Array.isArray(view.topics));
  assert.ok(view.runs);
});

test('a title edit is exactly one update write', () => {
  const ws = seed();
  const base = stripView(ws);
  const next = stripView({ ...ws, topics: ws.topics.map((t) => (t.id === 13 ? { ...t, title: 'Renamed' } : t)) });
  const writes = diffWorkspace(base, next, versionsFor(base));
  assert.deepEqual(writes, [{
    op: 'update', kind: 'topic', id: 13, baseVersion: 2,
    changes: [{ field: 'title', base: ws.topics.find((t) => t.id === 13)!.title, next: 'Renamed' }],
  }]);
});

test('addTopic placement drives create placement', () => {
  const ws = seed();
  const base = stripView(ws);
  const top = addTopic(ws, { pillarId: ws.pillars[0].id, title: 'Top one', learningPearl: 'pearl', placement: 'top' });
  assert.ok(top.ok);
  if (!top.ok) return;
  const topWrites = diffWorkspace(base, stripView(top.workspace), versionsFor(base));
  const created = topWrites.find((w) => w.op === 'create' && w.kind === 'topic');
  assert.ok(created && created.op === 'create');
  const bottom = addTopic(ws, { pillarId: ws.pillars[0].id, title: 'Bottom one', learningPearl: 'pearl', placement: 'bottom' });
  assert.ok(bottom.ok);
  if (!bottom.ok) return;
  const bottomWrites = diffWorkspace(base, stripView(bottom.workspace), versionsFor(base));
  const appended = bottomWrites.find((w) => w.op === 'create' && w.kind === 'topic');
  assert.ok(appended && appended.op === 'create' && appended.placement === 'end');
  // topic list index decides placement: simulate a prepend directly
  const prepended = { ...base, topics: [{ ...base.topics[0], id: 9001, topicCode: '9001' }, ...base.topics] };
  const w = diffWorkspace(base, prepended, versionsFor(base)).find((x) => x.op === 'create');
  assert.ok(w && w.op === 'create' && w.placement === 'start');
});

test('deleteTopics yields run delete before topic delete plus priority updates', () => {
  const ws = seed();
  const withRun20 = { ...ws, runs: { ...ws.runs, 20: { ...SAMPLE_RUN_TOPIC_13, topicId: 20 } } };
  const base = stripView(withRun20);
  const result = deleteTopics(withRun20, [20]);
  assert.ok(result.ok);
  if (!result.ok) return;
  const writes = diffWorkspace(base, stripView(result.workspace), versionsFor(base));
  const deletes = writes.filter((w) => w.op === 'delete').map((w) => `${w.kind}:${(w as { id: number }).id}`);
  assert.deepEqual(deletes, ['run:20', 'topic:20']);
  assert.ok(writes.some((w) => w.op === 'update' && w.kind === 'topic' && w.changes.some((c) => c.field === 'priority')));
  const lastUpdate = writes.map((w) => w.op).lastIndexOf('update');
  assert.ok(writes.findIndex((w) => w.op === 'delete') > lastUpdate);
});

test('feedback action becomes topic, section and run updates', () => {
  const ws = seed();
  const run = ws.runs[13];
  const withAction = {
    ...ws,
    runs: {
      13: {
        ...run,
        stage5: {
          ...run.stage5!,
          feedbackActions: [
            ...run.stage5!.feedbackActions,
            {
              id: 'fb-hook', title: 'Hook', signalAndResponse: 's', routedTo: 'Stage 2' as const, applied: false,
              newHookFormula: { id: 'hook-new', formula: 'f', bestPillars: 'p' },
            },
          ],
        },
      },
    },
  };
  const afterBump = applyFeedbackActionToWorkspace(withAction, 13, 'fb-1');
  const afterHook = applyFeedbackActionToWorkspace(afterBump, 13, 'fb-hook');
  const base = stripView(withAction);
  const writes = diffWorkspace(base, stripView(afterHook), versionsFor(base));
  assert.ok(writes.some((w) => w.op === 'update' && w.kind === 'topic'));
  const hooks = writes.find((w) => w.op === 'update' && w.kind === 'section' && w.id === 'learnedHooks');
  assert.ok(hooks && hooks.op === 'update');
  assert.deepEqual(hooks.changes.map((c) => [c.field, c.after]), [['id:hook-new', null]]);
  const runWrite = writes.find((w) => w.op === 'update' && w.kind === 'run');
  assert.ok(runWrite && runWrite.op === 'update');
  assert.deepEqual(runWrite.changes.map((c) => c.field), ['stage5.feedbackActions']);
});

test('write ordering', () => {
  const ws = seed();
  const base = stripView(ws);
  const next: WorkspaceData = {
    ...base,
    pillars: [...base.pillars.slice(1), { ...base.pillars[0], id: 900, code: 'Z' }, { ...base.pillars[0], id: 901, code: 'Y' }].slice(0, base.pillars.length + 1),
    topics: [...base.topics.slice(1), { ...base.topics[0], id: 9001, topicCode: '9001' }],
    runs: { 9001: { ...SAMPLE_RUN_TOPIC_13, topicId: 9001 } },
    banList: [...base.banList, 'zzz'],
  };
  const writes = diffWorkspace(base, next, versionsFor(base));
  const label = (w: (typeof writes)[number]) => `${w.op}:${w.kind}`;
  const order = writes.map(label);
  const rank = (s: string) => ['create:pillar', 'create:topic', 'create:run', 'update', 'delete:run', 'delete:topic', 'delete:pillar']
    .findIndex((p) => (p === 'update' ? s.startsWith('update') : s === p));
  const ranks = order.map(rank);
  assert.ok(ranks.every((r) => r >= 0));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  assert.ok(order.includes('delete:run') && order.includes('delete:topic') && order.includes('create:pillar'));
});

test('embedded audio alone produces no write', () => {
  const ws = seed();
  const base = stripView(ws);
  const run = ws.runs[13];
  const next = { ...base, runs: { 13: { ...run, stage4: { ...run.stage4!, ttsAudioBase64: 'AAAA' } } } };
  assert.deepEqual(diffWorkspace(base, next, versionsFor(base)), []);
});

test('applyChanges replaces, removes, appends and bumps versions', () => {
  const ws = seed();
  const data = stripView(ws);
  const versions = versionsFor(data);
  const edited = { ...data.topics[0], title: 'Changed' };
  const fresh = { ...data.topics[0], id: 9002, topicCode: '9002' };
  const changes: ItemChange[] = [
    { kind: 'topic', id: edited.id, version: 7, deleted: false, value: edited },
    { kind: 'topic', id: 9002, version: 1, deleted: false, value: fresh },
    { kind: 'run', id: 13, version: 5, deleted: true, value: null },
    { kind: 'section', id: 'banList', version: 2, deleted: false, value: ['only'] },
  ];
  const out = applyChanges(data, versions, changes);
  assert.equal(out.data.topics[0].title, 'Changed');
  assert.equal(out.data.topics.at(-1)!.id, 9002);
  assert.equal(out.data.runs[13], undefined);
  assert.deepEqual(out.data.banList, ['only']);
  assert.equal(out.versions.topic[edited.id], 7);
  assert.equal(out.versions.run[13], undefined);
  assert.equal(out.versions.section.banList, 2);
  assert.equal(out.data.topics[1], data.topics[1]);
  assert.equal(out.data.pillars, data.pillars);
  assert.equal(versions.topic[edited.id], 2);
  assert.equal(itemValue(out.data, 'topic', 9002), fresh);
});
