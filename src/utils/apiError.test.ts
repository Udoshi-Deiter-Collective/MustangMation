import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StudioApiError,
  apiErrorFromResponse,
  errorReference,
  isCorrelationId,
  shortReference,
  toErrorNotice,
} from './apiError';

const ID = '3f2b8c1e-9a4d-4e2b-8f1a-0c9d7e6b5a43';

test('parses body error and correlationId', () => {
  const err = apiErrorFromResponse(500, { error: 'X. Reference abc.', correlationId: ID }, null, 'Fallback');
  assert.ok(err instanceof StudioApiError);
  assert.ok(err instanceof Error);
  assert.equal(err.message, 'X. Reference abc.');
  assert.equal(err.status, 500);
  assert.equal(err.correlationId, ID);
});

test('falls back to header correlationId', () => {
  const err = apiErrorFromResponse(502, { error: 'Bad' }, ID, 'Fallback');
  assert.equal(err.correlationId, ID);
});

test('reads category and retryable', () => {
  const err = apiErrorFromResponse(503, { error: 'Busy', category: 'overloaded', retryable: true }, null, 'F');
  assert.equal(err.category, 'overloaded');
  assert.equal(err.retryable, true);
});

test('ignores unknown category', () => {
  const err = apiErrorFromResponse(503, { error: 'Busy', category: 'bogus' }, null, 'F');
  assert.equal(err.category, undefined);
});

test('non-object body uses fallback message', () => {
  assert.equal(apiErrorFromResponse(500, null, null, 'Fallback').message, 'Fallback');
  assert.equal(apiErrorFromResponse(404, 'text', null, 'Fallback').status, 404);
});

test('rejects malformed correlation IDs', () => {
  assert.equal(apiErrorFromResponse(500, { correlationId: '<script>' }, 'not-a-uuid', 'F').correlationId, undefined);
  assert.equal(isCorrelationId('not-a-uuid'), false);
  assert.equal(isCorrelationId(ID), true);
});

test('errorReference', () => {
  assert.equal(errorReference(new StudioApiError('m', { status: 400, correlationId: ID })), ID);
  assert.equal(errorReference(new Error('m')), undefined);
  assert.equal(errorReference('str'), undefined);
  assert.equal(errorReference(Object.assign(new Error('m'), { correlationId: ID })), ID);
});

test('toErrorNotice and shortReference', () => {
  const apiErr = new StudioApiError('boom', { status: 500, correlationId: ID });
  assert.deepEqual(toErrorNotice(apiErr, 'fb'), { message: 'boom', correlationId: ID });
  assert.deepEqual(toErrorNotice(42, 'fb'), { message: 'fb' });
  assert.equal(shortReference(ID), '3f2b8c1e');
});
