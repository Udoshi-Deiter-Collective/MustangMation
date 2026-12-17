import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateCredential } from '../adminSettings';
import { setSqlForTests } from '../db/pool';
import { useAdminSettingsTestDatabase } from '../testSupport/adminSettingsDb';
import { SERVICE_PRINCIPAL } from './context';
import { resolveMcpBearer, resolveStdioIdentity } from './mcpAuth';
import { createMcpToken, revokeMcpToken } from './mcpTokens';

const SHARED = 'legacy-shared-token-value';

async function setup(t: { after(fn: () => Promise<void> | void): void }) {
  const { db } = await useAdminSettingsTestDatabase(t);
  await updateCredential('mcp', SHARED);
  const [u] = await db.sql<{ id: string }[]>`
    insert into studio.users (email, display_name, role, status) values ('ed@ex.co', 'Ed', 'editor', 'active') returning id`;
  return { db, userId: u.id };
}

test('personal token resolves to its owner with the owner role', async (t) => {
  const { userId, db } = await setup(t);
  const { secret, token } = await createMcpToken(db.sql, userId, 'laptop');
  const r = await resolveMcpBearer(`Bearer ${secret}`);
  assert.ok(r.ok);
  assert.equal(r.legacy, false);
  assert.equal(r.principal.kind, 'user');
  assert.equal(r.principal.role, 'editor');
  assert.equal(r.principal.method, 'mcp_token');
  assert.equal(r.principal.sessionId, null);
  await db.sql`update studio.users set role = 'admin' where id = ${userId}`;
  const again = await resolveMcpBearer(`Bearer ${secret}`);
  assert.ok(again.ok && again.principal.role === 'admin');
  await revokeMcpToken(db.sql, userId, token.id, 'user');
  assert.deepEqual(await resolveMcpBearer(`Bearer ${secret}`), { ok: false, status: 401 });
});

test('disabled owner is refused on the next call', async (t) => {
  const { userId, db } = await setup(t);
  const { secret } = await createMcpToken(db.sql, userId, 'laptop');
  await db.sql`update studio.users set status = 'disabled' where id = ${userId}`;
  assert.deepEqual(await resolveMcpBearer(`Bearer ${secret}`), { ok: false, status: 401 });
});

test('shared token maps to the Service identity; bad headers are 401', async (t) => {
  await setup(t);
  const r = await resolveMcpBearer(`Bearer ${SHARED}`);
  assert.ok(r.ok);
  assert.equal(r.legacy, true);
  assert.equal(r.principal, SERVICE_PRINCIPAL);
  for (const h of [undefined, '', 'Bearer wrong', `Basic ${SHARED}`, 'Bearer ']) {
    assert.deepEqual(await resolveMcpBearer(h), { ok: false, status: 401 }, String(h));
  }
});

test('storage failure is 503', async (t) => {
  await setup(t);
  setSqlForTests({ } as never);
  const personal = `Bearer mm_${'A'.repeat(43)}`;
  assert.deepEqual(await resolveMcpBearer(personal), { ok: false, status: 503 });
});

test('stdio identity: unset is Service, active token is the user, revoked/unknown throws', async (t) => {
  const { userId, db } = await setup(t);
  const saved = process.env.STUDIO_MCP_TOKEN;
  try {
    delete process.env.STUDIO_MCP_TOKEN;
    assert.equal(await resolveStdioIdentity(), SERVICE_PRINCIPAL);
    const { secret, token } = await createMcpToken(db.sql, userId, 'stdio');
    process.env.STUDIO_MCP_TOKEN = secret;
    const p = await resolveStdioIdentity();
    assert.equal(p.kind, 'user');
    await revokeMcpToken(db.sql, userId, token.id, 'user');
    await assert.rejects(() => resolveStdioIdentity(), /STUDIO_MCP_TOKEN is not an active personal MCP token\./);
    process.env.STUDIO_MCP_TOKEN = 'nonsense';
    await assert.rejects(() => resolveStdioIdentity(), /not an active personal MCP token/);
  } finally {
    if (saved === undefined) delete process.env.STUDIO_MCP_TOKEN;
    else process.env.STUDIO_MCP_TOKEN = saved;
  }
});
