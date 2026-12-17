import test from 'node:test';
import assert from 'node:assert/strict';
import { newIdempotencyKey, studioRequest } from './studioRequest';
import { StudioApiError } from './apiError';
import { generateStage2Script } from './apiClient';
import { loadViewState, saveViewState, VIEW_STORAGE_KEY } from './viewState';

type Call = { url: string; headers: Record<string, string>; method: string };

function scripted(steps: Array<'network' | { status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, method: String(init.method) });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(step.body ?? {}), { status: step.status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const sleep = async () => undefined;

test('sends Idempotency-Key only when given', async () => {
  const a = scripted([{ status: 200, body: { ok: true } }]);
  await studioRequest('/x', 'POST', {}, { idempotencyKey: 'k1', fetchImpl: a.fetchImpl, sleep });
  assert.equal(a.calls[0].headers['Idempotency-Key'], 'k1');
  const b = scripted([{ status: 200 }]);
  await studioRequest('/x', 'POST', {}, { fetchImpl: b.fetchImpl, sleep });
  assert.equal(b.calls[0].headers['Idempotency-Key'], undefined);
});

test('network failures retry with the same key then succeed', async () => {
  const s = scripted(['network', 'network', { status: 200, body: { v: 1 } }]);
  const out = await studioRequest<{ v: number }>('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: s.fetchImpl, sleep });
  assert.equal(out.v, 1);
  assert.equal(s.calls.length, 3);
  assert.ok(s.calls.every((c) => c.headers['Idempotency-Key'] === 'k'));
});

test('three network failures throw the unreachable message', async () => {
  const s = scripted(['network']);
  await assert.rejects(studioRequest('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: s.fetchImpl, sleep }), /could not be reached/);
  assert.equal(s.calls.length, 3);
});

test('keyless POST is never re-sent', async () => {
  const s = scripted(['network']);
  await assert.rejects(studioRequest('/x', 'POST', {}, { fetchImpl: s.fetchImpl, sleep }));
  assert.equal(s.calls.length, 1);
});

test('IDEMPOTENCY_IN_PROGRESS polls with the same key until success', async () => {
  const busy = { status: 409, body: { error: 'busy', code: 'IDEMPOTENCY_IN_PROGRESS' } };
  const s = scripted([busy, busy, { status: 200, body: { done: true } }]);
  const out = await studioRequest<{ done: boolean }>('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: s.fetchImpl, sleep });
  assert.equal(out.done, true);
  assert.equal(s.calls.length, 3);
});

test('IDEMPOTENCY_IN_PROGRESS gives up after pollTimeoutMs', async () => {
  const s = scripted([{ status: 409, body: { error: 'busy', code: 'IDEMPOTENCY_IN_PROGRESS' } }]);
  await assert.rejects(
    studioRequest('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: s.fetchImpl, sleep, pollIntervalMs: 1000, pollTimeoutMs: 3000 }),
    (err: unknown) => err instanceof StudioApiError && err.status === 409 && err.code === 'IDEMPOTENCY_IN_PROGRESS',
  );
  assert.equal(s.calls.length, 4);
});

test('EDIT_CONFLICT and 400 are not retried and carry code and details', async () => {
  const s = scripted([{ status: 409, body: { error: 'clash', code: 'EDIT_CONFLICT', details: { field: 'title' } } }]);
  await assert.rejects(
    studioRequest('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: s.fetchImpl, sleep }),
    (err: unknown) => err instanceof StudioApiError && err.code === 'EDIT_CONFLICT' && (err.details as { field: string }).field === 'title',
  );
  assert.equal(s.calls.length, 1);
  const bad = scripted([{ status: 400, body: { error: 'bad', code: 'INVALID_ITEM' } }]);
  await assert.rejects(studioRequest('/x', 'POST', {}, { idempotencyKey: 'k', fetchImpl: bad.fetchImpl, sleep }));
  assert.equal(bad.calls.length, 1);
});

test('pipeline helpers send a fresh key per call unless one is passed', async () => {
  const seen: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)['Idempotency-Key']);
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  try {
    const params = { topic: {}, pillarName: 'p', format: 'cross-post', learnedHooks: [], banList: [] } as unknown as Parameters<typeof generateStage2Script>[0];
    await generateStage2Script(params);
    await generateStage2Script(params);
    await generateStage2Script(params, { idempotencyKey: 'fixed' });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen.length, 3);
  assert.notEqual(seen[0], seen[1]);
  assert.ok(seen[0] && seen[1]);
  assert.equal(seen[2], 'fixed');
  assert.notEqual(newIdempotencyKey(), newIdempotencyKey());
});

test('view state round-trips and rejects invalid values', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.deepEqual(loadViewState(storage), { activeTopicId: null, activeStage: null });
  saveViewState({ activeTopicId: 13, activeStage: 'catalogue' }, storage);
  assert.deepEqual(loadViewState(storage), { activeTopicId: 13, activeStage: 'catalogue' });
  store.set(VIEW_STORAGE_KEY, 'not json');
  assert.deepEqual(loadViewState(storage), { activeTopicId: null, activeStage: null });
  store.set(VIEW_STORAGE_KEY, JSON.stringify({ activeTopicId: -2, activeStage: 9 }));
  assert.deepEqual(loadViewState(storage), { activeTopicId: null, activeStage: null });
});
