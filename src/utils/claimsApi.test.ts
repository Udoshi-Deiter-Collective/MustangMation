import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StudioApiError } from './apiError';
import { fetchClaimsReview, findCitations, runLinkCheck, saveClaimAcknowledgement, signOffClaims, skipClaims } from './claimsApi';

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }

function fakeFetch(body: unknown, calls: Call[], status = 200): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({
      url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
}

function citation(url: string) {
  return { url, title: 'Source', date: '2026-01-01', dateKind: 'published', origin: 'editor' };
}

function review(url = 'https://example.com/a') {
  return {
    topicId: 7, topicCode: '007', hasContent: true, revision: 'claims-1:abc',
    stats: [{ index: 0, value: '5%', label: 'rate', citations: [citation(url)], unsourced: false }],
    flags: [{
      key: 'a'.repeat(16), source: 'critic', location: { kind: 'scene', ref: 'scene:1:voiceover' },
      locationLabel: 'Scene 1 narration', quote: 'q', issue: 'i', suggestion: null, state: 'open', acknowledgement: null,
    }],
    openFlagCount: 1, unsourcedCount: 0, signedOff: null,
  };
}

test('fetchClaimsReview GETs and parses the review', async () => {
  const calls: Call[] = [];
  const result = await fetchClaimsReview(7, { fetchImpl: fakeFetch(review(), calls) });
  assert.equal(calls[0].url, '/api/topics/7/claims');
  assert.equal(calls[0].method, 'GET');
  assert.equal(result.stats[0].citations[0].url, 'https://example.com/a');
});

test('a javascript: citation url rejects the whole response', async () => {
  await assert.rejects(
    fetchClaimsReview(7, { fetchImpl: fakeFetch(review('javascript:alert(1)'), []) }),
    (err: unknown) => err instanceof StudioApiError && err.status === 502,
  );
});

test('runLinkCheck POSTs and surfaces the cooldown code', async () => {
  const calls: Call[] = [];
  const ok = { results: [], summary: { ok: 0, dead: 0, notChecked: 0 } };
  await runLinkCheck(7, 'k1', { fetchImpl: fakeFetch(ok, calls) });
  assert.equal(calls[0].url, '/api/topics/7/claims/link-check');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['Idempotency-Key'], 'k1');
  await assert.rejects(
    runLinkCheck(7, 'k2', { fetchImpl: fakeFetch({ error: 'Wait', code: 'LINK_CHECK_COOLDOWN' }, [], 429) }),
    (err: unknown) => err instanceof StudioApiError && err.status === 429 && err.code === 'LINK_CHECK_COOLDOWN',
  );
});

test('saveClaimAcknowledgement sends only key and reason with an idempotency key', async () => {
  const calls: Call[] = [];
  const input = { key: 'a'.repeat(16), reason: 'Reviewed with the source.', extra: 'x' };
  const res = await saveClaimAcknowledgement(7, input, 'k3', { fetchImpl: fakeFetch(review(), calls) });
  assert.equal(calls[0].url, '/api/topics/7/claims/acknowledgements');
  assert.deepEqual(calls[0].body, { key: 'a'.repeat(16), reason: 'Reviewed with the source.' });
  assert.equal(calls[0].headers['Idempotency-Key'], 'k3');
  assert.equal(res.topicId, 7);
});

test('signOffClaims sends exactly stage and revision and returns provenance', async () => {
  const calls: Call[] = [];
  const provenance = {
    topicId: 7, topicCode: '007', chain: [], versions: [], masterCurrent: null, revisions: null,
    narration: { activeVoiceoverVersionId: null, current: true, changedScenes: [], legacy: false },
  };
  const result = await signOffClaims(7, 'claims-1:abc', 'k4', { fetchImpl: fakeFetch({ provenance }, calls) });
  assert.equal(calls[0].url, '/api/topics/7/approvals');
  assert.deepEqual(calls[0].body, { stage: 'claims', revision: 'claims-1:abc' });
  assert.equal(calls[0].headers['Idempotency-Key'], 'k4');
  assert.equal(result.topicId, 7);
});

test('findCitations POSTs mode with an idempotency key and parses the response', async () => {
  const calls: Call[] = [];
  const payload = {
    review: review(),
    addedCount: 1,
    matchedStats: 1,
    totalTargetStats: 1,
    provider: 'gemini',
    groundingStatus: 'grounded',
    linkChecks: [{ url: 'https://example.com/a', verdict: 'ok', status: 200, checkedAt: '2026-12-22T00:00:00Z' }],
  };
  const result = await findCitations(7, { mode: 'unsourced' }, 'k5', { fetchImpl: fakeFetch(payload, calls) });
  assert.equal(calls[0].url, '/api/topics/7/claims/find-citations');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { mode: 'unsourced' });
  assert.equal(calls[0].headers['Idempotency-Key'], 'k5');
  assert.equal(result.addedCount, 1);
  assert.equal(result.provider, 'gemini');
});

test('skipClaims POSTs to /claims/skip with an idempotency key and returns provenance', async () => {
  const calls: Call[] = [];
  const provenance = {
    topicId: 7, topicCode: '007', chain: [], versions: [], masterCurrent: null, revisions: null,
    narration: { activeVoiceoverVersionId: null, current: true, changedScenes: [], legacy: false },
  };
  const result = await skipClaims(7, {}, 'k6', { fetchImpl: fakeFetch({ provenance }, calls) });
  assert.equal(calls[0].url, '/api/topics/7/claims/skip');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, {});
  assert.equal(calls[0].headers['Idempotency-Key'], 'k6');
  assert.equal(result.topicId, 7);
});

test('non-integer topic ids are refused before any request', async () => {
  await assert.rejects(fetchClaimsReview(1.5, { fetchImpl: fakeFetch({}, []) }), TypeError);
  await assert.rejects(findCitations(1.5, {}, 'k7', { fetchImpl: fakeFetch({}, []) }), TypeError);
  await assert.rejects(skipClaims(1.5, {}, 'k8', { fetchImpl: fakeFetch({}, []) }), TypeError);
});
