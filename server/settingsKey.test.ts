import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import postgres from 'postgres';
import {
  assertSettingsKeyForStartup, decryptCredential, encryptCredential, parseSettingsKeyFile, settingsKeyFingerprint, updateCredential,
} from './adminSettings';
import { readAdminSnapshot } from './adminSettingsStore';
import { StartupRefusal } from './db/errors';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from './db/testDb';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';

const run = promisify(execFile);

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should be dropped`);
});

const ENV_KEYS = ['NODE_ENV', 'STUDIO_SETTINGS_KEY', 'DATA_DIR'] as const;

function isolateEnv(t: TestContext): string {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-key-'));
  process.env.DATA_DIR = dir;
  delete process.env.STUDIO_SETTINGS_KEY;
  t.after(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const HEX = 'ab'.repeat(32);

test('production startup refuses a missing, malformed, or file-shadowed key', (t) => {
  const dir = isolateEnv(t);
  process.env.NODE_ENV = 'production';
  assert.throws(() => assertSettingsKeyForStartup(), (e: Error) => e instanceof StartupRefusal && /STUDIO_SETTINGS_KEY/.test(e.message) && e.message.includes('/etc/mustangmation/'));
  process.env.STUDIO_SETTINGS_KEY = 'xyz';
  assert.throws(() => assertSettingsKeyForStartup(), StartupRefusal);
  process.env.STUDIO_SETTINGS_KEY = HEX;
  assert.doesNotThrow(() => assertSettingsKeyForStartup());
  fs.writeFileSync(path.join(dir, 'admin-settings.key'), randomBytes(32));
  assert.throws(() => assertSettingsKeyForStartup(), (e: Error) => /admin-settings\.key/.test(e.message) && /--current-key-file/.test(e.message));
  process.env.NODE_ENV = 'development';
  assert.doesNotThrow(() => assertSettingsKeyForStartup());
});

test('production never creates the key file; development still does', async (t) => {
  const dir = isolateEnv(t);
  await useAdminSettingsTestDatabase(t);
  process.env.NODE_ENV = 'production';
  await assert.rejects(updateCredential('gemini', 'x'));
  assert.equal(fs.existsSync(path.join(dir, 'admin-settings.key')), false);
  process.env.NODE_ENV = 'development';
  await updateCredential('gemini', 'x');
  const file = path.join(dir, 'admin-settings.key');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('explicit-key crypto is bound to id and key', () => {
  const key = randomBytes(32);
  const c = encryptCredential('gemini', 'secret', key);
  assert.equal(decryptCredential('gemini', c, key), 'secret');
  assert.throws(() => decryptCredential('elevenLabs', c, key));
  assert.throws(() => decryptCredential('gemini', c, randomBytes(32)));
});

test('fingerprint is stable, distinct and not derived by a plain prefix or hash', () => {
  const a = randomBytes(32);
  const b = randomBytes(32);
  const fp = settingsKeyFingerprint(a);
  assert.match(fp, /^[0-9a-f]{16}$/);
  assert.equal(fp, settingsKeyFingerprint(a));
  assert.notEqual(fp, settingsKeyFingerprint(b));
  assert.ok(!a.toString('hex').startsWith(fp));
  assert.ok(!createHash('sha256').update(a).digest('hex').startsWith(fp));
});

test('parseSettingsKeyFile accepts three formats and rejects the rest', () => {
  const raw = randomBytes(32);
  assert.deepEqual(parseSettingsKeyFile(Buffer.from(`STUDIO_SETTINGS_KEY=${HEX}\n`)), Buffer.from(HEX, 'hex'));
  assert.deepEqual(parseSettingsKeyFile(Buffer.from(`${HEX}\n`)), Buffer.from(HEX, 'hex'));
  assert.deepEqual(parseSettingsKeyFile(raw), raw);
  assert.throws(() => parseSettingsKeyFile(Buffer.from('nope')), /not in a recognised format/);
});

test('onCommit failure leaves the credential unchanged, for save and removal', async (t) => {
  const dir = isolateEnv(t);
  void dir;
  process.env.NODE_ENV = 'test';
  process.env.STUDIO_SETTINGS_KEY = HEX;
  await useAdminSettingsTestDatabase(t);
  await updateCredential('gemini', 'first');
  const before = readAdminSnapshot().credentials.gemini;
  const boom = async () => { throw new Error('audit failed'); };
  await assert.rejects(updateCredential('gemini', 'second', { onCommit: boom }));
  assert.equal(readAdminSnapshot().credentials.gemini, before);
  await assert.rejects(updateCredential('gemini', null, { onCommit: boom }));
  assert.equal(readAdminSnapshot().credentials.gemini, before);
  let audited = false;
  await updateCredential('gemini', null, { onCommit: async () => { audited = true; } });
  assert.ok(audited);
  assert.equal(readAdminSnapshot().credentials.gemini, undefined);
});

// ---- CLI ----
void run; void postgres; void createTestDatabase;
