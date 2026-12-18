import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StartupRefusal } from './errors';
import { MIGRATION_LOCK } from './locks';
import type { Sql, TxSql } from './pool';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export interface MigrationFile {
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

export interface SchemaStatus {
  current: boolean;
  pending: string[];
  unknown: string[];
  checksumMismatch: string[];
  initialized: boolean;
}

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const DESTRUCTIVE_RE = /\b(drop\s+(table|column|schema|index|type|sequence|view)|truncate\b|delete\s+from|alter\s+table\s+[\w.]+\s+drop)\b/i;
const DESTRUCTIVE_OK_RE = /^--\s*destructive-ok:\s*\S+/;

export function loadMigrationFiles(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const files: MigrationFile[] = [];
  for (const entry of fs.readdirSync(dir)) {
    const match = FILE_RE.exec(entry);
    if (!match) continue;
    const bytes = fs.readFileSync(path.join(dir, entry));
    files.push({
      version: match[1],
      name: match[2],
      sql: bytes.toString('utf8'),
      checksum: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  files.sort((a, b) => a.version.localeCompare(b.version));
  for (let i = 1; i < files.length; i += 1) {
    if (files[i].version === files[i - 1].version) throw new Error(`Duplicate migration version ${files[i].version}.`);
  }
  return files;
}

export function assertNonDestructive(file: MigrationFile): void {
  const firstLine = file.sql.split(/\r?\n/, 1)[0] ?? '';
  if (DESTRUCTIVE_RE.test(file.sql) && !DESTRUCTIVE_OK_RE.test(firstLine)) {
    throw new Error(
      `Migration ${file.version}_${file.name} contains a destructive statement. Forward-only migrations must not drop or delete data; add "-- destructive-ok: <reason>" as the first line only after review.`,
    );
  }
}

interface AppliedRow {
  version: string;
  checksum: string;
}

function compare(files: MigrationFile[], applied: AppliedRow[]) {
  const byVersion = new Map(files.map((f) => [f.version, f]));
  const appliedVersions = new Set(applied.map((a) => a.version));
  return {
    pending: files.filter((f) => !appliedVersions.has(f.version)),
    unknown: applied.filter((a) => !byVersion.has(a.version)).map((a) => a.version),
    checksumMismatch: applied.filter((a) => byVersion.has(a.version) && byVersion.get(a.version)?.checksum !== a.checksum).map((a) => a.version),
  };
}

/**
 * Only the migration role may write studio.schema_migrations: a runtime role that could insert a row would make
 * db:migrate skip a migration while assertSchemaCurrent reports the schema current. Default privileges (see
 * deploy/postgres/provision.sql) grant DML on every new studio table, so every other grantee's write privileges are
 * revoked here, each time migrations run. SELECT stays: the runtime reads the table at boot.
 */
async function restrictMigrationBookkeeping(tx: TxSql): Promise<void> {
  await tx.unsafe(`
    do $restrict$
    declare
      grantee_name text;
    begin
      for grantee_name in
        select distinct case when acl.grantee = 0 then 'public' else quote_ident(r.rolname) end
        from pg_class c
        cross join lateral aclexplode(c.relacl) acl
        left join pg_roles r on r.oid = acl.grantee
        where c.oid = 'studio.schema_migrations'::regclass
          and acl.grantee <> c.relowner
          and acl.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
      loop
        execute format('revoke insert, update, delete, truncate on studio.schema_migrations from %s', grantee_name);
      end loop;
    end
    $restrict$`);
}

/**
 * D-20: the runtime role keeps INSERT and SELECT only on studio.audit_events; default privileges (provision.sql)
 * would otherwise grant UPDATE/DELETE on the table when 0003 creates it. Runs on every runMigrations call, so a
 * restored or re-provisioned database is corrected by db:migrate.
 */
export async function restrictAuditAppendOnly(tx: TxSql): Promise<void> {
  const [{ present }] = await tx<{ present: boolean }[]>`select to_regclass('studio.audit_events') is not null as present`;
  if (!present) return;
  await tx.unsafe(`
    do $restrict$
    declare
      grantee_name text;
    begin
      for grantee_name in
        select distinct case when acl.grantee = 0 then 'public' else quote_ident(r.rolname) end
        from pg_class c
        cross join lateral aclexplode(c.relacl) acl
        left join pg_roles r on r.oid = acl.grantee
        where c.oid = 'studio.audit_events'::regclass
          and acl.grantee <> c.relowner
          and acl.privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
      loop
        execute format('revoke update, delete, truncate on studio.audit_events from %s', grantee_name);
      end loop;
    end
    $restrict$`);
}

/** Approval history is append-only for the runtime role, re-asserted on every migrate run (D-13, D-18). */
export async function restrictApprovalsAppendOnly(tx: TxSql): Promise<void> {
  const [{ present }] = await tx<{ present: boolean }[]>`select to_regclass('studio.approvals') is not null as present`;
  if (!present) return;
  await tx.unsafe(`
    do $restrict$
    declare
      grantee_name text;
    begin
      for grantee_name in
        select distinct case when acl.grantee = 0 then 'public' else quote_ident(r.rolname) end
        from pg_class c
        cross join lateral aclexplode(c.relacl) acl
        left join pg_roles r on r.oid = acl.grantee
        where c.oid = 'studio.approvals'::regclass
          and acl.grantee <> c.relowner
          and acl.privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
      loop
        execute format('revoke update, delete, truncate on studio.approvals from %s', grantee_name);
      end loop;
    end
    $restrict$`);
}

export async function runMigrations(sql: Sql, opts: { dir?: string } = {}): Promise<{ applied: string[] }> {
  const files = loadMigrationFiles(opts.dir);
  const applied: string[] = [];
  // One transaction on one connection: the xact-scoped lock is released by COMMIT/ROLLBACK, and every
  // pending migration commits or rolls back together.
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK})`;
    await tx`create schema if not exists studio`;
    await tx`create table if not exists studio.schema_migrations (
      version text primary key,
      name text not null,
      checksum text not null check (checksum ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz not null default now()
    )`;
    await restrictMigrationBookkeeping(tx);
    const rows = await tx<AppliedRow[]>`select version, checksum from studio.schema_migrations order by version`;
    const { pending, unknown, checksumMismatch } = compare(files, rows);
    if (checksumMismatch.length > 0) {
      throw new Error(`Migration ${checksumMismatch[0]} was changed after it was applied (checksum mismatch). Migrations are forward-only: add a new migration instead.`);
    }
    if (unknown.length > 0) {
      throw new Error(`The database has migration ${unknown[0]} that this build does not know. Deploy the newer build.`);
    }
    for (const file of pending) {
      assertNonDestructive(file);
      if (/\bconcurrently\b/i.test(file.sql)) {
        throw new Error(`Migration ${file.version} uses CONCURRENTLY, which cannot run inside the migration transaction.`);
      }
    }
    for (const file of pending) {
      await tx.unsafe(file.sql);
      await tx`insert into studio.schema_migrations (version, name, checksum) values (${file.version}, ${file.name}, ${file.checksum})`;
      applied.push(file.version);
    }
    await restrictAuditAppendOnly(tx);
    await restrictApprovalsAppendOnly(tx);
  });
  return { applied };
}

export async function getSchemaStatus(sql: Sql, opts: { dir?: string } = {}): Promise<SchemaStatus> {
  const files = loadMigrationFiles(opts.dir);
  const [{ reg }] = await sql<{ reg: string | null }[]>`select to_regclass('studio.schema_migrations')::text as reg`;
  if (!reg) {
    return { current: false, pending: files.map((f) => f.version), unknown: [], checksumMismatch: [], initialized: false };
  }
  const rows = await sql<AppliedRow[]>`select version, checksum from studio.schema_migrations order by version`;
  const { pending, unknown, checksumMismatch } = compare(files, rows);
  return {
    current: pending.length === 0 && unknown.length === 0 && checksumMismatch.length === 0,
    pending: pending.map((f) => f.version),
    unknown,
    checksumMismatch,
    initialized: true,
  };
}

export async function assertSchemaCurrent(sql: Sql, opts: { dir?: string } = {}): Promise<void> {
  const status = await getSchemaStatus(sql, opts);
  if (status.current) return;
  const fix = 'Run `npm run db:migrate` with DATABASE_MIGRATION_URL set to the migration role, then start the studio again.';
  if (status.unknown.length > 0) {
    throw new StartupRefusal(`The database has migrations this build does not know (${status.unknown.join(', ')}). Deploy the newer build.`, { ...status });
  }
  if (status.checksumMismatch.length > 0) {
    throw new StartupRefusal(`Applied migrations differ from this build's files (checksum mismatch: ${status.checksumMismatch.join(', ')}). Restore the original migration files.`, { ...status });
  }
  throw new StartupRefusal(`The database schema is not current for this build (pending: ${status.pending.join(', ')}). ${fix}`, { ...status });
}
