import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateFaultCase, evaluateLiveRetry, expectedFor, FAULT_CASE_IDS, parseProviderCalls, renderDrillReport,
  type FaultObservation, type ProviderCallLine,
} from './drillReport';

const call = (operation: string, category: string): ProviderCallLine => ({ time: 1, provider: 'gemini', operation, model: 'm', category, attempt: 1 });

test('parseProviderCalls keeps only provider call lines', () => {
  const log = [
    'plain text',
    '{"msg":"listening","port":1}',
    '{not json',
    '{"time":"t","msg":"provider call","provider":"gemini","operation":"interactions.create:tts","model":"m","category":"ok","attempt":2}',
  ].join('\n');
  const calls = parseProviderCalls(log);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { time: 't', provider: 'gemini', operation: 'interactions.create:tts', model: 'm', category: 'ok', attempt: 2 });
});

function passing(id: (typeof FAULT_CASE_IDS)[number]): FaultObservation {
  const want = expectedFor(id);
  return {
    httpStatus: want.httpStatus, category: want.category, retryable: want.retryable, faultRequests: want.faultRequests,
    elapsedMs: want.minElapsedMs ?? 1000,
    providerCalls: Array.from({ length: want.callCount }, () => call(want.operation, want.callCategory)),
    jobState: want.jobState, jobErrorCode: want.jobErrorCode ?? null, attempts: want.attempts, spent: want.spent,
  };
}

test('all six fault cases pass with the expected observation and fail on any deviation', () => {
  assert.equal(FAULT_CASE_IDS.length, 6);
  for (const id of FAULT_CASE_IDS) assert.deepEqual(evaluateFaultCase(id, passing(id)), { pass: true, problems: [] }, id);
  const bad = evaluateFaultCase('tts-timeout', { ...passing('tts-timeout'), retryable: true, attempts: 3 });
  assert.equal(bad.pass, false);
  assert.equal(bad.problems.length, 2);
  assert.equal(evaluateFaultCase('text-timeout', { ...passing('text-timeout'), elapsedMs: 2000 }).pass, false);
  assert.equal(evaluateFaultCase('text-503', { ...passing('text-503'), faultRequests: 1 }).pass, false);
});

test('evaluateLiveRetry needs one ok call and, for TTS, one new voiceover version', () => {
  const ok = evaluateLiveRetry({ operation: 'interactions.create:tts', succeeded: true, callsSinceRestart: [call('interactions.create:tts', 'ok')], newVoiceoverVersions: 1 });
  assert.deepEqual([ok.pass, ok.paidCalls], [true, 1]);
  assert.equal(evaluateLiveRetry({ operation: 'interactions.create:tts', succeeded: true, callsSinceRestart: [call('interactions.create:tts', 'ok')], newVoiceoverVersions: 2 }).pass, false);
  assert.equal(evaluateLiveRetry({ operation: 'interactions.create:script', succeeded: true, callsSinceRestart: [call('interactions.create:script', 'ok'), call('interactions.create:script', 'ok')] }).pass, false);
  assert.equal(evaluateLiveRetry({ operation: 'interactions.create:script', succeeded: false, callsSinceRestart: [] }).pass, false);
});

test('renderDrillReport lists routing, the adapter table and what was not exercised', () => {
  const cases = FAULT_CASE_IDS.map((id) => ({ id, observed: passing(id), pass: true, problems: [] }));
  const md = renderDrillReport({ generatedAt: 'now', routingSnapshot: { script: 'gemini', sceneClips: 'one-pass' }, fault: { startedAt: 'a', finishedAt: 'b', cases }, live: null });
  assert.match(md, /## Routing snapshot/);
  assert.match(md, /\| Adapter \| Fault \| HTTP\/job outcome \| Category \| Retryable \| Requests reaching fault endpoint \| Attempts \| Spent \| Live retry \| Paid calls on success \|/);
  assert.match(md, /## Not exercised/);
  for (const name of ['OpenAI', 'ElevenLabs', 'Deepgram', 'Runway/Veo', 'captions=studio']) assert.ok(md.includes(name), name);
});
