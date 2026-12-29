import test from 'node:test';
import assert from 'node:assert/strict';
import { editAdvice, groupChecks, needsRequalify, qaAnnouncement, qaEvidence, qaSummary, resultLabel } from './fileQaView';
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

test('upload counts never describe unassessed details as measured passes',()=>{
  const qaChecks=[mk('a','pass'),mk('opening','not_assessed'),mk('zones','not_assessed'),mk('audio','pass')];
  const evidence=qaEvidence(qaChecks);
  assert.equal(evidence.passed,2);
  assert.equal(evidence.total,2);
  assert.equal(evidence.percent,100);
  assert.equal(evidence.manual.length,2);
  assert.equal(evidence.label,'2 passed · 2 not assessed');
  assert.match(qaAnnouncement({qaChecks}).status,/Check OPENING, ZONES manually/);
  assert.equal(qaEvidence([...qaChecks,mk('rate','fail')]).percent,67);
  assert.equal(qaEvidence([mk('x','not_assessed')]).percent,0);
  assert.equal(qaEvidence([mk('x','not_measured')]).passed,0);
});


test('finishing advice is limited to measured failures and never promises to fix a missing or mistimed track', () => {
  const bitrate=mk('bin-bitrate','fail');
  assert.equal(qaEvidence([bitrate, mk('bin-proof','not_assessed')]).label, '0 passed · 1 needs attention · 1 not assessed');
  assert.deepEqual(editAdvice([mk('bin-bitrate','pass'),mk('bin-loudness','not_measured')]), []);
  assert.match(editAdvice([mk('bin-silence','fail')])[0],/pauses/);
  assert.match(editAdvice([mk('bin-resolution','fail')])[0],/crop/);
  const repairs=editAdvice([bitrate,mk('bin-silence','fail'),mk('bin-loudness','fail')]);
  assert.equal(repairs.length,2);
  assert.match(repairs[1],/Optimize volume and bitrate/);
});
