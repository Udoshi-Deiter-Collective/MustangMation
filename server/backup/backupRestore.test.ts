import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { stripView } from '../../src/utils/workspaceDiff';
import { encryptCredential, settingsKeyFingerprint } from '../adminSettings';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, databaseUrlFor, testAdminUrl, type TestDatabase } from '../db/testDb';
import { readSnapshot } from '../db/workspaceRepository';
import { createSeedWorkspace } from '../storage';
import { BACKUP_STAMP_RE, backupStamp, createBackup, pruneBackups, restoreBackup, verifyBackupManifest } from './backupArchive';
import { assertPgToolVersion, pgEnvFromUrl, pgToolHooks, resolvePgTool } from './pgTools';

function pgToolsAvailable(): boolean {
  try {
    execFileSync(resolvePgTool('pg_dump'), ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    assert.notEqual(process.env.CI, 'true', 'pg_dump must be installed in CI');
    return false;
  }
}

const HAVE_TOOLS = pgToolsAvailable();
const skip = HAVE_TOOLS ? false : 'pg_dump is not available on this machine';

test('pgEnvFromUrl maps a URL to libpq variables and never echoes the password on error', () => {
  assert.deepEqual(pgEnvFromUrl('postgres://u:p%40ss@db.example:5433/studio?sslmode=require'), {
    PGHOST: 'db.example', PGPORT: '5433', PGUSER: 'u', PGPASSWORD: 'p@ss', PGDATABASE: 'studio', PGSSLMODE: 'require',
  });
  assert.throws(() => pgEnvFromUrl('mysql://u:hunter2secret@h/db'), (err: Error) => !err.message.includes('hunter2secret'));
  // IN-B06: Unix-socket URLs and the libpq TLS/option parameters reach pg_dump/pg_restore instead of being dropped.
  assert.deepEqual(pgEnvFromUrl('postgres://owner@/mustangmation?host=/var/run/postgresql'), {
    PGHOST: '/var/run/postgresql', PGUSER: 'owner', PGDATABASE: 'mustangmation',
  });
  assert.deepEqual(pgEnvFromUrl('postgres://owner@%2Fvar%2Frun%2Fpostgresql/mustangmation'), {
    PGHOST: '/var/run/postgresql', PGUSER: 'owner', PGDATABASE: 'mustangmation',
  });
  assert.deepEqual(
    pgEnvFromUrl('postgresql://o:pw@db:5432/s?sslmode=verify-full&sslrootcert=/etc/ssl/ca.pem&sslcert=/c.pem&sslkey=/k.pem&options=-c%20search_path%3Dstudio&connect_timeout=10'),
    {
      PGHOST: 'db', PGPORT: '5432', PGUSER: 'o', PGPASSWORD: 'pw', PGDATABASE: 's', PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/etc/ssl/ca.pem', PGSSLCERT: '/c.pem', PGSSLKEY: '/k.pem', PGOPTIONS: '-c search_path=studio', PGCONNECT_TIMEOUT: '10',
    },
  );
  assert.equal(pgEnvFromUrl('postgres://u@h/d?ssl=true').PGSSLMODE, 'require');
  assert.throws(() => pgEnvFromUrl('postgres://u@h/d?password=hunter2secret'), (err: Error) => /cannot use: password/.test(err.message) && !err.message.includes('hunter2secret'));
  assert.throws(() => pgEnvFromUrl('postgres://u@/d'), /must include a host/);
});

test('assertPgToolVersion refuses a client older than the server', { skip }, async () => {
  const major = Number(/(\d+)/.exec(execFileSync(resolvePgTool('pg_dump'), ['--version']).toString().replace(/^[^\d]*/, ''))?.[1]);
  await assertPgToolVersion(resolvePgTool('pg_dump'), major * 10000);
  await assert.rejects(
    () => assertPgToolVersion(resolvePgTool('pg_dump'), (major + 1) * 10000),
    new RegExp(`pg_dump ${major} is older than the PostgreSQL ${major + 1} server\\. Install postgresql-client-${major + 1} or set PG_DUMP_PATH\\.`),
  );
});

function tmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mm-bk-${label}-`));
}

function seedDataDir(dir: string): void {
  fs.mkdirSync(path.join(dir, 'renders', 'topic_T001'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'renders', 'topic_T001', 'master.mp4'), randomBytes(2048));
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'broll.png'), randomBytes(512));
  fs.mkdirSync(path.join(dir, 'scene-clips'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scene-clips', 'clip1.mp4'), randomBytes(1024));
  fs.writeFileSync(path.join(dir, 'admin-settings.key'), randomBytes(32));
  fs.writeFileSync(path.join(dir, '.admin-key-x.tmp'), 'tmp-key-material');
  fs.mkdirSync(path.join(dir, 'tmp', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tmp', 'x', 'frame.bin'), randomBytes(1024));
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.writeFileSync(path.join(dir, 'backups', 'workspace-2026-01-01T00-00-00Z-0001.json'), '{}');
}

function listFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) listFiles(root, path.join(dir, e.name), out);
    else out.push(path.relative(root, path.join(dir, e.name)));
  }
  return out.sort();
}

async function seedSource(db: TestDatabase, key: Buffer): Promise<void> {
  await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
  const [admin] = await db.sql<{ id: string }[]>`
    insert into studio.users (email, display_name, role, status) values ('admin@example.test', 'Admin', 'admin', 'active') returning id`;
  await db.sql`insert into studio.users (email, display_name, role, status) values ('ed@example.test', 'Editor', 'editor', 'active')`;
  await db.sql`insert into studio.audit_events (actor_user_id, actor_label, action, outcome) values (${admin.id}, 'Admin', 'auth.sign_in', 'success')`;
  await db.sql`insert into studio.audit_events (actor_label, action, outcome) values ('system', 'settings.updated', 'info')`;
  await db.sql`insert into studio.sessions (user_id, token_hash, method) values (${admin.id}, ${'a'.repeat(64)}, 'password')`;
  await db.sql`insert into studio.idempotency_keys (scope, key, request_hash, state, locked_until, expires_at)
    values ('s', 'key-12345678', ${'b'.repeat(64)}, 'completed', now(), now() + interval '1 day')`;
  const ct = encryptCredential('geminiApiKey', 'super-secret-value', key);
  await db.sql`insert into studio.admin_credentials (credential_id, ciphertext) values ('geminiApiKey', ${ct})`;
  await db.sql`insert into studio.user_zernio_connections (user_id, ciphertext)
    values (${admin.id}, ${encryptCredential(`user-zernio:${admin.id}`, 'user-zernio-secret', key)})`;
}

test('backup then restore into a clean database and empty directory reproduces the studio', { skip }, async () => {
  const key = randomBytes(32);
  const source = await createTestDatabase();
  const target = await createTestDatabase('test', { migrate: false });
  const role = `mm_rehearse_${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString('hex')}_app`;
  const base = tmpDir('rt');
  const srcData = path.join(base, 'src-data');
  const outDir = path.join(base, 'backup');
  const dstData = path.join(base, 'dst-data');
  const spawns: string[] = [];
  pgToolHooks.onSpawn = (bin, args) => spawns.push([bin, ...args].join(' '));
  let roleSql: postgres.Sql | undefined;
  const admin = postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
  try {
    seedDataDir(srcData);
    await seedSource(source, key);

    const manifest = await createBackup({ databaseUrl: source.url, dataDir: srcData, outDir, settingsKey: key });
    assert.equal(manifest.keyFingerprint, settingsKeyFingerprint(key));
    assert.deepEqual(listFiles(path.join(outDir, 'data')), [
      path.join('renders', 'topic_T001', 'master.mp4'), path.join('scene-clips', 'clip1.mp4'), path.join('uploads', 'broll.png'),
    ]);
    assert.ok(manifest.files.every((f) => !f.path.startsWith('tmp')));
    assert.ok(manifest.excluded.paths.includes('tmp/'));
    const manifestText = fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8');
    assert.ok(!manifestText.includes(key.toString('hex')) && !manifestText.includes(key.toString('base64')));
    assert.ok(!fs.readFileSync(path.join(outDir, 'database.dump')).includes('super-secret-value'));
    assert.equal(fs.statSync(outDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(outDir, 'manifest.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(outDir, 'database.dump')).mode & 0o777, 0o600);

    // Refusals on create.
    await assert.rejects(() => createBackup({ databaseUrl: source.url, dataDir: srcData, outDir, settingsKey: key }), /already exists/);
    await assert.rejects(() => createBackup({ databaseUrl: source.url, dataDir: srcData, outDir: path.join(srcData, 'inside'), settingsKey: key }), /outside DATA_DIR/);

    // A freshly provisioned database: schema present and empty; the app role gets DML by default privileges.
    await target.sql`create schema studio`;
    await admin.unsafe(`create role "${role}" login password '${randomBytes(12).toString('hex')}'`);
    await target.sql.unsafe(`grant usage on schema studio to "${role}"`);
    await target.sql.unsafe(`alter default privileges in schema studio grant select, insert, update, delete, truncate on tables to "${role}"`);

    // Tampering is caught before anything is touched.
    const victim = path.join(outDir, 'data', 'uploads', 'broll.png');
    const original = fs.readFileSync(victim);
    const flipped = Buffer.from(original);
    flipped[0] ^= 0xff;
    fs.writeFileSync(victim, flipped);
    await assert.rejects(() => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dstData, settingsKey: key }), /Checksum mismatch/);
    assert.throws(() => verifyBackupManifest(outDir), /Checksum mismatch/);
    assert.equal((await target.sql`select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'studio'`).length, 0);
    fs.writeFileSync(victim, original);

    // Non-empty data directory is refused.
    fs.mkdirSync(dstData);
    fs.writeFileSync(path.join(dstData, 'stray.txt'), 'x');
    await assert.rejects(() => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dstData, settingsKey: key }), /not empty/);
    fs.rmSync(dstData, { recursive: true });

    const result = await restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dstData, settingsKey: key });
    assert.equal(result.credentials, 2);
    assert.equal(result.fingerprintMatches, true);
    assert.deepEqual(result.warnings, [], 'restored as the schema owner with runtime default privileges: no grant warning');

    const a = await readSnapshot(source.sql);
    const b = await readSnapshot(target.sql);
    assert.deepEqual(b, a);
    for (const query of [
      (s: postgres.Sql) => s`select id, email, display_name, role, status from studio.users order by email`,
      (s: postgres.Sql) => s`select id, actor_user_id, actor_label, action, outcome, occurred_at from studio.audit_events order by id`,
    ]) {
      assert.deepEqual(await query(target.sql), await query(source.sql));
    }
    for (const table of ['sessions', 'oidc_handshakes', 'idempotency_keys']) {
      const [{ n }] = await target.sql.unsafe<{ n: number }[]>(`select count(*)::int as n from studio.${table}`);
      assert.equal(n, 0, `${table} should be empty after restore`);
    }
    assert.deepEqual(listFiles(dstData), listFiles(path.join(outDir, 'data')));
    for (const rel of listFiles(dstData)) {
      assert.ok(fs.readFileSync(path.join(dstData, rel)).equals(fs.readFileSync(path.join(srcData, rel))));
    }

    // Audit restriction re-applied for the DML-only role.
    const url = new URL(databaseUrlFor(target.name));
    const pw = randomBytes(12).toString('hex');
    await admin.unsafe(`alter role "${role}" password '${pw}'`);
    url.username = role;
    url.password = pw;
    roleSql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await roleSql`insert into studio.audit_events (actor_label, action, outcome) values ('t', 'auth.sign_in', 'success')`;
    await assert.rejects(() => roleSql!`update studio.audit_events set actor_label = 'x'`, (e: unknown) => (e as { code?: string }).code === '42501');
    await assert.rejects(() => roleSql!`insert into studio.schema_migrations (version, name, checksum) values ('9999', 'x', ${'c'.repeat(64)})`, (e: unknown) => (e as { code?: string }).code === '42501');

    // Restore into a database that already has studio tables is refused.
    await assert.rejects(() => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: path.join(base, 'other'), settingsKey: key }), /already has tables/);

    // No spawn carried a password on its command line.
    const urlPassword = new URL(testAdminUrl()).password;
    assert.ok(spawns.length >= 3);
    for (const line of spawns) {
      assert.ok(!/PGPASSWORD/.test(line));
      if (urlPassword) {
        // Credential forms are never allowed; a bare substring check only means something when the
        // password is distinctive (CI uses postgres/postgres, which also names the user and database).
        assert.ok(!line.includes(`:${urlPassword}@`), line);
        assert.ok(!line.includes(`password=${urlPassword}`), line);
        if (isDistinctive(urlPassword, testAdminUrl())) assert.ok(!line.includes(urlPassword), line);
      }
    }
  } finally {
    pgToolHooks.onSpawn = undefined;
    await roleSql?.end({ timeout: 5 }).catch(() => undefined);
    await source.drop();
    await target.drop();
    await admin.unsafe(`drop role if exists "${role}"`);
    await admin.end({ timeout: 5 });
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('backup refuses a missing DATA_DIR and follows a symlinked DATA_DIR', { skip }, async () => {
  const source = await createTestDatabase();
  const base = tmpDir('dd');
  try {
    await assert.rejects(
      () => createBackup({ databaseUrl: source.url, dataDir: path.join(base, 'missing'), outDir: path.join(base, 'out-missing'), settingsKey: null }),
      /DATA_DIR .*missing does not exist\. Set DATA_DIR/,
    );
    assert.equal(fs.existsSync(path.join(base, 'out-missing')), false, 'no partial backup directory is left behind');

    const realData = path.join(base, 'volume');
    seedDataDir(realData);
    fs.symlinkSync('/etc/hostname', path.join(realData, 'uploads', 'link-inside'));
    const linked = path.join(base, 'data-link');
    fs.symlinkSync(realData, linked);
    const outDir = path.join(base, 'out');
    const manifest = await createBackup({ databaseUrl: source.url, dataDir: linked, outDir, settingsKey: null });
    assert.deepEqual(manifest.files.map((f) => f.path), ['renders/topic_T001/master.mp4', 'scene-clips/clip1.mp4', 'uploads/broll.png']);
    assert.equal(manifest.warnings.some((w) => /no files/.test(w)), false);
    const emptyData = path.join(base, 'empty-data');
    fs.mkdirSync(emptyData);
    const empty = await createBackup({ databaseUrl: source.url, dataDir: emptyData, outDir: path.join(base, 'out-empty'), settingsKey: null });
    assert.ok(empty.warnings.some((w) => /contains no files to back up/.test(w)), 'an empty DATA_DIR is called out');
    await assert.rejects(
      () => createBackup({ databaseUrl: source.url, dataDir: linked, outDir: path.join(realData, 'inside'), settingsKey: null }),
      /outside DATA_DIR/,
    );
  } finally {
    await source.drop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('restore with the wrong settings key fails loudly naming the credential; a different fingerprint with a decrypting key only warns', { skip }, async () => {
  const key = randomBytes(32);
  const source = await createTestDatabase();
  const target = await createTestDatabase('test', { migrate: false });
  const base = tmpDir('key');
  const outDir = path.join(base, 'backup');
  try {
    await seedSource(source, key);
    const srcData = path.join(base, 'src-data');
    seedDataDir(srcData);
    await createBackup({ databaseUrl: source.url, dataDir: srcData, outDir, settingsKey: key });
    const studioRelations = async () => (await target.sql`
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'studio'`).length;
    const dst = path.join(base, 'dst');

    // WR-B03: the key is proven against the dump before anything is written, so the same target can be reused.
    await assert.rejects(
      () => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dst, settingsKey: randomBytes(32) }),
      /Credential "geminiApiKey" does not decrypt with the supplied key.*Nothing was written\./,
    );
    assert.equal(await studioRelations(), 0, 'wrong key: target database untouched');
    assert.equal(fs.existsSync(dst), false, 'wrong key: target data directory untouched');

    // A pg_restore failure after the data copy removes the copied files and leaves the database unchanged.
    pgToolHooks.onSpawn = (_bin, args) => {
      if (args.includes('--single-transaction')) throw new Error('simulated pg_restore failure');
    };
    try {
      await assert.rejects(
        () => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dst, settingsKey: key }),
        /Restore failed: simulated pg_restore failure Files this run copied into DATA_DIR were removed\. The target database was not changed\./,
      );
    } finally {
      pgToolHooks.onSpawn = undefined;
    }
    assert.equal(await studioRelations(), 0, 'pg_restore failure: target database untouched');
    assert.equal(fs.existsSync(dst), false, 'pg_restore failure: copied files removed');

    // Same key, manifest fingerprint rewritten (checksums cover files, not the manifest fields): warning only.
    // The re-run goes into the very target the failed attempts used.
    const mp = path.join(outDir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mp, 'utf8')) as { keyFingerprint: string };
    m.keyFingerprint = '0000000000000000';
    fs.writeFileSync(mp, JSON.stringify(m));
    const result = await restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: dst, settingsKey: key });
    assert.equal(result.fingerprintMatches, false);
    // Fingerprint warning, plus IN-B07: this target has no default privileges, so the runtime-grant gap is reported.
    assert.equal(result.warnings.length, 2);
    assert.match(result.warnings[0], /differs from the key recorded in the backup/);
    assert.match(result.warnings[1], /grant no privileges to any role other than .*Re-run deploy\/postgres\/provision\.sql/);
    assert.equal(result.credentials, 2);
    assert.deepEqual(listFiles(dst), listFiles(path.join(outDir, 'data')));
  } finally {
    await source.drop();
    await target.drop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('restore refuses a per-user Zernio key the supplied settings key cannot open', { skip }, async () => {
  const key = randomBytes(32);
  const source = await createTestDatabase();
  const target = await createTestDatabase('test', { migrate: false });
  const base = tmpDir('userkey');
  try {
    await seedSource(source, key);
    await source.sql`update studio.user_zernio_connections
      set ciphertext = ${encryptCredential('user-zernio:x', 'user-zernio-secret', randomBytes(32))}`;
    const srcData = path.join(base, 'src-data');
    seedDataDir(srcData);
    const outDir = path.join(base, 'backup');
    await createBackup({ databaseUrl: source.url, dataDir: srcData, outDir, settingsKey: key });
    await assert.rejects(
      () => restoreBackup({ databaseUrl: target.url, fromDir: outDir, dataDir: path.join(base, 'dst'), settingsKey: key }),
      /Credential "user-zernio:[0-9a-f-]{36}" does not decrypt with the supplied key.*Nothing was written\./,
    );
  } finally {
    await source.drop();
    await target.drop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

/** A hand-built backup directory: a dummy dump and a manifest over whatever `data/` holds, checksums made to match. */
function craftBackup(base: string, files: { path: string; sha256?: string }[]): string {
  const dir = path.join(base, 'crafted');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'database.dump'), 'not a real dump');
  const sha = (p: string) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const manifest = {
    version: 1, createdAt: new Date().toISOString(), schemaVersion: null, keyFingerprint: null,
    database: { file: 'database.dump', sha256: sha(path.join(dir, 'database.dump')), size: 15 },
    files: files.map((f) => ({ path: f.path, sha256: f.sha256 ?? '0'.repeat(64), size: 0 })),
    excluded: { tableData: [], paths: [] }, warnings: [],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

test('restore rejects symlinks, hard links, special files, ../ and absolute paths before touching the target', async () => {
  // Never contacted: every case must be refused during verification, before any connection.
  const unreachableDb = 'postgres://nobody@127.0.0.1:1/mustangmation_test_never';
  const cases: { name: string; build: (base: string) => string; error: RegExp }[] = [
    {
      name: 'unlisted symlink to a host file',
      build: (base) => {
        const dir = craftBackup(base, []);
        fs.symlinkSync('/etc/hostname', path.join(dir, 'data', 'evil'));
        return dir;
      },
      error: /Unsupported entry in backup \(symlink or special file\): data\/evil/,
    },
    {
      name: 'listed symlink whose target checksum matches',
      build: (base) => {
        const outside = path.join(base, 'outside.txt');
        fs.writeFileSync(outside, 'host secret');
        const sha = createHash('sha256').update('host secret').digest('hex');
        const dir = craftBackup(base, [{ path: 'leak.txt', sha256: sha }]);
        fs.symlinkSync(outside, path.join(dir, 'data', 'leak.txt'));
        return dir;
      },
      error: /Unsupported entry in backup \(symlink or special file\): data\/leak\.txt/,
    },
    {
      name: 'symlinked directory',
      build: (base) => {
        const dir = craftBackup(base, []);
        fs.symlinkSync('/', path.join(dir, 'data', 'renders'));
        return dir;
      },
      error: /Unsupported entry in backup \(symlink or special file\): data\/renders/,
    },
    {
      name: 'data root is a symlink',
      build: (base) => {
        const dir = craftBackup(base, []);
        fs.rmdirSync(path.join(dir, 'data'));
        fs.symlinkSync('/etc', path.join(dir, 'data'));
        return dir;
      },
      error: /Unsupported entry in backup \(symlink or special file\): data$/,
    },
    {
      name: 'hard link',
      build: (base) => {
        const outside = path.join(base, 'outside-hl.txt');
        fs.writeFileSync(outside, 'linked');
        const sha = createHash('sha256').update('linked').digest('hex');
        const dir = craftBackup(base, [{ path: 'hl.txt', sha256: sha }]);
        fs.linkSync(outside, path.join(dir, 'data', 'hl.txt'));
        return dir;
      },
      error: /Unsupported entry in backup \(hard link\): data\/hl\.txt/,
    },
    {
      name: 'FIFO',
      build: (base) => {
        const dir = craftBackup(base, [{ path: 'pipe' }]);
        execFileSync('mkfifo', [path.join(dir, 'data', 'pipe')]);
        return dir;
      },
      error: /Unsupported entry in backup \(symlink or special file\): data\/pipe/,
    },
    { name: '../ entry', build: (base) => craftBackup(base, [{ path: '../escape.txt' }]), error: /Unsafe path in manifest: \.\.\/escape\.txt/ },
    { name: 'nested ../ entry', build: (base) => craftBackup(base, [{ path: 'renders/../../escape.txt' }]), error: /Unsafe path in manifest/ },
    { name: 'absolute path', build: (base) => craftBackup(base, [{ path: '/etc/cron.d/evil' }]), error: /Unsafe path in manifest: \/etc\/cron\.d\/evil/ },
    { name: 'dot segment', build: (base) => craftBackup(base, [{ path: './x' }]), error: /Unsafe path in manifest/ },
  ];
  for (const c of cases) {
    const base = tmpDir('evil');
    try {
      const fromDir = c.build(base);
      const dataDir = path.join(base, 'restore-target');
      assert.throws(() => verifyBackupManifest(fromDir), c.error, c.name);
      await assert.rejects(() => restoreBackup({ databaseUrl: unreachableDb, fromDir, dataDir, settingsKey: randomBytes(32) }), c.error, c.name);
      assert.equal(fs.existsSync(dataDir), false, `${c.name}: nothing written to the target`);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test('pruneBackups keeps the newest N stamped backups and never touches anything else (IN-B05)', () => {
  const root = tmpDir('prune');
  try {
    assert.match(backupStamp(new Date('2026-12-17T03:30:05.123Z')), BACKUP_STAMP_RE);
    assert.equal(backupStamp(new Date('2026-12-17T03:30:05.123Z')), '20261217T033005Z');
    const stamps = ['20261210T033000Z', '20261211T033000Z', '20261212T033000Z', '20261213T033000Z'];
    for (const s of stamps) {
      fs.mkdirSync(path.join(root, s));
      fs.writeFileSync(path.join(root, s, 'manifest.json'), JSON.stringify({ version: 1, database: { file: 'database.dump' }, files: [] }));
    }
    fs.mkdirSync(path.join(root, '20261201T000000Z')); // half-written run: no manifest
    fs.mkdirSync(path.join(root, 'manual-copy'));
    fs.writeFileSync(path.join(root, 'manual-copy', 'manifest.json'), JSON.stringify({ version: 1, database: {}, files: [] }));
    const outside = tmpDir('prune-outside');
    fs.symlinkSync(outside, path.join(root, '20261101T000000Z'));
    try {
      assert.throws(() => pruneBackups(root, 0), /at least one/);
      assert.deepEqual(pruneBackups(root, 2), ['20261210T033000Z', '20261211T033000Z']);
      assert.deepEqual(fs.readdirSync(root).sort(), ['20261101T000000Z', '20261201T000000Z', '20261212T033000Z', '20261213T033000Z', 'manual-copy']);
      assert.ok(fs.existsSync(outside), 'a symlinked entry is never followed');
      assert.deepEqual(pruneBackups(root, 14), []);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function isDistinctive(password: string, databaseUrl: string): boolean {
  const url = new URL(databaseUrl);
  const identifiers = [url.username, url.hostname, url.pathname.replace(/^\//, ''), 'postgres'];
  return password.length >= 8 && !identifiers.some((id) => id.includes(password) || password.includes(id));
}
