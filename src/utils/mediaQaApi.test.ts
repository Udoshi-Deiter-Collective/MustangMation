import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchCaptionTimings, requalifyMaster, saveCaptionTimings } from './mediaQaApi';

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }

function fakeFetch(body: unknown, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({
      url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
}

const timings = {
  topicId: 7, basis: 'b'.repeat(64), available: true, unavailableReason: null, source: 'flite',
  baselineSource: 'flite', provider: null,
  words: [{ text: 'hi', start: 0, end: 0.4 }], baseline: [{ text: 'hi', start: 0, end: 0.4 }], durationSec: 30,
};

test('fetchCaptionTimings GETs the view', async () => {
  const calls: Call[] = [];
  const view = await fetchCaptionTimings(7, { fetchImpl: fakeFetch(timings, calls) });
  assert.equal(calls[0].url, '/api/topics/7/caption-timings');
  assert.equal(calls[0].method, 'GET');
  assert.equal(view.words.length, 1);
});

test('saveCaptionTimings PUTs words and reset requests with an idempotency key', async () => {
  const calls: Call[] = [];
  const basis = 'b'.repeat(64);
  await saveCaptionTimings(7, { basis, words: [{ start: 0, end: 0.5 }] }, 'k1', { fetchImpl: fakeFetch(timings, calls) });
  await saveCaptionTimings(7, { basis, reset: true }, 'k2', { fetchImpl: fakeFetch(timings, calls) });
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].url, '/api/topics/7/caption-timings');
  assert.deepEqual(calls[0].body, { basis, words: [{ start: 0, end: 0.5 }] });
  assert.deepEqual(calls[1].body, { basis, reset: true });
  assert.equal(calls[1].headers['Idempotency-Key'], 'k2');
});

test('requalifyMaster POSTs and parses a report with optional check fields', async () => {
  const calls: Call[] = [];
  const report = {
    filename: 'm.mp4', sizeBytes: 1, durationSec: 65, width: 1080, height: 1920, fps: 30, videoCodec: 'h264',
    audioCodec: 'aac', videoBitrateMbps: 6, maxSilenceSec: 0.2, qaSchema: 'measured-1', passedAllHardChecks: true,
    qaChecks: [
      { id: 'duration', label: 'Duration', passed: true, measured: '65 s', requirement: '62-68 s' },
      {
        id: 'captions', label: 'Captions', passed: false, measured: '3 lines', requirement: '<= 2', group: 'measured',
        status: 'not_measured', detail: 'Could not measure this check.', secondary: 'ref',
      },
    ],
  };
  const res = await requalifyMaster(7, 'k3', { fetchImpl: fakeFetch({ report, versionId: 12 }, calls) });
  assert.equal(calls[0].url, '/api/topics/7/master/requalify');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['Idempotency-Key'], 'k3');
  assert.equal(res.versionId, 12);
  assert.equal(res.report.qaSchema, 'measured-1');
  assert.equal(res.report.qaChecks[1].status, 'not_measured');
});

test('malformed responses are rejected', async () => {
  await assert.rejects(requalifyMaster(7, 'k', { fetchImpl: fakeFetch({ report: {}, versionId: null }, []) }), /unexpected media QA response/);
});
