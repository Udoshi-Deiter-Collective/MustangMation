import postgres from 'postgres';
import { WRITER_LOCK } from './locks';
import { TEST_DB_NAME_RE, isTestRunner } from './testNames';

export type Sql = postgres.Sql;
export type TxSql = postgres.TransactionSql;

let current: Sql | null = null;
let override: Sql | null = null;

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  const value = Number(raw);
  return raw && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw Object.assign(new Error('DATABASE_URL is not set. Point it at the studio PostgreSQL database (see .env.example).'), {
      statusCode: 503,
    });
  }
  return url;
}

export function getSql(): Sql {
  if (override) return override;
  if (current) return current;
  const url = databaseUrl();
  if (isTestRunner()) {
    let name = '';
    try {
      name = decodeURIComponent(new URL(url).pathname.slice(1));
    } catch {
      name = '';
    }
    if (!TEST_DB_NAME_RE.test(name)) {
      throw new Error(`Refusing to open "${name}" from a test run: tests must use createTestDatabase() and setSqlForTests().`);
    }
  }
  current = postgres(url, {
    max: intEnv('DATABASE_POOL_MAX', 10, 1, 50),
    idle_timeout: 30,
    connect_timeout: 10,
    onnotice: () => {},
    connection: {
      application_name: 'mustangmation-studio',
      statement_timeout: intEnv('DATABASE_STATEMENT_TIMEOUT_MS', 30000, 1000, 600000),
    },
  });
  return current;
}

export function setSqlForTests(sql: Sql | null): void {
  override = sql;
}

export async function closeSql(): Promise<void> {
  const pool = current;
  current = null;
  await pool?.end({ timeout: 5 });
}

export async function withWriterLock(tx: TxSql): Promise<void> {
  await tx`select pg_advisory_xact_lock(${WRITER_LOCK})`;
}
