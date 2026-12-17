/**
 * SEC-01 / AUTH-02 / AUTH-07 at the process level: production boot refusals name their fix, and the operator CLI
 * recovers a studio that has no usable admin.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { expectRefusal, startStudioProcess } from './testSupport/studioProcess';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX = path.join(ROOT, 'node_modules/.bin/tsx');

async function withScratch(fn: (ctx: { db: TestDatabase; dataDir: string }) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-boot-'));
  try {
    await fn({ db, dataDir });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
}

const key = (): string => randomBytes(32).toString('hex');

async function cli(db: TestDatabase, args: string[]): Promise<string> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-cli-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: db.url, DATABASE_MIGRATION_URL: '', STUDIO_ORIGIN: '', NODE_ENV: 'production' };
    const { stdout } = await run(TSX, [path.join(ROOT, 'scripts/user-admin.ts'), ...args], { cwd, env, timeout: 60_000 });
    return stdout;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function tokenFrom(output: string): string {
  const url = output.split('\n').find((line) => /^https?:\/\//.test(line.trim()));
  assert.ok(url, 'the CLI printed no link');
  return url.trim().split('/').pop() as string;
}

test('SEC-01: production refuses to start without STUDIO_SETTINGS_KEY', async () => {
  await withScratch(async ({ db, dataDir }) => {
    const { code, output } = await expectRefusal({ dbUrl: db.url, dataDir, env: { STUDIO_SETTINGS_KEY: '' } });
    assert.notEqual(code, 0);
    assert.match(output, /STUDIO_SETTINGS_KEY is required in production/);
  });
});

test('SEC-01: production refuses a key file on the data volume', async () => {
  await withScratch(async ({ db, dataDir }) => {
    fs.writeFileSync(path.join(dataDir, 'admin-settings.key'), randomBytes(32), { mode: 0o600 });
    const { code, output } = await expectRefusal({ dbUrl: db.url, dataDir, env: { STUDIO_SETTINGS_KEY: key() } });
    assert.notEqual(code, 0);
    assert.match(output, /admin-settings\.key exists on the data volume/);
  });
});

test('AUTH-02: production refuses the retired STUDIO_ADMIN_* variables', async () => {
  await withScratch(async ({ db, dataDir }) => {
    const { code, output } = await expectRefusal({ dbUrl: db.url, dataDir, env: { STUDIO_SETTINGS_KEY: key(), STUDIO_ADMIN_PASSWORD: 'x' } });
    assert.notEqual(code, 0);
    assert.match(output, /no longer grant access in production/);
  });
});

test('AUTH-02: the dev proxy gate is no substitute for an admin (there is no default password)', async () => {
  await withScratch(async ({ db, dataDir }) => {
    const { code, output } = await expectRefusal({
      dbUrl: db.url, dataDir,
      env: { STUDIO_SETTINGS_KEY: key(), STUDIO_DEV_PROXY_AUTH: 'true', STUDIO_SECURE_COOKIES: 'true', STUDIO_TRUST_PROXY: '1', STUDIO_ORIGIN: 'https://studio.example.net' },
    });
    assert.notEqual(code, 0);
    assert.match(output, /npm run user:create -- --admin/);
  });
});

test('AUTH-07: user:create makes production start; user:reset --promote-admin recovers a lock-out', async () => {
  await withScratch(async ({ db, dataDir }) => {
    const settingsKey = key();
    const env = { STUDIO_SETTINGS_KEY: settingsKey };
    const empty = await expectRefusal({ dbUrl: db.url, dataDir, env });
    assert.notEqual(empty.code, 0);
    assert.match(empty.output, /npm run user:create -- --admin/);

    const email = 'boot@example.test';
    const created = await cli(db, ['create', '--admin', email, '--name', 'Boot Admin', '--origin', 'http://localhost:1']);
    const token = tokenFrom(created);

    const proc = await startStudioProcess({ dbUrl: db.url, dataDir, env });
    try {
      const password = `Pw-${randomBytes(12).toString('base64url')}-x9`;
      const accept = await fetch(`${proc.base}/api/auth/links/accept`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ token, password }),
      });
      assert.equal(accept.status, 200, await accept.clone().text().then((t) => t.replace(password, '[redacted]')));
      assert.ok(accept.headers.getSetCookie().some((c) => c.startsWith('mm_session=')));
    } finally {
      await proc.stop();
    }

    // Simulate a lock-out: the only admin is disabled directly in the database.
    await db.sql`update studio.users set status = 'disabled', disabled_at = now() where email = ${email}`;
    const locked = await expectRefusal({ dbUrl: db.url, dataDir, env });
    assert.notEqual(locked.code, 0);

    await cli(db, ['reset', email, '--promote-admin', '--origin', 'http://localhost:1']);
    const recovered = await startStudioProcess({ dbUrl: db.url, dataDir, env });
    await recovered.stop();
  });
});
