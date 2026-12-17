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
import { readAdminSnapshot, rotateStoredCredentials, rotationCommitted } from './adminSettingsStore';
import { StartupRefusal } from './db/errors';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, databaseUrlFor } from './db/testDb';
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

test('production startup refuses a key that cannot decrypt a stored credential (WR-B05)', async (t) => {
  isolateEnv(t);
  await useAdminSettingsTestDatabase(t);
  process.env.NODE_ENV = 'development';
  process.env.STUDIO_SETTINGS_KEY = HEX;
  await updateCredential('gemini', 'g-secret-value');
  process.env.NODE_ENV = 'production';
  assert.doesNotThrow(() => assertSettingsKeyForStartup());
  process.env.STUDIO_SETTINGS_KEY = 'cd'.repeat(32);
  assert.throws(
    () => assertSettingsKeyForStartup(),
    (e: Error) => e instanceof StartupRefusal && /"gemini"/.test(e.message) && /settings:rotate-key/.test(e.message)
      && !e.message.includes('g-secret-value') && !e.message.includes(HEX) && !e.message.includes('cd'.repeat(32)),
  );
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
interface CliResult { code: number; stdout: string; stderr: string }

async function cli(args: string[], env: Record<string, string>): Promise<CliResult> {
  try {
    const r = await run(process.execPath, ['--import', 'tsx', 'scripts/settings-rotate-key.ts', ...args], {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.tmpdir(), ...env }, timeout: 60000,
    });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === 'number' ? e.code : -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

async function cliFixture(t: TestContext, creds: Record<string, string> = { gemini: 'g-secret', elevenLabs: 'e-secret' }) {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rot-out-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rot-data-'));
  t.after(() => { fs.rmSync(outDir, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const oldKey = randomBytes(32);
  for (const [id, value] of Object.entries(creds)) {
    await db.sql`insert into studio.admin_credentials (credential_id, ciphertext) values (${id}, ${encryptCredential(id, value, oldKey)})`;
  }
  const env = {
    DATABASE_URL: db.url, DATABASE_MIGRATION_URL: db.url, DATA_DIR: dataDir, NODE_ENV: 'test',
    STUDIO_SETTINGS_KEY: oldKey.toString('hex'),
  };
  return { db, outDir, dataDir, oldKey, env, out: path.join(outDir, 'new.env') };
}

test('CLI dry run verifies the current key and writes nothing', async (t) => {
  const f = await cliFixture(t);
  const r = await cli(['--dry-run'], f.env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /2 credential\(s\) decrypt with the current key \(key id [0-9a-f]{16}\)\. Dry run: nothing changed\./);
  assert.deepEqual(fs.readdirSync(f.outDir), []);
});

test('CLI rotation re-encrypts, audits, and never prints key material', async (t) => {
  const f = await cliFixture(t);
  const r = await cli(['--new-key-out', f.out], f.env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.statSync(f.out).mode & 0o777, 0o600);
  const content = fs.readFileSync(f.out, 'utf8');
  assert.match(content, /^STUDIO_SETTINGS_KEY=[0-9a-f]{64}\n$/);
  const newKey = parseSettingsKeyFile(Buffer.from(content));
  const rows = await f.db.sql<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials`;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(decryptCredential(row.credential_id, row.ciphertext, newKey));
    assert.throws(() => decryptCredential(row.credential_id, row.ciphertext, f.oldKey));
  }
  const audit = await f.db.sql<{ actor_role: string; actor_label: string; details: Record<string, unknown> }[]>`
    select actor_role, actor_label, details from studio.audit_events where action = 'settings.key_rotated'`;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_role, 'operator');
  assert.equal(audit[0].actor_label, 'Operator CLI');
  assert.deepEqual(audit[0].details, {
    credentials: 2, oldKeyId: settingsKeyFingerprint(f.oldKey), newKeyId: settingsKeyFingerprint(newKey),
  });
  const output = r.stdout + r.stderr;
  assert.ok(!output.includes(newKey.toString('hex')) && !output.includes(f.oldKey.toString('hex')));
  assert.ok(!JSON.stringify(audit).includes(newKey.toString('hex')));
});

test('CLI rotation of zero credentials still writes the key and audits', async (t) => {
  const f = await cliFixture(t, {});
  const r = await cli(['--new-key-out', f.out], f.env);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(f.out));
  const [row] = await f.db.sql<{ details: { credentials: number } }[]>`select details from studio.audit_events where action = 'settings.key_rotated'`;
  assert.equal(row.details.credentials, 0);
});

test('CLI rolls back and removes the new key file when a credential is corrupt', async (t) => {
  const f = await cliFixture(t);
  await f.db.sql`insert into studio.admin_credentials (credential_id, ciphertext) values ('zzBroken', ${encryptCredential('zzBroken', 'x', randomBytes(32))})`;
  const before = await f.db.sql`select credential_id, ciphertext from studio.admin_credentials order by credential_id`;
  const r = await cli(['--new-key-out', f.out], f.env);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /zzBroken/);
  assert.equal(fs.existsSync(f.out), false);
  const after = await f.db.sql`select credential_id, ciphertext from studio.admin_credentials order by credential_id`;
  assert.deepEqual(after.map((x) => x.ciphertext), before.map((x) => x.ciphertext));
  const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'settings.key_rotated'`;
  assert.equal(n, 0);
});

test('rotationCommitted tells a committed rotation from one that never landed (WR-A05)', async (t) => {
  const f = await cliFixture(t);
  const newKey = randomBytes(32);
  const newKeyId = settingsKeyFingerprint(newKey);
  const check = () => rotationCommitted(f.db.sql, { newKey, newKeyId, decrypt: decryptCredential });
  assert.equal(await check(), false, 'nothing rotated yet: the new key file may be deleted');
  await rotateStoredCredentials(f.db.sql, { oldKey: f.oldKey, newKey, decrypt: decryptCredential, encrypt: encryptCredential });
  assert.equal(await check(), true, 'credentials now decrypt with the new key: the file must be kept');
  // A zero-credential rotation is recognised by its audit row.
  const empty = await cliFixture(t, {});
  const r = await cli(['--new-key-out', empty.out], empty.env);
  assert.equal(r.code, 0, r.stderr);
  const emptyKey = parseSettingsKeyFile(fs.readFileSync(empty.out));
  assert.equal(await rotationCommitted(empty.db.sql, { newKey: emptyKey, newKeyId: settingsKeyFingerprint(emptyKey), decrypt: decryptCredential }), true);
  // An unreadable database is not proof of anything: the caller keeps the file.
  const dead = postgres(databaseUrlFor('mustangmation_test_0_deadbeef'), { max: 1, onnotice: () => {}, connect_timeout: 5 });
  await assert.rejects(rotationCommitted(dead, { newKey, newKeyId, decrypt: decryptCredential }));
  await dead.end({ timeout: 1 });
});

test('CLI validates the output path', async (t) => {
  const f = await cliFixture(t);
  const missing = await cli([], f.env);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /--new-key-out is required/);
  const inside = await cli(['--new-key-out', path.join(f.dataDir, 'k.env')], f.env);
  assert.equal(inside.code, 2);
  assert.match(inside.stderr, /Write the new key outside DATA_DIR\./);
  fs.writeFileSync(f.out, 'existing');
  const exists = await cli(['--new-key-out', f.out], f.env);
  assert.equal(exists.code, 2);
  assert.equal(fs.readFileSync(f.out, 'utf8'), 'existing');
});

test('CLI refuses while the studio server is connected unless --allow-running', async (t) => {
  const f = await cliFixture(t);
  const studio = postgres(f.db.url, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-studio' } });
  t.after(() => studio.end({ timeout: 5 }));
  await studio`select 1`;
  const refused = await cli(['--new-key-out', f.out], f.env);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /The studio server is connected to this database\./);
  assert.equal(fs.existsSync(f.out), false);
  const allowed = await cli(['--new-key-out', f.out, '--allow-running'], f.env);
  assert.equal(allowed.code, 0, allowed.stderr);
});
