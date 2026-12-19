import assert from 'node:assert/strict';
import { test } from 'node:test';
import { focusStageHeading, focusStageHeadingWhenReady, labelStageHeading, SIGN_IN_TITLE, STAGE_NAMES, stageDocumentTitle } from './stageFocus';

function fakeH1(attrs: Record<string, string> = {}) {
  const a = { ...attrs };
  let focused = 0;
  const el = {
    getAttribute: (n: string) => (n in a ? a[n] : null),
    hasAttribute: (n: string) => n in a,
    setAttribute: (n: string, v: string) => {
      a[n] = v;
    },
    focus: () => {
      focused += 1;
    },
  };
  return { el, a, focused: () => focused, root: { querySelector: (s: string) => (s === 'h1' ? el : null) } };
}

test('stageDocumentTitle uses the fixed stage name', () => {
  assert.equal(stageDocumentTitle(2), 'AI Script Writer - MustangMation Studio');
  assert.equal(stageDocumentTitle('catalogue'), 'Video Catalogue - MustangMation Studio');
  assert.equal(SIGN_IN_TITLE, 'Sign in - MustangMation Studio');
});

test('STAGE_NAMES covers all seven stages', () => {
  assert.equal(Object.keys(STAGE_NAMES).length, 7);
});

test('labelStageHeading assigns id and tabindex when absent', () => {
  const h = fakeH1();
  labelStageHeading(h.root);
  assert.equal(h.a.id, 'stage-heading');
  assert.equal(h.a.tabindex, '-1');
});

test('labelStageHeading keeps an existing id and tabindex', () => {
  const h = fakeH1({ id: 'mine', tabindex: '0' });
  labelStageHeading(h.root);
  assert.equal(h.a.id, 'mine');
  assert.equal(h.a.tabindex, '0');
});

test('focusStageHeading focuses the h1 and returns true', () => {
  const h = fakeH1();
  assert.equal(focusStageHeading(h.root), true);
  assert.equal(h.focused(), 1);
});

test('missing h1 returns false / null', () => {
  const root = { querySelector: () => null };
  assert.equal(focusStageHeading(root), false);
  assert.equal(labelStageHeading(root), null);
  assert.equal(focusStageHeading(null), false);
});

function manualFrames() {
  const queue: Array<() => void> = [];
  return {
    scheduler: { request: (fn: () => void) => queue.push(fn), cancel: () => { queue.length = 0; } },
    step: () => queue.shift()?.(),
    pending: () => queue.length,
  };
}

test('focusStageHeadingWhenReady retries until the h1 mounts, then focuses it', () => {
  const h = fakeH1();
  let mounted = false;
  const f = manualFrames();
  const results: boolean[] = [];
  focusStageHeadingWhenReady(() => (mounted ? h.root : { querySelector: () => null }), f.scheduler, (ok) => results.push(ok));
  f.step();
  f.step();
  assert.equal(h.focused(), 0);
  mounted = true;
  f.step();
  assert.equal(h.focused(), 1);
  assert.deepEqual(results, [true]);
  assert.equal(f.pending(), 0);
});

test('focusStageHeadingWhenReady gives up after the frame budget', () => {
  const f = manualFrames();
  const results: boolean[] = [];
  focusStageHeadingWhenReady(() => ({ querySelector: () => null }), f.scheduler, (ok) => results.push(ok), 3);
  for (let i = 0; i < 10; i += 1) f.step();
  assert.deepEqual(results, [false]);
});

test('focusStageHeadingWhenReady cancel stops further attempts', () => {
  const h = fakeH1();
  const f = manualFrames();
  const cancel = focusStageHeadingWhenReady(() => h.root, f.scheduler);
  cancel();
  f.step();
  assert.equal(h.focused(), 0);
});
