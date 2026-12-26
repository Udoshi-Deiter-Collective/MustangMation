import assert from 'node:assert/strict';
import test from 'node:test';
import type { Principal } from '../auth/context';
import type { JobRecord } from './repository';
import type { JobPrincipal } from './types';
import { principalToJobPrincipal, toJobView } from './views';

function record(over: Partial<JobRecord> = {}): JobRecord {
  const now = new Date('2026-12-18T10:00:00.000Z');
  return {
    id: '11111111-1111-1111-1111-111111111111', workspaceId: '00000000-0000-0000-0000-000000000000', kind: 'render', topicId: 1, topicCode: '013', sceneNumber: null, state: 'running',
    fingerprint: 'f', serialKey: 'k', forced: false, paid: false, provider: null, params: {}, dependsOn: null, step: 'encoding',
    steps: ['queued', 'encoding'], progressPct: 10, attempt: 1, maxAttempts: 3, nextAttemptAt: now, firstAttemptAt: now,
    providerTaskId: null, providerUploads: [], spentAt: null, resumedAfterRestart: false, cancelRequestedAt: null, cancelRequestedBy: null, lockedBy: null,
    lockedUntil: null, heartbeatAt: null, recoveryCount: 0, result: null, artifactVersionId: null, errorCode: null, errorMessage: null, errorStatus: null,
    errorRetryable: null, correlationId: null, createdBy: 'user-a', createdByLabel: 'Ana', createdVia: 'ui', createdAt: now,
    startedAt: now, finishedAt: null, updatedAt: now, ...over,
  };
}

const viewer = (userId: string | null, role: JobPrincipal['role']): JobPrincipal => ({ userId, label: 'V', role, via: 'ui' });

test('canCancel: starter and admin only, never for terminal jobs', () => {
  const r = record();
  assert.equal(toJobView(r, { viewer: viewer('user-a', 'editor'), queuePosition: null }).canCancel, true);
  assert.equal(toJobView(r, { viewer: viewer('user-b', 'editor'), queuePosition: null }).canCancel, false);
  assert.equal(toJobView(r, { viewer: viewer('user-b', 'admin'), queuePosition: null }).canCancel, true);
  const done = record({ state: 'succeeded' });
  assert.equal(toJobView(done, { viewer: viewer('user-a', 'admin'), queuePosition: null }).canCancel, false);
});

test('view fields: providerAccepted, cancelRequested, params whitelist, ISO dates, error mapping', () => {
  const v = toJobView(
    record({
      state: 'queued', providerTaskId: 't', cancelRequestedAt: new Date(), params: { durationSec: 5, voice: 'Kore', prompt: 'x'.repeat(300), secret: 'no' },
      errorCode: 'PROVIDER_FAILED', errorMessage: 'm', errorStatus: 503, errorRetryable: true, attempt: 2,
    }),
    { viewer: null, queuePosition: 2 },
  );
  assert.equal(v.providerAccepted, true);
  assert.equal(v.cancelRequested, true);
  assert.equal(v.queuePosition, 2);
  assert.deepEqual(Object.keys(v.params).sort(), ['durationSec', 'prompt', 'voice']);
  assert.equal(v.params.prompt?.length, 200);
  assert.equal(v.createdAt, '2026-12-18T10:00:00.000Z');
  assert.deepEqual(v.error, { code: 'PROVIDER_FAILED', message: 'm', status: 503, retryable: true, correlationId: null, attempts: 2 });
  assert.equal(toJobView(record({ spentAt: new Date() }), { viewer: null, queuePosition: null }).providerAccepted, true);
  assert.equal(toJobView(record(), { viewer: null, queuePosition: null }).error, null);
});

test('cancelledBy comes from cancel_requested_by and is null otherwise', () => {
  assert.equal(toJobView(record(), { viewer: null, queuePosition: null }).cancelledBy, null);
  const other = toJobView(record({ cancelRequestedBy: 'Bea' }), { viewer: null, queuePosition: null });
  assert.deepEqual(other.cancelledBy, { userId: null, label: 'Bea' });
  const own = toJobView(record({ cancelRequestedBy: 'Ana' }), { viewer: null, queuePosition: null });
  assert.deepEqual(own.cancelledBy, { userId: 'user-a', label: 'Ana' });
});

test('results that do not match the kind shape are dropped', () => {
  const bad = toJobView(record({ state: 'succeeded', result: { kind: 'render', evil: true } }), { viewer: null, queuePosition: null });
  assert.equal(bad.result, null);
  const good = toJobView(
    record({ kind: 'tts', state: 'succeeded', result: { kind: 'tts', filename: 'a.wav', downloadUrl: '/d', artifactVersionId: 3 } }),
    { viewer: null, queuePosition: null },
  );
  assert.equal(good.result?.kind, 'tts');
  const clip = toJobView(
    record({ kind: 'scene_clip', state: 'succeeded', result: { kind: 'scene_clip', clip: { sceneNumber: 2 }, artifactVersionId: 4 } }),
    { viewer: null, queuePosition: null },
  );
  assert.equal(clip.result?.kind, 'scene_clip');
});

test('principalToJobPrincipal maps users and the service', () => {
  const user = { kind: 'user', userId: 'u', email: 'e', displayName: 'Ana', role: 'editor', sessionId: null, method: 'session' } as unknown as Principal;
  assert.deepEqual(principalToJobPrincipal(user, 'ui'), { userId: 'u', label: 'Ana', role: 'editor', via: 'ui' });
  const svc = { kind: 'service', userId: null, email: null, displayName: 'Service', role: 'editor', sessionId: null, method: 'service' } as Principal;
  assert.deepEqual(principalToJobPrincipal(svc, 'mcp'), { userId: null, label: 'Service', role: 'service', via: 'mcp' });
  assert.equal(principalToJobPrincipal(null, 'api').label, 'Unknown');
});
