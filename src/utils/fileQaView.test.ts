import test from 'node:test';
import assert from 'node:assert/strict';
import { groupChecks, needsRequalify, qaAnnouncement, qaSummary, resultLabel } from './fileQaView';
import type { QaCheck } from '../types/media';

const mk = (id: string, status: QaCheck['status'], group?: QaCheck['group'], passed = status === 'pass' || status === 'not_assessed'): QaCheck => ({
  id, label: id.toUpperCase(), passed, measured: 'x', requirement: 'y', status, group,
});

test('groupChecks puts ungrouped legacy checks in format', () => {
  const g = groupChecks({ qaChecks: [mk('a', 'pass', 'measured'), mk('b', 'pass', 'format'), { id: 'c', label: 'C', passed: true, measured: '', requirement: '' }] });
  assert.deepEqual(g.measured.map((c) => c.id), ['a']);
  assert.deepEqual(g.format.map((c) => c.id), ['b', 'c']);
});

test('qaSummary counts not_assessed as passed and not_measured as failed', () => {
  assert.deepEqual(qaSummary({ qaChecks: [mk('a', 'pass'), mk('b', 'not_assessed')] }), { passed: 2, total: 2, allPassed: true });
  assert.deepEqual(qaSummary({ qaChecks: [mk('a', 'pass'), mk('b', 'not_measured')] }), { passed: 1, total: 2, allPassed: false });
});

test('qaAnnouncement words success and failure', () => {
  const ok = qaAnnouncement({ qaChecks: Array.from({ length: 11 }, (_, i) => mk(`c${i}`, 'pass')) });
  assert.equal(ok.status, 'File QA finished: 11 of 11 checks passed.');
  const bad = qaAnnouncement({ qaChecks: [{ ...mk('loud', 'fail'), label: 'Loudness' }, { ...mk('sz', 'fail'), label: 'Safe zones' }, mk('ok', 'pass')] });
  assert.equal(bad.alert, 'File QA failed: Loudness, Safe zones.');
});

test('needsRequalify for legacy and not_measured, not for current reports', () => {
  assert.equal(needsRequalify({ qaChecks: [mk('a', 'pass')] }), true);
  assert.equal(needsRequalify({ qaSchema: 'measured-1', qaChecks: [mk('a', 'not_measured')] }), true);
  assert.equal(needsRequalify({ qaSchema: 'measured-1', qaChecks: [mk('a', 'pass'), mk('b', 'not_assessed')] }), false);
});

test('resultLabel', () => {
  assert.equal(resultLabel(mk('a', 'not_assessed')), 'Not assessed');
  assert.equal(resultLabel(mk('a', 'not_measured')), 'Not measured');
  assert.equal(resultLabel(mk('a', 'fail')), 'Failed');
  assert.equal(resultLabel({ id: 'z', label: 'Z', passed: true, measured: '', requirement: '' }), 'Passed');
});
