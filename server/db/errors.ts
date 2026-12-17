import postgres from 'postgres';
import { getLogger } from '../logger';
import { getCorrelationId } from '../requestContext';

export class StorageUnavailableError extends Error {
  readonly statusCode = 503;
  constructor() {
    super('The studio database is unavailable. Try again shortly.');
    this.name = 'StorageUnavailableError';
  }
}

/** Thrown at boot when the studio must not start; carries no HTTP status. */
export class StartupRefusal extends Error {
  constructor(message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'StartupRefusal';
  }
}

const CONNECTION_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'CONNECT_TIMEOUT', 'CONNECTION_CLOSED',
  'CONNECTION_ENDED', 'CONNECTION_DESTROYED', '57P01', '57P02', '57P03', '53300',
]);

function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Maps a driver error to a safe API error. Only identifiers are logged: PostgresError also carries
 * query, parameters, detail and where, which hold row payloads and secrets.
 */
export function toStorageError(err: unknown): Error {
  if (err && typeof (err as { statusCode?: unknown }).statusCode === 'number') return err as Error;
  const code = codeOf(err);
  const isPg = err instanceof postgres.PostgresError;
  const connection = code !== undefined && (CONNECTION_CODES.has(code) || code.startsWith('08'));
  if (!isPg && !connection) return err instanceof Error ? err : new Error('Unexpected storage failure.');
  const e = err as Partial<postgres.PostgresError>;
  getLogger().error(
    {
      correlationId: getCorrelationId(),
      sqlstate: code,
      severity: e.severity,
      table: e.table_name,
      constraint: e.constraint_name,
      column: e.column_name,
      routine: e.routine,
    },
    'database error',
  );
  if (connection) return new StorageUnavailableError();
  return Object.assign(new Error('The studio database rejected the change. Details are in the server log.'), { statusCode: 500 });
}

export function isUniqueViolation(err: unknown): boolean {
  return codeOf(err) === '23505';
}
