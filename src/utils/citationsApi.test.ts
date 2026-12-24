import assert from 'node:assert/strict';
import test from 'node:test';
import { findCitationsMessage } from './citationsApi';

test('findCitationsMessage says what was added, or that nothing was', () => {
  assert.equal(findCitationsMessage({ addedCount: 3, matchedStats: 2, totalTargetStats: 4 }), 'Added 3 sources to 2 of 4 stats.');
  assert.equal(findCitationsMessage({ addedCount: 1, matchedStats: 1, totalTargetStats: 1 }), 'Added 1 source to 1 of 1 stat.');
  assert.equal(findCitationsMessage({ addedCount: 0, matchedStats: 0, totalTargetStats: 2 }), 'No reliable sources were found. You can add one by hand.');
  assert.equal(findCitationsMessage({ addedCount: 0, matchedStats: 0, totalTargetStats: 0 }), 'Every stat already has a source.');
});
