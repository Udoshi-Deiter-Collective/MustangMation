import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import type { RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import { canonicalApiPath, enforceRoutePolicy, policyFor, ROUTE_POLICY } from './routePolicy';

let current: 'editor' | 'admin' | null = null;
const requireRole = (required: 'editor' | 'admin'): RequestHandler => (_req, res, next) => {
  if (!current) {
    res.status(401).json({ error: 'sign in' });
    return;
  }
  if (required === 'admin' && current !== 'admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  next();
};

test('policyFor maps the key routes', () => {
  assert.equal(policyFor('GET', '/api/workspace/export'), 'admin');
  assert.equal(policyFor('POST', '/api/workspace/import'), 'admin');
  assert.equal(policyFor('DELETE', '/api/media/artifacts/:topicCode'), 'admin');
  assert.equal(policyFor('GET', '/api/media/artifacts/:topicCode'), 'editor');
  assert.equal(policyFor('POST', '/api/publish/:platform'), 'editor');
  assert.equal(policyFor('POST', '/api/mcp'), 'public');
  assert.equal(policyFor('GET', '/api/settings/summary'), 'editor');
  assert.equal(policyFor('PUT', '/api/admin/keys/:credential'), 'admin');
  assert.equal(policyFor('DELETE', '/api/media/artifacts/101'), 'admin');
  assert.equal(policyFor('GET', '/api/media/download/101/master.mp4'), 'editor');
  assert.equal(policyFor('PATCH', '/api/workspace/items/topic/3'), 'editor');
  assert.equal(policyFor('POST', '/api/publish/all'), 'editor');
  assert.equal(policyFor('HEAD', '/api/health'), 'public');
  assert.equal(policyFor('GET', '/api/unlisted'), undefined);
});

test('policyFor classifies any spelling of a path like its canonical form (CR-A01/CR-B01)', () => {
  assert.equal(policyFor('GET', '/API/workspace/export'), 'admin');
  assert.equal(policyFor('GET', '/Api/Workspace/Export'), 'admin');
  assert.equal(policyFor('POST', '/api/ADMIN/keys/gemini/reveal'), 'admin');
  assert.equal(policyFor('GET', '/api//admin/settings'), 'admin');
  assert.equal(policyFor('GET', '/api/workspace/export/'), 'admin');
  assert.equal(policyFor('POST', '/API/publish/ALL'), 'editor');
  assert.equal(canonicalApiPath('/API//Admin///Settings/'), '/api/admin/settings');
});

test('ROUTE_POLICY has no duplicate method+path pair', () => {
  const keys = ROUTE_POLICY.map((r) => `${r.method} ${r.path}`);
  assert.equal(new Set(keys).size, keys.length);
});

async function withApp(fn: (url: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(enforceRoutePolicy({ requireRole }));
  app.use((_req, res) => res.status(404).json({ error: 'nf' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('enforceRoutePolicy applies role requirements', async () => {
  await withApp(async (url) => {
    const status = async (method: string, path: string) => (await fetch(url + path, { method })).status;
    current = null;
    assert.equal(await status('GET', '/api/workspace'), 401);
    assert.equal(await status('POST', '/api/auth/login'), 404); // public: falls through
    assert.equal(await status('GET', '/api/unlisted'), 401);
    assert.equal(await status('GET', '/'), 404);
    assert.equal(await status('GET', '/assets/x.js'), 404);
    assert.equal(await status('GET', '/invite/abc'), 404);
    current = 'editor';
    assert.equal(await status('GET', '/api/workspace'), 404);
    assert.equal(await status('GET', '/api/workspace/export'), 403);
    assert.equal(await status('PUT', '/api/admin/settings'), 403);
    assert.equal(await status('GET', '/api/admin/unlisted'), 403);
    assert.equal(await status('GET', '/api/unlisted'), 404);
    assert.equal(await status('HEAD', '/api/workspace/export'), 403);
    // Case, doubled-slash and trailing-slash variants get the canonical verdict (never weaker).
    assert.equal(await status('GET', '/API/workspace/export'), 403);
    assert.equal(await status('GET', '/api/Workspace/export'), 403);
    assert.equal(await status('PUT', '/api/Admin/settings'), 403);
    assert.equal(await status('POST', '/api/ADMIN/keys/gemini/reveal'), 403);
    assert.equal(await status('GET', '/api//admin/settings'), 403);
    assert.equal(await status('GET', '/api/admin/settings/'), 403);
    assert.equal(await status('GET', '/API/admin/unlisted'), 403);
    current = null;
    assert.equal(await status('GET', '/API/workspace'), 401);
    assert.equal(await status('GET', '/API/workspace/export'), 401);
    current = 'admin';
    assert.equal(await status('GET', '/api/workspace/export'), 404);
    assert.equal(await status('GET', '/api/admin/unlisted'), 404);
    current = null;
  });
});
