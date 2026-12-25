import test from 'node:test';
import assert from 'node:assert/strict';
import type { HookVariant } from '../types/pipeline';
import { scoreHook } from './hookRubric';

test('scoreHook rewards tight spoken lead, concrete figure, question cue, and clean ban-list', () => {
  const tight: HookVariant = {
    id: 'b',
    label: 'Variant B · Spoken question',
    mechanic: 'Spoken question',
    line: 'Why does water expand 9% when it freezes?',
    visualCue: '9% expansion marked on a beaker',
  };
  const banned: HookVariant = {
    id: 'a',
    label: 'Variant A · Generic intro',
    mechanic: 'Generic intro',
    line: 'Hey guys welcome back today we are talking about how ice crystals form in water.',
    visualCue: 'Logo fade',
  };

  const scoreTight = scoreHook(tight, 165, ['hey guys', 'welcome back']);
  const scoreBanned = scoreHook(banned, 165, ['hey guys', 'welcome back']);

  assert.equal(scoreTight.shortLabel, 'Hook B');
  assert.equal(scoreTight.hasConcreteNumber, true);
  assert.equal(scoreTight.hasQuestion, true);
  assert.equal(scoreTight.bannedHits.length, 0);
  assert.equal(scoreTight.cueLabel, 'Specific figure + Open question');

  assert.ok(scoreBanned.bannedHits.length >= 2);
  assert.ok(scoreTight.score > scoreBanned.score);
});
