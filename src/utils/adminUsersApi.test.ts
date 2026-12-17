import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessStateLabel,
  auditQueryString,
  canDemote,
  canDisable,
  createInvite,
  formatAuditTime,
  listUsers,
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

test('link-issuing calls send an idempotency key; listUsers builds the query', async () => {
  const realFetch = globalThis.fetch;
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string> });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    await createInvite({ displayName: 'A', email: 'a@b.co', role: 'editor' });
    await listUsers({ query: ' ann ', filter: 'active' });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(seen[0].headers['Idempotency-Key']);
  assert.equal(seen[1].url, '/api/admin/users?query=ann&filter=active');
});
