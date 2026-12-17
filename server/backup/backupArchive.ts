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
export const EXCLUDED_DATA_PATHS = ['admin-settings.key', '.admin-key-*', 'backups/', 'symbolic links'] as const;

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
  return top === 'backups';
}

function walkFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(root, full, out);
    else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}

export async function createBackup(params: {
  databaseUrl: string; dataDir: string; outDir: string; settingsKey: Buffer | null;
}): Promise<BackupManifest> {
  const { databaseUrl, dataDir, settingsKey } = params;
  const outDir = path.resolve(params.outDir);
  if (fs.existsSync(outDir)) throw new Error('The backup output directory already exists. Choose a new directory.');
  const dataReal = realOrResolved(dataDir);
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
  if (fs.existsSync(dataDir)) {
    fs.cpSync(dataDir, dataOut, {
      recursive: true,
      filter: (src) => {
        if (isExcludedName(dataReal, path.resolve(src))) return false;
        return !fs.lstatSync(src).isSymbolicLink();
      },
    });
  }
  const files: ManifestFile[] = walkFiles(dataOut).map((rel) => {
    const abs = path.join(dataOut, ...rel.split('/'));
    fs.chmodSync(abs, 0o600);
    return { path: rel, sha256: sha256File(abs), size: fs.statSync(abs).size };
  });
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
  for (const f of manifest.files) {
    if (f.path.split('/').some((s) => s === '..' || s === '') || path.isAbsolute(f.path)) {
      throw new Error(`Unsafe path in manifest: ${f.path}`);
    }
    const abs = path.join(dataRoot, ...f.path.split('/'));
    if (!fs.existsSync(abs) || sha256File(abs) !== f.sha256) throw new Error(`Checksum mismatch: data/${f.path}`);
  }
  const listed = new Set(manifest.files.map((f) => f.path));
  const extra = walkFiles(dataRoot).find((p) => !listed.has(p));
  if (extra) throw new Error(`Unlisted file in backup: data/${extra}`);
  return manifest;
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
    const { stdout: listing } = await runPgTool(restore, ['-l', dumpPath], { env: pgEnv });
    const lines = listing.split('\n');
    const kept = schema_exists ? lines.filter((l) => !/^\d+; \d+ \d+ SCHEMA - studio(\s|$)/.test(l)) : lines;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-restore-'));
    try {
      const listFile = path.join(tmp, 'restore.list');
      fs.writeFileSync(listFile, kept.join('\n'), { mode: 0o600 });
      await runPgTool(restore, [
        '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges',
        `--use-list=${listFile}`, `--dbname=${pgEnv.PGDATABASE}`, dumpPath,
      ], { env: pgEnv });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }

    // Re-applies bookkeeping and audit append-only restrictions; creates nothing the dump already carried.
    await runMigrations(sql);

    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const dataSrc = path.join(fromDir, DATA_SUBDIR);
    if (fs.existsSync(dataSrc)) fs.cpSync(dataSrc, dataDir, { recursive: true });

    const rows = await sql<{ credential_id: string; ciphertext: string }[]>`
      select credential_id, ciphertext from studio.admin_credentials order by credential_id`;
    const fingerprint = settingsKeyFingerprint(settingsKey);
    for (const row of rows) {
      try {
        decryptCredential(row.credential_id, row.ciphertext, settingsKey);
      } catch {
        throw new Error(`Credential "${row.credential_id}" does not decrypt with the supplied key. Supply the key that was in use when the backup was made (fingerprint ${manifest.keyFingerprint ?? 'unrecorded'}).`);
      }
    }
    const fingerprintMatches = manifest.keyFingerprint === null || manifest.keyFingerprint === fingerprint;
    if (!fingerprintMatches) warnings.push(`The supplied key (fingerprint ${fingerprint}) differs from the key recorded in the backup (${manifest.keyFingerprint}), but every credential decrypts.`);
    return { credentials: rows.length, fingerprintMatches, warnings };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
