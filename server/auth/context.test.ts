import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Response } from 'express';
import { getRequestContext, runWithContext } from '../requestContext';
import { AccountError } from './errors';
import { getPrincipal, requireUserPrincipal, roleAllows, SERVICE_PRINCIPAL, setPrincipal, type Principal } from './context';

function fakeRes(): Response {
  return { locals: {} } as unknown as Response;
}

test('roleAllows truth table', () => {
  assert.equal(roleAllows('admin', 'editor'), true);
  assert.equal(roleAllows('admin', 'admin'), true);
  assert.equal(roleAllows('editor', 'editor'), true);
  assert.equal(roleAllows('editor', 'admin'), false);
});

test('setPrincipal attributes the request context', () => {
  const res = fakeRes();
  const principal: Principal = {
    kind: 'user', userId: 'u1', email: 'a@b.co', displayName: 'Ada', role: 'admin', sessionId: 's1', method: 'password',
  };
  runWithContext({ correlationId: 'c', user: null }, () => {
    setPrincipal(res, principal);
    const ctx = getRequestContext();
    assert.equal(ctx?.user, 'Ada');
    assert.equal(ctx?.userId, 'u1');
    assert.equal(ctx?.role, 'admin');
    assert.equal(getPrincipal(res), principal);
    assert.equal(requireUserPrincipal(res), principal);
  });
});

test('SERVICE_PRINCIPAL is frozen editor', () => {
  assert.equal(Object.isFrozen(SERVICE_PRINCIPAL), true);
  assert.equal(SERVICE_PRINCIPAL.role, 'editor');
});

test('requireUserPrincipal throws 401 for none and for service', () => {
  for (const p of [null, SERVICE_PRINCIPAL]) {
    const res = fakeRes();
    setPrincipal(res, p);
    assert.throws(
      () => requireUserPrincipal(res),
      (e: unknown) => e instanceof AccountError && e.statusCode === 401 && e.code === 'SIGN_IN_REQUIRED',
    );
  }
});
