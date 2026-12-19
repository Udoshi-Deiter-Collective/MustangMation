import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimeline, renderTimelineMarkdown, taskDuration, type TimelineInput } from './usabilityTimeline';

const input: TimelineInput = {
  audit: [
    { occurredAt: '2026-12-20T10:05:00Z', action: 'approval.granted', targetLabel: 'T013', details: { stage: 'storyboard' } },
    { occurredAt: '2026-12-20T10:00:00Z', action: 'auth.sign_in', targetLabel: null, details: null },
    { occurredAt: '2026-12-20T09:00:00Z', action: 'auth.sign_in', targetLabel: null, details: null },
  ],
  jobs: [
    { kind: 'render', state: 'succeeded', topicCode: 'T013', createdAt: '2026-12-20T10:06:00Z', finishedAt: '2026-12-20T10:08:30Z' },
    { kind: 'tts', state: 'running', topicCode: 'T013', createdAt: '2026-12-20T10:07:00Z', finishedAt: null },
  ],
  runs: [
    {
      topicId: 13,
      stage2GeneratedAt: '2026-12-20T10:02:00Z',
      stage3GeneratedAt: null,
      stage5GeneratedAt: '2026-12-21T10:00:00Z',
      stage5PublishedAt: null,
    },
  ],
  window: { from: '2026-12-20T09:30:00Z', to: '2026-12-20T11:00:00Z' },
};

test('merges sources in ascending time and drops events outside the window', () => {
  const events = buildTimeline(input);
  assert.deepEqual(
    events.map((e) => e.event),
    ['auth.sign_in', 'run.stage2.generated', 'approval.granted', 'job.render.created', 'job.tts.created', 'job.render.succeeded'],
  );
});

test('audit detail carries target label and stage', () => {
  const approval = buildTimeline(input).find((e) => e.event === 'approval.granted');
  assert.equal(approval?.detail, 'T013 · stage storyboard');
  assert.equal(approval?.source, 'audit');
});

test('unfinished jobs yield only the created event', () => {
  const tts = buildTimeline(input).filter((e) => e.event.startsWith('job.tts'));
  assert.deepEqual(tts.map((e) => e.event), ['job.tts.created']);
});

test('without a window nothing is dropped; invalid timestamps are skipped', () => {
  const events = buildTimeline({ ...input, window: undefined, audit: [...input.audit, { occurredAt: 'nope', action: 'x.y', targetLabel: null, details: null }] });
  assert.equal(events.length, 8);
  assert.ok(!events.some((e) => e.event === 'x.y'));
});

test('taskDuration measures seconds from first start to first later end', () => {
  const events = buildTimeline(input);
  assert.equal(taskDuration(events, 'job.render.created', 'job.render.succeeded'), 150);
  assert.equal(taskDuration(events, /^auth\.sign_in$/, 'approval.granted'), 300);
});

test('taskDuration returns null when start or end is missing, and ignores ends before the start', () => {
  const events = buildTimeline(input);
  assert.equal(taskDuration(events, 'job.render.succeeded', 'auth.sign_in'), null);
  assert.equal(taskDuration(events, 'nothing', 'approval.granted'), null);
});

test('renderTimelineMarkdown emits header and one row per event, escaping pipes', () => {
  const md = renderTimelineMarkdown([{ at: '2026-12-20T10:00:00.000Z', source: 'audit', event: 'a.b', detail: 'x|y' }]);
  const lines = md.trim().split('\n');
  assert.equal(lines[0], '| Time (UTC) | Source | Event | Detail |');
  assert.equal(lines.length, 3);
  assert.ok(lines[2].includes('x\\|y'));
});
