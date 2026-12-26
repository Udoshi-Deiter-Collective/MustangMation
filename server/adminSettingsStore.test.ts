import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import postgres from 'postgres';
import { CREDENTIALS } from '../src/types/admin';
import { getProductionSettings, updateProductionSettings } from './adminSettings';
import { StartupRefusal } from './db/errors';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, databaseUrlFor } from './db/testDb';
import {
  adminMigrationTestHooks, adminRefreshTestHooks, initAdminSettings, migrateAdminSettingsFile, mutateAdminSettings, readAdminSnapshot,
  refreshAdminSettings, resetAdminSettingsCacheForTests, stopAdminSettingsRefresh, writeCredentialCiphertext,
} from './adminSettingsStore';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should be dropped`);
});

const CT = (n: number) => Buffer.alloc(40 + n, n + 1).toString('base64');

async function withStore(run: (db: Awaited<ReturnType<typeof createTestDatabase>>) => Promise<void>) {
  const db = await createTestDatabase();
  try {
    resetAdminSettingsCacheForTests();
    await initAdminSettings(db.sql, { refreshMs: 0 });
    await run(db);
  } finally {
    stopAdminSettingsRefresh();
    resetAdminSettingsCacheForTests();
    adminMigrationTestHooks.afterCredentialInsert = undefined;
    await db.drop();
  }
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mm-admin-'));
}

test('snapshot is empty before init', () => {
  resetAdminSettingsCacheForTests();
  assert.deepEqual(readAdminSnapshot(), { settings: {}, credentials: {}, initialized: false });
});

test('mutate persists, bumps version and is visible immediately; concurrent mutations both land', async () => {
  await withStore(async (db) => {
    await mutateAdminSettings((c) => ({ ...c, elevenLabsVoiceId: 'abcdefgh1' }), db.sql);
    assert.equal(readAdminSnapshot().settings.elevenLabsVoiceId, 'abcdefgh1');
    await Promise.all([
      mutateAdminSettings((c) => ({ ...c, a: 1 }), db.sql),
      mutateAdminSettings((c) => ({ ...c, b: 2 }), db.sql),
    ]);
    const s = readAdminSnapshot().settings;
    assert.equal(s.a, 1);
    assert.equal(s.b, 2);
    const [row] = await db.sql<{ version: number }[]>`select version from studio.admin_settings where id = 1`;
    assert.equal(row.version, 4);
    assert.equal(await mutateAdminSettings(() => null, db.sql), false);
  });
});

test('credentials are shared across clients, deletable, and refresh sees external changes', async () => {
  await withStore(async (db) => {
    await writeCredentialCiphertext('gemini', CT(1), db.sql);
    assert.equal(readAdminSnapshot().credentials.gemini, CT(1));
    const other = postgres(db.url, { max: 1, onnotice: () => {} });
    try {
      await other`update studio.admin_credentials set ciphertext = ${CT(2)} where credential_id = 'gemini'`;
      await refreshAdminSettings(db.sql);
      assert.equal(readAdminSnapshot().credentials.gemini, CT(2));
    } finally {
      await other.end({ timeout: 5 });
    }
    await writeCredentialCiphertext('gemini', null, db.sql);
    assert.equal(readAdminSnapshot().credentials.gemini, undefined);
    assert.equal((await db.sql`select 1 from studio.admin_credentials`).length, 0);
  });
});

test('every CREDENTIALS id is storable', async () => {
  await withStore(async (db) => {
    for (const id of Object.keys(CREDENTIALS)) await writeCredentialCiphertext(id, CT(3), db.sql);
    assert.equal(Object.keys(readAdminSnapshot().credentials).length, Object.keys(CREDENTIALS).length);
  });
});

test('a slow refresh that read old values never overwrites a newer refresh (revoked key stays revoked)', async () => {
  await withStore(async (db) => {
    await writeCredentialCiphertext('gemini', CT(1), db.sql);
    assert.equal(readAdminSnapshot().credentials.gemini, CT(1));
    let releaseSlow: () => void = () => {};
    let slowLoaded: () => void = () => {};
    const loaded = new Promise<void>((resolve) => { slowLoaded = resolve; });
    let slowGeneration = 0;
    adminRefreshTestHooks.afterLoad = async (generation) => {
      if (slowGeneration !== 0) return;
      slowGeneration = generation;
      slowLoaded();
      await new Promise<void>((resolve) => { releaseSlow = resolve; });
    };
    const slowTick = refreshAdminSettings(db.sql);
    await loaded;
    await writeCredentialCiphertext('gemini', null, db.sql);
    assert.equal(readAdminSnapshot().credentials.gemini, undefined, 'the mutation applied its own refresh');
    releaseSlow();
    await slowTick;
    assert.equal(readAdminSnapshot().credentials.gemini, undefined, 'the older tick must not restore the revoked key');
  });
});

test('migration copies settings and ciphertext verbatim, then renames the file; second run is a no-op', async () => {
  await withStore(async (db) => {
    const dir = tempDir();
    const settings = {
      routing: { script: 'gemini' }, elevenLabsVoiceId: 'abcdefgh1', geminiModels: { script: 'gemini-x-1' },
      providerModels: { anthropic: 'claude-opus-5-5', minimax: 'MiniMax-M4' }, claudeCliModel: 'opus',
      publishing: { metaGraphVersion: 'v21.0' },
    };
    fs.writeFileSync(path.join(dir, 'admin-settings.json'), JSON.stringify({ ...settings, encryptedKeys: { gemini: CT(1), anthropic: CT(2) } }));
    const result = await migrateAdminSettingsFile(db.sql, dir);
    assert.equal(result.migrated, true);
    assert.match(path.basename(result.renamedTo ?? ''), /^admin-settings\.migrated-.+\.json$/);
    assert.equal(fs.existsSync(path.join(dir, 'admin-settings.json')), false);
    const [row] = await db.sql<{ value: unknown }[]>`select value from studio.admin_settings where id = 1`;
    assert.deepEqual(row.value, settings);
    const creds = await db.sql<{ credential_id: string; ciphertext: string }[]>`select * from studio.admin_credentials order by 1`;
    assert.deepEqual(creds.map((c) => [c.credential_id, c.ciphertext]), [['anthropic', CT(2)], ['gemini', CT(1)]]);
    assert.deepEqual(await migrateAdminSettingsFile(db.sql, dir), { migrated: false });
  });
});

test('a different file with rows already present is set aside as superseded, never labelled migrated', async () => {
  await withStore(async (db) => {
    await db.sql`insert into studio.admin_settings (id, value) values (1, '{"keep":true}'::jsonb)`;
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'admin-settings.json'), JSON.stringify({ replaced: true, encryptedKeys: {} }));
    const result = await migrateAdminSettingsFile(db.sql, dir);
    assert.equal(result.migrated, false);
    assert.equal(result.superseded, true);
    assert.match(path.basename(result.renamedTo ?? ''), /^admin-settings\.superseded-.+\.json$/);
    const [row] = await db.sql<{ value: unknown }[]>`select value from studio.admin_settings where id = 1`;
    assert.deepEqual(row.value, { keep: true });
    assert.equal(fs.existsSync(path.join(dir, 'admin-settings.json')), false);
    assert.equal(fs.readdirSync(dir).some((n) => n.startsWith('admin-settings.migrated-')), false);
  });
});

test('a leftover file matching the database (interrupted rename) is renamed migrated', async () => {
  await withStore(async (db) => {
    const dir = tempDir();
    const content = JSON.stringify({ routing: { script: 'gemini' }, encryptedKeys: { gemini: CT(1) } });
    fs.writeFileSync(path.join(dir, 'admin-settings.json'), content);
    assert.equal((await migrateAdminSettingsFile(db.sql, dir)).migrated, true);
    fs.writeFileSync(path.join(dir, 'admin-settings.json'), content);
    const again = await migrateAdminSettingsFile(db.sql, dir);
    assert.equal(again.migrated, false);
    assert.equal(again.superseded, undefined);
    assert.match(path.basename(again.renamedTo ?? ''), /^admin-settings\.migrated-.+\.json$/);
  });
});

test('two processes migrating at once: one imports, neither fails, and the file is renamed once', async () => {
  await withStore(async (db) => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'admin-settings.json'), JSON.stringify({ routing: {}, encryptedKeys: { gemini: CT(1), anthropic: CT(2) } }));
    const other = postgres(databaseUrlFor(db.name), { max: 1, onnotice: () => {} });
    try {
      const results = await Promise.all([migrateAdminSettingsFile(db.sql, dir), migrateAdminSettingsFile(other, dir)]);
      assert.equal(results.filter((r) => r.migrated).length, 1);
      assert.equal(results.filter((r) => r.superseded).length, 0);
      const renamed = fs.readdirSync(dir).filter((n) => n.startsWith('admin-settings.'));
      assert.equal(renamed.length, 1);
      assert.match(renamed[0], /^admin-settings\.migrated-.+\.json$/);
      const creds = await db.sql`select credential_id from studio.admin_credentials`;
      assert.equal(creds.length, 2);
    } finally {
      await other.end({ timeout: 5 });
    }
  });
});

test('corrupt JSON and invalid ciphertext refuse startup and leave the file and database untouched', async () => {
  await withStore(async (db) => {
    const dir = tempDir();
    const file = path.join(dir, 'admin-settings.json');
    fs.writeFileSync(file, '{ nope');
    await assert.rejects(migrateAdminSettingsFile(db.sql, dir), (e) => e instanceof StartupRefusal && /admin-settings\.json/.test(e.message));
    assert.equal(fs.readFileSync(file, 'utf8'), '{ nope');
    const bad = JSON.stringify({ encryptedKeys: { gemini: 'short' } });
    fs.writeFileSync(file, bad);
    await assert.rejects(migrateAdminSettingsFile(db.sql, dir), (e) => e instanceof StartupRefusal && /"gemini"/.test(e.message) && !e.message.includes('short'));
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
    assert.equal((await db.sql`select 1 from studio.admin_settings`).length, 0);
  });
});

test('a failure on the second credential insert rolls the whole migration back', async () => {
  await withStore(async (db) => {
    const dir = tempDir();
    const file = path.join(dir, 'admin-settings.json');
    fs.writeFileSync(file, JSON.stringify({ routing: {}, encryptedKeys: { gemini: CT(1), anthropic: CT(2), deepseek: CT(3) } }));
    adminMigrationTestHooks.afterCredentialInsert = (index) => {
      if (index === 1) throw new Error('injected');
    };
    await assert.rejects(migrateAdminSettingsFile(db.sql, dir), /injected/);
    assert.equal((await db.sql`select 1 from studio.admin_settings`).length, 0);
    assert.equal((await db.sql`select 1 from studio.admin_credentials`).length, 0);
    assert.equal(fs.existsSync(file), true);
  });
});

/** The settings save path writes through the shared pool, so point it at the scratch database. */
const withSavableStore: typeof withStore = (run) => withStore(async (db) => {
  setSqlForTests(db.sql);
  try { await run(db); } finally { setSqlForTests(null); }
});

/** Stored directly, as an earlier version of the studio would have left it. */
const seedRouting = (db: Awaited<ReturnType<typeof createTestDatabase>>, sceneClips: unknown) => mutateAdminSettings((c) => ({
  ...c, routing: { script: 'openai', storyboard: 'anthropic', publishing: 'deepseek', voiceover: 'elevenlabs', captions: 'deepgram', sceneClips },
}), db.sql);

const storedRow = async (db: Awaited<ReturnType<typeof createTestDatabase>>) => (
  await db.sql<{ value: string; version: string }[]>`select value::text as value, version::text as version from studio.admin_settings where id = 1`
)[0];

const storedRouting = async (db: Awaited<ReturnType<typeof createTestDatabase>>) =>
  (JSON.parse((await storedRow(db)).value) as { routing: Record<string, unknown> }).routing;

const OTHER_ROUTES = {
  parser: 'gemini', script: 'openai', storyboard: 'anthropic', publishing: 'deepseek', voiceover: 'elevenlabs', captions: 'deepgram',
};

for (const old of ['omni', 'runway', 'veo', 'studio', '', 42, 'anything-else']) {
  test(`a saved scene-clip setting of ${JSON.stringify(old)} loads as one-pass without writing, and the next save keeps it`, async () => {
    await withSavableStore(async (db) => {
      await seedRouting(db, old);
      const before = await storedRow(db);
      const loaded = getProductionSettings();
      assert.deepEqual(loaded.routing, { ...OTHER_ROUTES, sceneClips: 'one-pass' });
      assert.deepEqual(await storedRow(db), before, 'loading does not write');

      const { sceneClips: _omitted, ...body } = loaded.routing;
      assert.equal(await updateProductionSettings(body, loaded.elevenLabsVoiceId), true);
      assert.deepEqual(await storedRouting(db), { ...OTHER_ROUTES, sceneClips: 'one-pass' });
    });
  });
}

test('saving accepts the automatic route or a named provider for scene clips', async () => {
  await withSavableStore(async (db) => {
    const { routing, elevenLabsVoiceId } = getProductionSettings();
    for (const sceneClips of ['omni', 'runway', 'veo', 'one-pass-nobody', 'studio', '', 42, null, 'anything-else']) {
      assert.equal(await updateProductionSettings({ ...routing, sceneClips }, elevenLabsVoiceId), false, JSON.stringify(sceneClips));
    }
    assert.equal(await updateProductionSettings({ ...routing, sceneClips: 'one-pass' }, elevenLabsVoiceId), true);
    assert.equal((await storedRouting(db)).sceneClips, 'one-pass');
    assert.equal(await updateProductionSettings({ ...routing, sceneClips: 'one-pass-fal' }, elevenLabsVoiceId), true);
    assert.equal((await storedRouting(db)).sceneClips, 'one-pass-fal');
  });
});
