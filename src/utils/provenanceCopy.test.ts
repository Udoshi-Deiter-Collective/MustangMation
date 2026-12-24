import assert from 'node:assert/strict';
import test from 'node:test';
import { formatChangedScenes, narrationStaleMessage } from './provenanceCopy';

test('formatChangedScenes', () => {
  assert.equal(formatChangedScenes([2]), 'scene 2');
  assert.equal(formatChangedScenes([5, 2]), 'scenes 2 and 5');
  assert.equal(formatChangedScenes([2, 5, 7]), 'scenes 2, 5 and 7');
  assert.equal(formatChangedScenes([2, 5, 7, 9, 11, 12]), 'scenes 2, 5, 7 and 3 more');
  assert.equal(formatChangedScenes([]), 'the narration');
  assert.equal(formatChangedScenes([2, 2, 5]), 'scenes 2 and 5');
});

test('narrationStaleMessage', () => {
  assert.equal(narrationStaleMessage([2, 5]), 'Narration is out of date — scenes 2 and 5 changed.');
});

