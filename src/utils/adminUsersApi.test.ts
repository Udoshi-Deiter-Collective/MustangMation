import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessStateLabel,
  auditQueryString,
  canDemote,
  canDisable,
  createInvite,
  createResetLink,
  formatAuditTime,
  listUsers,
  reissueInvite,
} from './adminUsersApi';

const now = new Date('2026-12-17T12:00:00Z');

test('accessStateLabel covers every state', () => {
  assert.equal(accessStateLabel({ accessState: 'active', inviteExpiresAt: null }, now), 'Active');
  assert.equal(accessStateLabel({ accessState: 'disabled', inviteExpiresAt: null }, now), 'Disabled');
  assert.equal(
    accessStateLabel({ accessState: 'invited', inviteExpiresAt: '2026-12-17T17:00:00Z' }, now),
    'Invited · expires in 5 hours',
  );
  assert.equal(
    accessStateLabel({ accessState: 'invite_expired', inviteExpiresAt: '2026-12-15T12:00:00Z' }, now),
    'Expired 2 days ago',
  );
});

test('auditQueryString omits empty fields', () => {
  assert.equal(auditQueryString({}), '');
  assert.equal(auditQueryString({ group: '', userId: '' }), '');
  assert.equal(
    auditQueryString({ group: 'sign_in_failed', userId: 'operator', from: '2026-12-01', to: '2026-12-17', outcome: 'failure', before: '120' }),
    '?group=sign_in_failed&userId=operator&from=2026-12-01&to=2026-12-17&outcome=failure&before=120',
  );
});

test('canDisable / canDemote guard self and last admin', () => {
  const admin = { id: 'a', role: 'admin' as const, status: 'active' as const };
  const editor = { id: 'e', role: 'editor' as const, status: 'active' as const };
  assert.equal(canDisable(admin, 'a', 2), false);
  assert.equal(canDisable(admin, 'x', 1), false);
  assert.equal(canDisable(admin, 'x', 2), true);
  assert.equal(canDisable(editor, 'a', 1), true);
  assert.equal(canDemote(admin, 1), false);
  assert.equal(canDemote(admin, 2), true);
  assert.equal(canDemote(editor, 1), true);
});

test('formatAuditTime renders local month, day and time', () => {
  const d = new Date(2026, 11, 17, 14, 32);
  assert.equal(formatAuditTime(d.toISOString()), 'Dec 17, 14:32');
});

test('link-issuing calls are sent once without an idempotency key; listUsers builds the query', async () => {
  const realFetch = globalThis.fetch;
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  let failNetwork = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string> });
    if (failNetwork) throw new TypeError('fetch failed');
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    // A lost response must never be re-sent: each call reaches the network exactly once.
    await assert.rejects(createInvite({ displayName: 'A', email: 'a@b.co', role: 'editor' }), /could not be reached/);
    await assert.rejects(reissueInvite('u1'), /could not be reached/);
    await assert.rejects(createResetLink('u1'), /could not be reached/);
    failNetwork = false;
    await listUsers({ query: ' ann ', filter: 'active' });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(seen.map((c) => c.url), [
    '/api/admin/invites', '/api/admin/users/u1/invite', '/api/admin/users/u1/reset', '/api/admin/users?query=ann&filter=active',
  ]);
  for (const call of seen.slice(0, 3)) assert.equal(call.headers['Idempotency-Key'], undefined, call.url);
});
