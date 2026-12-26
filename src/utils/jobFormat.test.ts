import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  announcementPoliteness,
  announcementText,
  jobStartedText,
  failureText,
  formatElapsed,
  jobBadge,
  kindLabel,
  ordinal,
  providerLabel,
  queueLabel,
  stepLabel,
  stepList,
} from './jobFormat';
import { makeJob } from './jobFixture';

test('ordinal handles teens and suffixes', () => {
  const cases: Array<[number, string]> = [[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'], [21, '21st'], [102, '102nd']];
  for (const [n, want] of cases) assert.equal(ordinal(n), want);
});

test('queueLabel, formatElapsed, kindLabel, providerLabel', () => {
  assert.equal(queueLabel(1), 'Queued (next up)');
  assert.equal(queueLabel(2), 'Queued (2nd)');
  assert.equal(queueLabel(null), 'Queued');
  assert.equal(formatElapsed(0), '0:00');
  assert.equal(formatElapsed(62000), '1:02');
  assert.equal(formatElapsed(3723000), '1:02:03');
  assert.equal(kindLabel('render'), 'Master render');
  assert.equal(kindLabel('tts'), 'Voiceover');
  assert.equal(kindLabel('scene_clip', 3), 'Video clip 3');
  assert.equal(providerLabel('runway'), 'Runway');
  assert.equal(providerLabel('elevenlabs'), 'ElevenLabs');
  assert.equal(providerLabel('studio'), 'Studio');
  assert.equal(providerLabel(null), 'Studio');
});

test('stepLabel covers every step', () => {
  const base = makeJob();
  assert.equal(stepLabel('encoding', { ...base, progressPct: 64 }), 'Encoding 64%');
  assert.equal(stepLabel('encoding', base), 'Encoding');
  assert.equal(stepLabel('narration', base), 'Narration');
  assert.equal(stepLabel('qa_checks', base), 'QA checks');
  assert.equal(stepLabel('synthesizing', base), 'Synthesizing narration');
  assert.equal(stepLabel('fitting', { ...base, params: { durationSec: 65 } }), 'Fitting to 65s');
  assert.equal(stepLabel('saving', base), 'Saving voiceover');
  assert.equal(stepLabel('submitted', { ...base, provider: 'runway' }), 'Submitted to Runway');
  assert.equal(stepLabel('processing', { ...base, provider: 'runway' }), 'Processing at Runway');
  assert.equal(stepLabel('downloading', base), 'Downloading video');
  assert.equal(stepLabel('waiting_dependency', base), 'Waiting for the step before');
  assert.equal(stepLabel('queued', { ...base, queuePosition: 2 }), 'Queued (2nd)');
});

test('stepList marks done/current/upcoming and percent only on encoding', () => {
  const job = makeJob({ state: 'running', step: 'encoding', progressPct: 64 });
  const items = stepList(job);
  assert.deepEqual(items.map((i) => i.status), ['done', 'done', 'done', 'current', 'upcoming']);
  assert.equal(items[3].label, 'Encoding 64%');
  assert.ok(items.filter((i) => /%/.test(i.label)).length === 1);
  assert.ok(stepList(makeJob({ state: 'succeeded', step: 'qa_checks' })).every((i) => i.status === 'done'));
  const resumed = stepList(makeJob({ state: 'running', step: 'narration', resumedAfterRestart: true }));
  assert.deepEqual(resumed[1], { id: 'resumed', label: 'Resumed after restart', status: 'done' });
});

test('jobBadge', () => {
  assert.deepEqual(jobBadge(makeJob({ state: 'queued' })), { label: 'Queued', tone: 'neutral' });
  assert.deepEqual(jobBadge(makeJob({ state: 'running' })), { label: 'Running', tone: 'info' });
  assert.deepEqual(jobBadge(makeJob({ state: 'running', cancelRequested: true })), { label: 'Cancelling', tone: 'warning' });
  assert.deepEqual(jobBadge(makeJob({ state: 'succeeded' })), { label: 'Done', tone: 'success' });
  assert.deepEqual(jobBadge(makeJob({ state: 'failed' })), { label: 'Failed', tone: 'error' });
  assert.deepEqual(jobBadge(makeJob({ state: 'interrupted' })), { label: 'Interrupted', tone: 'warning' });
  assert.deepEqual(jobBadge(makeJob({ state: 'cancelled' })), { label: 'Cancelled', tone: 'neutral' });
  const dep = makeJob({ state: 'cancelled', error: { code: 'DEPENDENCY_FAILED', message: 'Not started: the picture did not finish.', status: null, retryable: false, correlationId: null, attempts: 0 } });
  assert.deepEqual(jobBadge(dep), { label: 'Not started', tone: 'neutral' });
});

test('failureText', () => {
  const err = (retryable: boolean) => ({ code: 'PROVIDER_FAILED', message: 'Gemini is busy.', status: 503, retryable, correlationId: null, attempts: 3 });
  assert.equal(failureText(makeJob({ state: 'failed', attempt: 3, error: err(true) })), 'Gemini is busy. We tried 3 times.');
  assert.equal(failureText(makeJob({ state: 'failed', attempt: 3, error: err(false) })), 'Gemini is busy.');
  assert.equal(
    failureText(makeJob({ state: 'interrupted', paid: true, provider: 'runway' })),
    "Interrupted when the studio restarted. Runway may or may not have started this work, so we didn't resubmit it. Retry?",
  );
  assert.equal(failureText(makeJob({ state: 'cancelled' })), 'Cancelled by Sam. The partial result was discarded.');
  assert.equal(
    failureText(makeJob({ state: 'cancelled', cancelledBy: { userId: 'u2', label: 'Ana' } })),
    'Cancelled by Ana. The partial result was discarded.',
  );
  assert.equal(
    failureText(makeJob({ state: 'cancelled', paid: true, providerAccepted: true })),
    'Cancelled by Sam. The partial result was discarded. If the provider had accepted the work, it may still bill for it.',
  );
  const dep = makeJob({ state: 'cancelled', error: { code: 'DEPENDENCY_FAILED', message: 'Not started: the picture did not finish.', status: null, retryable: false, correlationId: null, attempts: 0 } });
  assert.equal(failureText(dep), 'Not started: the picture did not finish.');
});

test('announcementText', () => {
  assert.equal(announcementText(makeJob({ state: 'succeeded' })), 'Master render finished for topic 013.');
  const failed = makeJob({ kind: 'tts', state: 'failed', error: { code: 'X', message: 'Out of quota.', status: null, retryable: false, correlationId: null, attempts: 1 } });
  assert.equal(announcementText(failed), 'Voiceover failed for topic 013. Out of quota.');
  assert.equal(announcementText(makeJob({ kind: 'scene_clip', sceneNumber: 2, state: 'cancelled' })), 'Video clip 2 cancelled.');
  assert.equal(announcementText(makeJob({ kind: 'tts', state: 'interrupted' })), 'Voiceover was interrupted. You can retry it.');
});

test('announcementText failed edge cases', () => {
  const err = (message: string, correlationId: string | null) => ({ code: 'X', message, status: null, retryable: false, correlationId, attempts: 1 });
  assert.equal(announcementText(makeJob({ state: 'failed', error: err('Google Gemini timed out', null) })), 'Master render failed for topic 013. Google Gemini timed out.');
  assert.equal(announcementText(makeJob({ state: 'failed', error: null })), 'Master render failed for topic 013.');
  assert.equal(announcementText(makeJob({ state: 'failed', error: err('Boom.', 'abc123') })), 'Master render failed for topic 013. Boom. Reference abc123.');
});

test('jobStartedText and announcementPoliteness', () => {
  assert.equal(jobStartedText(makeJob({ state: 'running' })), 'Master render started for topic 013.');
  assert.equal(announcementPoliteness(makeJob({ state: 'failed' })), 'assertive');
  for (const state of ['succeeded', 'cancelled', 'interrupted', 'running', 'queued'] as const) {
    assert.equal(announcementPoliteness(makeJob({ state })), 'polite');
  }
});
