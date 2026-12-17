import assert from 'node:assert/strict';
import test from 'node:test';
import { StudioApiError } from './apiError';
import {
  PUBLISH_ATTEMPTS_STORAGE_KEY, isDefinitivePublishFailure, publishAttemptId, publishAttemptKey, publishPendingMessage,
  settlePublishAttempt, type AttemptStore,
} from './publishAttempts';

function store(): AttemptStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

const inProgress = new StudioApiError('Still running.', { status: 409, code: 'IDEMPOTENCY_IN_PROGRESS' });

test('WR-06: Stage 5 and the Catalogue publishing the same video share one key, whatever the platform order', () => {
  const tab = store();
  const fromStage5 = publishAttemptKey(publishAttemptId('all', 13, ['youtube', 'tiktok'], 'master.mp4'), tab);
  const fromCatalogue = publishAttemptKey(publishAttemptId('all', 13, ['tiktok', 'youtube'], 'master.mp4'), tab);
  assert.equal(fromStage5, fromCatalogue);
  assert.notEqual(publishAttemptKey(publishAttemptId('single', 13, ['youtube'], 'master.mp4'), tab), fromStage5);
});

test('WR-06: the key survives a remount (it lives in the tab store, not the component)', () => {
  const tab = store();
  const attempt = publishAttemptId('all', 13, ['youtube'], 'master.mp4');
  const first = publishAttemptKey(attempt, tab);
  assert.ok(tab.map.get(PUBLISH_ATTEMPTS_STORAGE_KEY)?.includes(first));
  settlePublishAttempt(attempt, new StudioApiError('Bad gateway', { status: 504 }), tab);
  assert.equal(publishAttemptKey(attempt, tab), first);
});

test('WR-06: 409 IDEMPOTENCY_IN_PROGRESS keeps the key so a retry waits for the original publish', () => {
  const tab = store();
  const attempt = publishAttemptId('all', 13, ['youtube', 'tiktok'], 'master.mp4');
  const key = publishAttemptKey(attempt, tab);
  settlePublishAttempt(attempt, inProgress, tab);
  assert.equal(publishAttemptKey(attempt, tab), key);
  assert.match(publishPendingMessage(inProgress) ?? '', /still running/);
});

test('WR-06: unknown outcomes keep the key; success and definitive refusals forget it', () => {
  const keep = [
    new TypeError('network'),
    new StudioApiError('x', { status: 502 }),
    new StudioApiError('x', { status: 408 }),
    new StudioApiError('x', { status: 429 }),
    inProgress,
    new StudioApiError('x', { status: 409, code: 'IDEMPOTENCY_RESULT_UNAVAILABLE' }),
    new StudioApiError('x', { status: 409, code: 'IDEMPOTENCY_KEY_REUSED' }),
  ];
  for (const err of keep) assert.equal(isDefinitivePublishFailure(err), false, String(err));
  for (const status of [400, 401, 403, 404, 422]) assert.equal(isDefinitivePublishFailure(new StudioApiError('x', { status })), true);

  const tab = store();
  const attempt = publishAttemptId('single', 7, ['tiktok'], 'a.mp4');
  const first = publishAttemptKey(attempt, tab);
  settlePublishAttempt(attempt, new StudioApiError('Bad request', { status: 400 }), tab);
  const second = publishAttemptKey(attempt, tab);
  assert.notEqual(second, first);
  settlePublishAttempt(attempt, undefined, tab);
  assert.notEqual(publishAttemptKey(attempt, tab), second);
});
