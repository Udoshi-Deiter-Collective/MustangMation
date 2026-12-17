import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { runMigrations } from './migrate';
import type { Sql } from './pool';
import { TEST_DB_NAME_RE } from './testNames';

export { TEST_DB_NAME_RE };

const created = new Set<string>();

export function createdTestDatabaseNames(): string[] {
  return [...created];
}

// Local default targets beastmode host PG 17 with ~/.pgpass; CI sets TEST_DATABASE_ADMIN_URL.
export function testAdminUrl(): string {
  return process.env.TEST_DATABASE_ADMIN_URL?.trim() || 'postgres://claude_dev@localhost:5432/postgres';
}

export function databaseUrlFor(name: string): string {
  const url = new URL(testAdminUrl());
  url.pathname = '/' + name;
  return url.toString();
}

function adminConnection(): Sql {
  return postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
}

export async function databaseExists(name: string): Promise<boolean> {
  const admin = adminConnection();
  try {
    const rows = await admin`select 1 from pg_database where datname = ${name}`;
    return rows.length > 0;
  } finally {
    await admin.end({ timeout: 5 });
  }
}

export interface TestDatabase {
  name: string;
  url: string;
  sql: Sql;
  drop(): Promise<void>;
}

export function newTestDatabaseName(prefix: 'test' | 'e2e'): string {
  const name = `mustangmation_${prefix}_${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString('hex')}`;
  if (!TEST_DB_NAME_RE.test(name)) throw new Error(`Generated database name "${name}" is not a valid test name.`);
  return name;
}

async function createDatabase(name: string): Promise<void> {
  if (!TEST_DB_NAME_RE.test(name)) throw new Error(`Refusing to create "${name}": not a studio test database.`);
  const admin = adminConnection();
  try {
    // The name is regex-validated above, so interpolating the identifier is safe.
    await admin.unsafe(`create database "${name}" template template0`);
    created.add(name);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

export async function createDatabaseNamed(name: string, opts: { migrate?: boolean } = {}): Promise<void> {
  await createDatabase(name);
  if (opts.migrate === false) return;
  const sql = postgres(databaseUrlFor(name), { max: 1, onnotice: () => {} });
  try {
    await runMigrations(sql);
  } catch (err) {
    await sql.end({ timeout: 5 });
    await dropTestDatabase(name);
    throw err;
  }
  await sql.end({ timeout: 5 });
}

export async function createTestDatabase(prefix: 'test' | 'e2e' = 'test', opts: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const name = newTestDatabaseName(prefix);
  await createDatabase(name);
  const url = databaseUrlFor(name);
  const sql = postgres(url, { max: 5, onnotice: () => {} });
  const db: TestDatabase = {
    name,
    url,
    sql,
    async drop() {
      await sql.end({ timeout: 5 });
      await dropTestDatabase(name);
    },
  };
  if (opts.migrate !== false) {
    try {
      await runMigrations(sql);
    } catch (err) {
      await db.drop();
      throw err;
    }
  }
  return db;
}

export async function dropTestDatabase(name: string): Promise<void> {
  if (!TEST_DB_NAME_RE.test(name)) throw new Error(`Refusing to drop "${name}": not a studio test database.`);
  const admin = adminConnection();
  try {
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

export async function sweepStaleTestDatabases(prefix: 'test' | 'e2e', maxAgeMs = 6 * 60 * 60 * 1000): Promise<string[]> {
  const admin = adminConnection();
  let names: string[];
  try {
    const rows = await admin<{ datname: string }[]>`select datname from pg_database where datname like ${'mustangmation_' + prefix + '_%'}`;
    names = rows.map((r) => r.datname);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const cutoff = Date.now() - maxAgeMs;
  const dropped: string[] = [];
  for (const name of names) {
    const match = TEST_DB_NAME_RE.exec(name);
    if (!match || Number(match[2]) * 1000 >= cutoff) continue;
    await dropTestDatabase(name);
    dropped.push(name);
  }
  return dropped;
}
