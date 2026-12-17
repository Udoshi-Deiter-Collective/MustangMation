import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type PgToolName = 'pg_dump' | 'pg_restore';

/** Test seam: records every spawn (binary + argv) so tests can prove no secret reaches a command line. */
export const pgToolHooks: { onSpawn?: (bin: string, args: readonly string[]) => void } = {};

export function resolvePgTool(name: PgToolName): string {
  const override = name === 'pg_dump' ? process.env.PG_DUMP_PATH : process.env.PG_RESTORE_PATH;
  return override?.trim() || name;
}

/** libpq URI query parameters passed through as their environment variables (https://www.postgresql.org/docs/current/libpq-envars.html). */
const LIBPQ_QUERY_ENV: Record<string, string> = {
  host: 'PGHOST',
  hostaddr: 'PGHOSTADDR',
  port: 'PGPORT',
  sslmode: 'PGSSLMODE',
  sslrootcert: 'PGSSLROOTCERT',
  sslcert: 'PGSSLCERT',
  sslkey: 'PGSSLKEY',
  sslcrl: 'PGSSLCRL',
  sslnegotiation: 'PGSSLNEGOTIATION',
  sslcompression: 'PGSSLCOMPRESSION',
  requiressl: 'PGREQUIRESSL',
  channel_binding: 'PGCHANNELBINDING',
  gssencmode: 'PGGSSENCMODE',
  krbsrvname: 'PGKRBSRVNAME',
  options: 'PGOPTIONS',
  connect_timeout: 'PGCONNECT_TIMEOUT',
  target_session_attrs: 'PGTARGETSESSIONATTRS',
  passfile: 'PGPASSFILE',
  service: 'PGSERVICE',
};

/**
 * Connection settings as libpq environment variables; the password therefore never lands on a command line.
 * Query parameters libpq understands (sslrootcert, options, a Unix-socket `host=/var/run/postgresql`, ...) are
 * passed through, so pg_dump/pg_restore connect exactly as the URL says. postgres.js's `ssl=` maps to PGSSLMODE.
 * Unknown parameters are refused (by name only, never value) rather than silently dropped.
 */
/** WHATWG URL rejects `postgres://user@/db` (credentials with an empty host); libpq accepts it for socket URLs. */
const EMPTY_HOST_PLACEHOLDER = 'empty-host.invalid';

export function pgEnvFromUrl(url: string): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(url.replace(/^(postgres(?:ql)?:\/\/(?:[^@/?#]*@)?)(?=[/?#]|$)/i, `$1${EMPTY_HOST_PLACEHOLDER}`));
  } catch {
    throw new Error('The database URL is not a valid postgres:// URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('The database URL must use the postgres:// scheme.');
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  const env: Record<string, string> = {};
  if (parsed.hostname && parsed.hostname !== EMPTY_HOST_PLACEHOLDER) env.PGHOST = decodeURIComponent(parsed.hostname);
  if (parsed.port) env.PGPORT = parsed.port;
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  for (const [name, value] of parsed.searchParams) {
    if (name === 'ssl') {
      // postgres.js spelling: ssl=true|require|prefer|verify-full|...
      if (value) env.PGSSLMODE = value === 'true' ? 'require' : value === 'false' ? 'disable' : value;
      continue;
    }
    const variable = LIBPQ_QUERY_ENV[name];
    if (!variable) throw new Error(`The database URL has a query parameter pg_dump/pg_restore cannot use: ${name}.`);
    if (value) env[variable] = value;
  }
  if (!env.PGHOST || !database) throw new Error('The database URL must include a host (or ?host=<socket dir>) and a database name.');
  env.PGDATABASE = database;
  return env;
}

function redact(text: string, env: Record<string, string>): string {
  let out = text;
  if (env.PGPASSWORD) out = out.split(env.PGPASSWORD).join('***');
  return out.length > 2000 ? out.slice(0, 2000) : out;
}

export async function runPgTool(
  bin: string, args: string[], opts: { env: Record<string, string>; cwd?: string },
): Promise<{ stdout: string; stderr: string }> {
  pgToolHooks.onSpawn?.(bin, args);
  const base = { ...process.env } as Record<string, string | undefined>;
  delete base.DATABASE_URL;
  delete base.DATABASE_MIGRATION_URL;
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      env: { ...base, ...opts.env }, cwd: opts.cwd, maxBuffer: 64 * 1024 * 1024, timeout: 60 * 60 * 1000, shell: false,
    });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (err) {
    const e = err as { stderr?: unknown; message?: string; code?: unknown };
    const detail = String(e.stderr || e.message || 'unknown error').trim();
    throw new Error(`${bin} failed${e.code === 'ENOENT' ? ' (not found; install the PostgreSQL client tools or set PG_DUMP_PATH / PG_RESTORE_PATH)' : ''}: ${redact(detail, opts.env)}`);
  }
}

/** serverVersionNum is `show server_version_num` (e.g. 170010). */
export async function assertPgToolVersion(bin: string, serverVersionNum: number): Promise<void> {
  const { stdout } = await runPgTool(bin, ['--version'], { env: {} });
  const match = /(\d+)(?:\.\d+)*/.exec(stdout.replace(/^[^\d]*/, ''));
  const toolMajor = match ? Number(match[1]) : NaN;
  const serverMajor = Math.floor(serverVersionNum / 10000);
  if (!Number.isFinite(toolMajor)) throw new Error(`Cannot read the version of ${bin}.`);
  if (toolMajor < serverMajor) {
    const name = bin.split('/').pop() ?? bin;
    throw new Error(`${name} ${toolMajor} is older than the PostgreSQL ${serverMajor} server. Install postgresql-client-${serverMajor} or set PG_DUMP_PATH.`);
  }
}
