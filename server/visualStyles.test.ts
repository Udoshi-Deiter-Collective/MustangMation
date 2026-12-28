import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { VisualStyle } from '../src/types/visualStyle';
import { BUILTIN_STYLES, FALLBACK_STYLE_ID } from '../src/data/visualStyles';
import { createTestDatabase } from './db/testDb';
import { registerVisualStyleRoutes, resolveVisualStyle } from './visualStyles';
import { runWithContext } from './requestContext';

const ACCOUNTS = { ana: '11111111-1111-4111-8111-111111111111', ben: '22222222-2222-4222-8222-222222222222' };

test('styles: built-ins, own styles, one default, separate per account', async () => {
  const db = await createTestDatabase();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    void runWithContext({ correlationId: 'test-correlation', user: 'T', workspaceId: ACCOUNTS[req.get('x-account') as keyof typeof ACCOUNTS] }, async () => next());
  });
  registerVisualStyleRoutes(app, db.sql);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/styles`;
  const call = async (method: string, path = '', body?: unknown, account = 'ana') => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-account': account }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const json = await res.json() as { styles: VisualStyle[]; error?: string };
    return { status: res.status, styles: json.styles, error: json.error };
  };
  const names = (styles: VisualStyle[]) => styles.map((s) => s.name);
  const defaultId = (styles: VisualStyle[]) => styles.filter((s) => s.isDefault).map((s) => s.id);
  try {
    const first = await call('GET');
    assert.equal(first.styles.length, 11);
    assert.deepEqual(names(first.styles), BUILTIN_STYLES.map((s) => s.name));
    assert.equal(first.styles.some((s) => s.id === 'flat-2-5d'), false);
    assert.deepEqual(defaultId(first.styles), [FALLBACK_STYLE_ID]);

    assert.deepEqual(defaultId((await call('PUT', '/default', { styleId: 'anime-90s' })).styles), ['anime-90s']);
    const added = await call('POST', '', { name: ' Watercolour ', prompt: 'Soft watercolour' });
    const own = added.styles.find((s) => s.name === 'Watercolour')!;
    assert.equal(own.builtin, false);
    assert.equal((await call('POST', '', { name: 'watercolour', prompt: 'x' })).status, 409);
    assert.equal((await call('POST', '', { name: '1990s HAND-painted anime', prompt: 'x' })).status, 409);
    assert.equal((await call('POST', '', { name: '', prompt: 'x' })).status, 400);
    assert.equal((await call('PATCH', '/anime-90s', { name: 'Mine', prompt: 'x' })).status, 400);
    assert.equal((await call('DELETE', '/anime-90s')).status, 400);
    assert.equal((await call('PATCH', `/${own.id}`, { name: 'Ink wash', prompt: 'Ink' })).styles.find((s) => s.id === own.id)!.prompt, 'Ink');

    // Another account sees none of it and cannot touch it.
    const ben = await call('GET', '', undefined, 'ben');
    assert.equal(ben.styles.length, BUILTIN_STYLES.length);
    assert.deepEqual(defaultId(ben.styles), [FALLBACK_STYLE_ID]);
    assert.equal((await call('DELETE', `/${own.id}`, undefined, 'ben')).status, 404);
    assert.equal((await call('PUT', '/default', { styleId: own.id }, 'ben')).status, 404);

    // A legacy flat-2-5d default falls back to the new default automatically.
    await db.sql`insert into studio.visual_style_settings (workspace_id, default_style_id) values (${ACCOUNTS.ben}, 'flat-2-5d')
      on conflict (workspace_id) do update set default_style_id = excluded.default_style_id`;
    assert.deepEqual(defaultId((await call('GET', '', undefined, 'ben')).styles), [FALLBACK_STYLE_ID]);

    // Deleting the default falls back, and the name is free again.
    await call('PUT', '/default', { styleId: own.id });
    const removed = await call('DELETE', `/${own.id}`);
    assert.deepEqual(defaultId(removed.styles), [FALLBACK_STYLE_ID]);
    assert.equal((await call('POST', '', { name: 'Ink wash', prompt: 'again' })).status, 200);
    await runWithContext({ correlationId: 'c', user: 'T', workspaceId: ACCOUNTS.ana }, async () => {
      assert.equal((await resolveVisualStyle(db.sql, 'anime-90s')).id, 'anime-90s');
      await assert.rejects(resolveVisualStyle(db.sql, own.id), /no longer exists/);
    });
  } finally {
    await new Promise((r) => server.close(r));
    await db.drop();
  }
});
