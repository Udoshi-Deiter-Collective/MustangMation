import assert from 'node:assert/strict';
import { test } from 'node:test';
import { focusStageHeading, labelStageHeading, SIGN_IN_TITLE, STAGE_NAMES, stageDocumentTitle } from './stageFocus';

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
