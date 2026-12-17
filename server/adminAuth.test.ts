import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { limiterClientKey, registerAdminRoutes, resetLoginLimits } from './adminAuth';
import { setLogDestination } from './logger';
import { correlationMiddleware } from './requestContext';
import { resolveTrustProxy } from './trustProxy';

async function withStudio(trustProxy: string | undefined, run: (login: (body: object, forwardedFor?: string) => Promise<number>) => Promise<void>) {
  const app = express();
  app.set('trust proxy', resolveTrustProxy(trustProxy));
  app.use(express.json());
  registerAdminRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  resetLoginLimits();
  try {
    await run(async (body, forwardedFor) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Studio-Request': '1',
          ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
        },
        body: JSON.stringify(body),
      });
      return response.status;
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const wrong = { username: 'admin', password: 'wrong-password' };
const right = { username: 'admin', password: 'admin' };

test('trust proxy accepts hop counts, loopback and addresses, and refuses blanket trust', () => {
  assert.equal(resolveTrustProxy(undefined), false);
  assert.equal(resolveTrustProxy(''), false);
  assert.equal(resolveTrustProxy('1'), 1);
  assert.equal(resolveTrustProxy('loopback'), 'loopback');
  assert.equal(resolveTrustProxy('10.0.0.5, 10.0.1.0/24'), '10.0.0.5,10.0.1.0/24');
  for (const unsafe of ['true', '*', '0.0.0.0/0', '::/0', '-1', '99', 'proxy.example.net']) {
    assert.throws(() => resolveTrustProxy(unsafe), /STUDIO_TRUST_PROXY/, unsafe);
  }
});

test('behind one trusted proxy, one client\'s failures do not lock out another client', async () => {
  await withStudio('1', async (login) => {
    for (let i = 0; i < 8; i += 1) assert.equal(await login(wrong, '203.0.113.10'), 401);
    assert.equal(await login(right, '203.0.113.10'), 429, 'the failing client is limited');
    assert.equal(await login(right, '198.51.100.7'), 200, 'a different client is not');
  });
});

test('without trust proxy, a spoofed X-Forwarded-For does not reset the limit', async () => {
  await withStudio(undefined, async (login) => {
    for (let i = 0; i < 8; i += 1) assert.equal(await login(wrong, `203.0.113.${i}`), 401);
    assert.equal(await login(right, '203.0.113.200'), 429);
  });
});

test('failures against the account are limited across addresses', async () => {
  await withStudio('1', async (login) => {
    for (let i = 0; i < 20; i += 1) assert.equal(await login(wrong, `203.0.113.${i % 4 === 0 ? 50 + i : i}`), 401);
    assert.equal(await login(right, '198.51.100.99'), 429, 'a distributed guess at the admin password is limited');
  });
});

test('made-up usernames are limited per address but do not consume the account limit', async () => {
  await withStudio('1', async (login) => {
    for (let i = 0; i < 40; i += 1) assert.equal(await login({ username: `guess-${i}`, password: 'x' }, `203.0.113.${i}`), 401);
    assert.equal(await login(right, '198.51.100.1'), 200);
  });
});

test('IPv6 clients are limited per /64, so rotating addresses in one network does not reset the limit', async () => {
  await withStudio('1', async (login) => {
    for (let i = 0; i < 8; i += 1) assert.equal(await login({ username: 'guess', password: 'x' }, `2001:db8:1:2::${(i + 1).toString(16)}`), 401);
    assert.equal(await login(right, '2001:db8:1:2:ffff::9'), 429, 'same /64');
    assert.equal(await login(right, '2001:db8:1:3::1'), 200, 'different /64');
  });
});

test('client keys normalize IPv4, IPv4-mapped IPv6 and IPv6 networks', () => {
  assert.equal(limiterClientKey('203.0.113.9'), '203.0.113.9');
  assert.equal(limiterClientKey('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(limiterClientKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey('2001:0db8:0001:0002::1'), '2001:db8:1:2::/64');
  assert.equal(limiterClientKey('::1'), '0:0:0:0::/64');
  assert.equal(limiterClientKey(undefined), 'unknown');
});

test('a failed admin settings action logs the error at error level under the response correlationId', async (context) => {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-admin-log-'));
  const saved = { DATA_DIR: process.env.DATA_DIR, STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY };
  process.env.DATA_DIR = dataDir;
  // A malformed settings key makes credential encryption throw inside settingsAction.
  process.env.STUDIO_SETTINGS_KEY = 'not-a-hex-key';
  context.after(() => {
    setLogDestination('stdout');
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  registerAdminRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  resetLoginLimits();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Studio-Request': '1' };
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers, body: JSON.stringify(right) });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const secretValue = 'SECRET-KEY-VALUE-123456';
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/keys/gemini`, {
      method: 'PUT',
      headers: { ...headers, Cookie: cookie },
      body: JSON.stringify({ value: secretValue }),
    });
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: string; correlationId: string };
    assert.match(body.error, /Could not access admin settings/);
    assert.equal(body.correlationId, res.headers.get('x-correlation-id'));

    const errorLines = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.level === 'error' && l.correlationId === body.correlationId && l.msg === 'admin settings action failed');
    assert.equal(errorLines.length, 1, lines.join(''));
    assert.match(String((errorLines[0].err as { message?: string }).message), /STUDIO_SETTINGS_KEY/);
    const all = lines.join('');
    assert.ok(!all.includes(secretValue), 'the submitted credential must never be logged');
    assert.ok(!all.includes(cookie.split('=')[1]), 'the session cookie must never be logged');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a credential save while storage is unavailable returns 503 with a correlationId and no secret', async (context) => {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-admin-503-'));
  const saved = { DATA_DIR: process.env.DATA_DIR, STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY };
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'a'.repeat(64);
  context.after(() => {
    setLogDestination('stdout');
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  registerAdminRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  resetLoginLimits();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Studio-Request': '1' };
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers, body: JSON.stringify(right) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const secretValue = 'SECRET-KEY-VALUE-123456';
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/keys/gemini`, {
      method: 'PUT', headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ value: secretValue }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string; correlationId: string };
    assert.equal(body.correlationId, res.headers.get('x-correlation-id'));
    assert.ok(!JSON.stringify(body).includes(secretValue));
    assert.ok(!lines.join('').includes(secretValue));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
