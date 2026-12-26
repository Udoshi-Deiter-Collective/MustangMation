import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { decryptCredential, settingsKeyFingerprint } from '../adminSettings';
import { runMigrations } from '../db/migrate';
import { assertPgToolVersion, pgEnvFromUrl, resolvePgTool, runPgTool } from './pgTools';

export const BACKUP_MANIFEST_VERSION = 1;
/** Bearer secrets and transient state: restored users simply sign in again. */
export const EXCLUDED_TABLE_DATA = ['studio.sessions', 'studio.oidc_handshakes', 'studio.idempotency_keys'] as const;
export const EXCLUDED_DATA_PATHS = ['admin-settings.key', '.admin-key-*', 'backups/', 'tmp/', 'symbolic links'] as const;

const DUMP_FILE = 'database.dump';
const DATA_SUBDIR = 'data';

export interface ManifestFile { path: string; sha256: string; size: number }
export interface BackupManifest {
  version: number;
  createdAt: string;
  schemaVersion: string | null;
  keyFingerprint: string | null;
  database: { file: string; sha256: string; size: number };
  files: ManifestFile[];
  excluded: { tableData: string[]; paths: string[] };
  warnings: string[];
}

function sha256File(file: string): string {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function realOrResolved(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isExcludedName(dataRoot: string, src: string): boolean {
  const rel = path.relative(dataRoot, src);
  if (rel === '') return false;
  const top = rel.split(path.sep)[0];
  const base = path.basename(src);
  if (rel === 'admin-settings.key' || base === 'admin-settings.key') return true;
  if (base.startsWith('.admin-key-')) return true;
  return top === 'backups' || top === 'tmp';
}

/**
 * Lists regular files under root. Anything else (symlink, hardlinked file, FIFO, socket, device) throws:
 * backup:create never writes such entries, so in a backup tree they can only mean tampering.
 */
function walkFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) walkFiles(root, full, out);
    else if (entry.isFile()) {
      if (fs.lstatSync(full).nlink > 1) throw new Error(`Unsupported entry in backup (hard link): data/${rel}`);
      out.push(rel);
    } else throw new Error(`Unsupported entry in backup (symlink or special file): data/${rel}`);
  }
  return out.sort();
}

/** Manifest paths are relative, '/'-separated, and never contain '', '.', '..' or NUL segments. */
function assertSafeManifestPath(p: unknown): asserts p is string {
  if (typeof p !== 'string' || p.length === 0 || p.startsWith('/') || path.isAbsolute(p)
    || p.split('/').some((s) => s === '' || s === '.' || s === '..' || s.includes('\0'))) {
    throw new Error(`Unsafe path in manifest: ${String(p)}`);
  }
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function isWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Copies exactly the manifest's files (never links or special files) into dataDir. Every parent directory is
 * created one segment at a time, must be a real directory, and its realpath must stay inside realpath(dataDir).
 * Each created path is appended to `created` so a failed restore can remove only what this run wrote.
 */
function restoreDataFiles(srcRoot: string, dataDir: string, files: ManifestFile[], created: string[]): void {
  if (!lstatOrNull(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    created.push(dataDir);
  }
  const root = fs.realpathSync(dataDir);
  for (const f of files) {
    assertSafeManifestPath(f.path);
    const segments = f.path.split('/');
    let dir = root;
    for (const seg of segments.slice(0, -1)) {
      dir = path.join(dir, seg);
      const st = lstatOrNull(dir);
      if (!st) {
        fs.mkdirSync(dir, { mode: 0o700 });
        created.push(dir);
      } else if (!st.isDirectory()) {
        throw new Error(`Refusing to restore data/${f.path}: ${path.relative(root, dir)} is not a directory.`);
      }
    }
    const parentReal = fs.realpathSync(dir);
    if (!isWithin(root, parentReal)) throw new Error(`Refusing to restore data/${f.path}: it resolves outside DATA_DIR.`);
    const src = path.join(srcRoot, ...segments);
    const srcStat = fs.lstatSync(src);
    if (!srcStat.isFile() || srcStat.nlink > 1) throw new Error(`Unsupported entry in backup: data/${f.path}`);
    const dest = path.join(parentReal, segments[segments.length - 1]);
    // COPYFILE_EXCL: never follow or overwrite anything already at the destination (including a dangling link).
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    created.push(dest);
  }
}

export async function createBackup(params: {
  databaseUrl: string; dataDir: string; outDir: string; settingsKey: Buffer | null;
}): Promise<BackupManifest> {
  const { databaseUrl, dataDir, settingsKey } = params;
  const outDir = path.resolve(params.outDir);
  if (fs.existsSync(outDir)) throw new Error('The backup output directory already exists. Choose a new directory.');
  // A missing DATA_DIR would otherwise produce a "successful" backup with no renders, uploads or clips (D-23).
  let dataReal: string;
  try {
    dataReal = fs.realpathSync(dataDir);
  } catch {
    throw new Error(`DATA_DIR ${path.resolve(dataDir)} does not exist. Set DATA_DIR to the studio's data directory (the same value as the studio service).`);
  }
  if (!fs.statSync(dataReal).isDirectory()) throw new Error(`DATA_DIR ${path.resolve(dataDir)} is not a directory.`);
  const parentReal = realOrResolved(path.dirname(outDir));
  const outReal = path.join(parentReal, path.basename(outDir));
  if (outReal === dataReal || outReal.startsWith(dataReal + path.sep)) {
    throw new Error('The backup output directory must be outside DATA_DIR.');
  }
  const pgEnv = pgEnvFromUrl(databaseUrl);
  const dump = resolvePgTool('pg_dump');
  const warnings: string[] = [];
  let schemaVersion: string | null = null;

  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-backup' } });
  try {
    const [{ v }] = await sql<{ v: string }[]>`select current_setting('server_version_num') as v`;
    await assertPgToolVersion(dump, Number(v));
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and application_name not like 'mustangmation-%'`;
    if (n > 0) warnings.push('The studio appears to be running: files written during the copy may be newer than the database dump.');
    const rows = await sql<{ version: string }[]>`select version from studio.schema_migrations order by version desc limit 1`;
    schemaVersion = rows[0]?.version ?? null;
  } finally {
    await sql.end({ timeout: 5 });
  }

  fs.mkdirSync(outDir, { mode: 0o700 });
  const dumpPath = path.join(outDir, DUMP_FILE);
  await runPgTool(dump, [
    '--format=custom', '--schema=studio', '--no-owner', '--no-privileges',
    ...EXCLUDED_TABLE_DATA.map((t) => `--exclude-table-data=${t}`),
    `--file=${dumpPath}`,
  ], { env: pgEnv });
  fs.chmodSync(dumpPath, 0o600);

  const dataOut = path.join(outDir, DATA_SUBDIR);
  fs.mkdirSync(dataOut, { mode: 0o700 });
  // Copy from the resolved root: a symlinked DATA_DIR (relocated volume) is followed once; links inside it are not.
  fs.cpSync(dataReal, dataOut, {
    recursive: true,
    filter: (src) => {
      const abs = path.resolve(src);
      if (abs === dataReal) return true;
      if (isExcludedName(dataReal, abs)) return false;
      const st = fs.lstatSync(abs);
      return st.isDirectory() || st.isFile();
    },
  });
  const files: ManifestFile[] = walkFiles(dataOut).map((rel) => {
    const abs = path.join(dataOut, ...rel.split('/'));
    fs.chmodSync(abs, 0o600);
    return { path: rel, sha256: sha256File(abs), size: fs.statSync(abs).size };
  });
  if (files.length === 0) warnings.push(`DATA_DIR ${dataReal} contains no files to back up (renders, uploads, scene clips). Check DATA_DIR.`);
  for (const dir of [dataOut, ...fs.readdirSync(dataOut, { recursive: true, withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(e.parentPath, e.name))]) {
    fs.chmodSync(dir, 0o700);
  }

  const manifest: BackupManifest = {
    version: BACKUP_MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    schemaVersion,
    keyFingerprint: settingsKey ? settingsKeyFingerprint(settingsKey) : null,
    database: { file: DUMP_FILE, sha256: sha256File(dumpPath), size: fs.statSync(dumpPath).size },
    files,
    excluded: { tableData: [...EXCLUDED_TABLE_DATA], paths: [...EXCLUDED_DATA_PATHS] },
    warnings,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return manifest;
}

function readManifest(fromDir: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(fromDir, 'manifest.json'), 'utf8'));
  } catch {
    throw new Error('manifest.json is missing or unreadable; this is not a backup directory.');
  }
  const m = raw as Partial<BackupManifest>;
  if (m.version !== BACKUP_MANIFEST_VERSION || !m.database || !Array.isArray(m.files)) {
    throw new Error('Unsupported backup manifest version.');
  }
  return m as BackupManifest;
}

export function verifyBackupManifest(fromDir: string): BackupManifest {
  const manifest = readManifest(fromDir);
  const dumpPath = path.join(fromDir, manifest.database.file);
  if (manifest.database.file !== DUMP_FILE || !fs.existsSync(dumpPath) || sha256File(dumpPath) !== manifest.database.sha256) {
    throw new Error(`Checksum mismatch: ${DUMP_FILE}`);
  }
  const dataRoot = path.join(fromDir, DATA_SUBDIR);
  for (const f of manifest.files) assertSafeManifestPath(f.path);
  const listed = new Set(manifest.files.map((f) => f.path));
  if (listed.size !== manifest.files.length) throw new Error('Duplicate path in manifest.');
  // Walk before hashing anything: it rejects links and special files (a FIFO would block a checksum read).
  const rootStat = lstatOrNull(dataRoot);
  if (rootStat && !rootStat.isDirectory()) throw new Error(`Unsupported entry in backup (symlink or special file): ${DATA_SUBDIR}`);
  const present = rootStat ? walkFiles(dataRoot) : [];
  const presentSet = new Set(present);
  for (const f of manifest.files) {
    const abs = path.join(dataRoot, ...f.path.split('/'));
    if (!presentSet.has(f.path) || sha256File(abs) !== f.sha256) throw new Error(`Checksum mismatch: data/${f.path}`);
  }
  const extra = present.find((p) => !listed.has(p));
  if (extra) throw new Error(`Unlisted file in backup: data/${extra}`);
  return manifest;
}

/** Undoes one COPY text-format field (backslash escapes; `\\N` is NULL). */
function copyTextField(raw: string): string | null {
  if (raw === '\\N') return null;
  return raw.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_m, esc: string) => {
    if (esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (/^[0-7]/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    return ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' } as Record<string, string>)[esc] ?? esc;
  });
}

/**
 * Reads the stored credential rows straight out of the dump (pg_restore writing a script to stdout never connects
 * to a database), so the settings key can be proven before anything is written to the target.
 */
async function readDumpCiphertexts(
  restoreBin: string, dumpPath: string, table: 'admin_credentials' | 'user_zernio_connections', idColumn: string,
): Promise<{ id: string; ciphertext: string }[]> {
  const { stdout } = await runPgTool(restoreBin, ['--data-only', '--schema=studio', `--table=${table}`, '--file=-', dumpPath], { env: {} });
  const lines = stdout.split('\n');
  const header = lines.findIndex((l) => l.startsWith(`COPY studio.${table} (`) && l.endsWith(') FROM stdin;'));
  if (header === -1) return [];
  const columns = /\((.*)\)/.exec(lines[header])![1].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
  const idCol = columns.indexOf(idColumn);
  const ctCol = columns.indexOf('ciphertext');
  if (idCol === -1 || ctCol === -1) throw new Error(`The backup's ${table} data has an unexpected layout.`);
  const rows: { id: string; ciphertext: string }[] = [];
  for (const line of lines.slice(header + 1)) {
    if (line === '\\.') break;
    const fields = line.split('\t').map(copyTextField);
    rows.push({ id: fields[idCol] ?? '', ciphertext: fields[ctCol] ?? '' });
  }
  return rows;
}

/** Removes, newest first, only the paths this run created (DATA_DIR was verified empty before the run). */
function removeCreated(created: string[]): string[] {
  const left: string[] = [];
  for (const p of [...created].reverse()) {
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) fs.rmdirSync(p);
      else fs.unlinkSync(p);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') left.push(p);
    }
  }
  return left;
}

export async function restoreBackup(params: {
  databaseUrl: string; fromDir: string; dataDir: string; settingsKey: Buffer;
}): Promise<{ credentials: number; fingerprintMatches: boolean; warnings: string[] }> {
  const { databaseUrl, settingsKey } = params;
  const fromDir = path.resolve(params.fromDir);
  const dataDir = path.resolve(params.dataDir);
  const manifest = verifyBackupManifest(fromDir);
  if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length > 0) {
    throw new Error('The target data directory is not empty. Restore only into an empty directory.');
  }
  const pgEnv = pgEnvFromUrl(databaseUrl);
  const restore = resolvePgTool('pg_restore');
  const warnings: string[] = [];

  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-restore' } });
  try {
    const [{ v }] = await sql<{ v: string }[]>`select current_setting('server_version_num') as v`;
    await assertPgToolVersion(restore, Number(v));
    const [{ schema_exists, relations }] = await sql<{ schema_exists: boolean; relations: number }[]>`
      select exists (select 1 from pg_namespace where nspname = 'studio') as schema_exists,
             (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'studio') as relations`;
    if (relations > 0) throw new Error('The target database already has tables in the studio schema. Restore only into a clean database.');

    const dumpPath = path.join(fromDir, manifest.database.file);

    // Prove the key before writing anything: a wrong key must leave the target exactly as it was (re-runnable).
    const fingerprint = settingsKeyFingerprint(settingsKey);
    // Older backups have no user_zernio_connections table; that reads as no rows.
    const credentials = [
      ...(await readDumpCiphertexts(restore, dumpPath, 'admin_credentials', 'credential_id')),
      ...(await readDumpCiphertexts(restore, dumpPath, 'user_zernio_connections', 'user_id'))
        .map((row) => ({ ...row, id: `user-zernio:${row.id}` })),
    ];
    for (const row of credentials) {
      try {
        decryptCredential(row.id, row.ciphertext, settingsKey);
      } catch {
        throw new Error(`Credential "${row.id}" does not decrypt with the supplied key. Supply the key that was in use when the backup was made (fingerprint ${manifest.keyFingerprint ?? 'unrecorded'}; supplied ${fingerprint}). Nothing was written.`);
      }
    }
    const fingerprintMatches = manifest.keyFingerprint === null || manifest.keyFingerprint === fingerprint;
    if (!fingerprintMatches) warnings.push(`The supplied key (fingerprint ${fingerprint}) differs from the key recorded in the backup (${manifest.keyFingerprint}), but every credential decrypts.`);

    const { stdout: listing } = await runPgTool(restore, ['-l', dumpPath], { env: pgEnv });
    const lines = listing.split('\n');
    const kept = schema_exists ? lines.filter((l) => !/^\d+; \d+ \d+ SCHEMA - studio(\s|$)/.test(l)) : lines;

    // Files first, then the single-transaction database restore: a failure in either removes the files this run
    // copied, and a failed pg_restore rolls back, so only a failure after the commit leaves the database populated.
    const created: string[] = [];
    let databaseCommitted = false;
    try {
      restoreDataFiles(path.join(fromDir, DATA_SUBDIR), dataDir, manifest.files, created);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-restore-'));
      try {
        const listFile = path.join(tmp, 'restore.list');
        fs.writeFileSync(listFile, kept.join('\n'), { mode: 0o600 });
        await runPgTool(restore, [
          '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges',
          `--use-list=${listFile}`, `--dbname=${pgEnv.PGDATABASE}`, dumpPath,
        ], { env: pgEnv });
        databaseCommitted = true;
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Re-applies bookkeeping and audit append-only restrictions; creates nothing the dump already carried.
      await runMigrations(sql);
    } catch (err) {
      const left = removeCreated(created);
      const reason = err instanceof Error ? err.message : String(err);
      const files = left.length === 0
        ? 'Files this run copied into DATA_DIR were removed.'
        : `Could not remove ${left.length} path(s) this run created under DATA_DIR; empty ${dataDir} before retrying.`;
      const database = databaseCommitted
        ? 'The database restore had already committed, so the target\'s studio schema now holds the restored tables (nothing pre-existing was touched). To retry, recreate the target database (drop it and re-run deploy/postgres/provision.sql), then run backup:restore again.'
        : 'The target database was not changed.';
      throw new Error(`Restore failed: ${reason} ${files} ${database}`);
    }
    warnings.push(...await runtimeGrantWarnings(sql));
    return { credentials: credentials.length, fingerprintMatches, warnings };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * `--no-owner --no-privileges` makes the connecting role own every restored table, and the runtime role's DML comes
 * only from `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>` (deploy/postgres/provision.sql). Restoring through any other
 * role (e.g. a superuser URL) therefore leaves tables the runtime cannot read; say so instead of failing at boot.
 */
async function runtimeGrantWarnings(sql: postgres.Sql): Promise<string[]> {
  const [{ restorer, schema_owner, ungranted }] = await sql<{ restorer: string; schema_owner: string; ungranted: number }[]>`
    select current_user::text as restorer,
           (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'studio') as schema_owner,
           (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'studio' and c.relkind in ('r', 'p') and c.relacl is null) as ungranted`;
  const fix = 'Re-run deploy/postgres/provision.sql against this database (it re-applies the runtime role\'s grants on existing tables), or restore again into a fresh database with the owner role\'s DATABASE_MIGRATION_URL.';
  if (restorer !== schema_owner) {
    return [`The restore connected as "${restorer}", but the studio schema is owned by "${schema_owner}": the restored tables belong to "${restorer}", so the runtime role's default privileges (granted for "${schema_owner}") do not apply and the studio may fail with permission errors. ${fix}`];
  }
  if (ungranted > 0) {
    return [`${ungranted} restored table(s) grant no privileges to any role other than "${restorer}". If the studio runs as a separate runtime role (DATABASE_URL), it cannot use them yet. ${fix}`];
  }
  return [];
}

/** Directory names written by `backup:create --out-root` (UTC, sortable). */
export const BACKUP_STAMP_RE = /^\d{8}T\d{6}Z$/;

export function backupStamp(now = new Date()): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Retention: keeps the newest `keep` backups in `root` and removes older ones. Only real directories named like
 * a backup stamp that hold a readable version-1 manifest are candidates; anything else in `root` (other files,
 * symlinks, hand-named copies, half-written runs) is never touched.
 */
export function pruneBackups(root: string, keep: number): string[] {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('Backup retention must keep at least one backup.');
  const candidates = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && BACKUP_STAMP_RE.test(e.name))
    .map((e) => e.name)
    .filter((name) => {
      try {
        readManifest(path.join(root, name));
        return true;
      } catch {
        return false;
      }
    })
    .sort();
  const remove = candidates.slice(0, Math.max(0, candidates.length - keep));
  for (const name of remove) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  return remove;
}
