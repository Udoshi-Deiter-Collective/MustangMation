import pino from 'pino';
import { getCorrelationId } from './requestContext';

type Destination = 'stdout' | 'stderr' | { write(msg: string): void };

const LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const SENSITIVE_KEYS = ['authorization', 'cookie', 'password', 'apiKey', 'token', 'accessToken', 'refreshToken', 'secret', 'clientSecret'];
const HEADER_KEYS = ['set-cookie', 'x-api-key', 'x-goog-api-key', 'xi-api-key'];

function paths(prefix: string, keys: string[], bracket: string[]) {
  return [...keys.map((k) => `${prefix}${k}`), ...bracket.map((k) => `${prefix.replace(/\.$/, '')}["${k}"]`)];
}

// `value` is redacted at depths 0-1 only: Admin credential save/reveal payloads are `{ value }`.
export const REDACT_PATHS: readonly string[] = [
  ...SENSITIVE_KEYS,
  'value',
  ...HEADER_KEYS.map((k) => (k.includes('-') ? `["${k}"]` : k)),
  ...paths('*.', [...SENSITIVE_KEYS, 'value'], HEADER_KEYS),
  ...paths('*.*.', SENSITIVE_KEYS, HEADER_KEYS),
];

// fast-redact paths are case-sensitive and depth-bound, so a recursive, case-insensitive key
// scrub runs over every line too. This is the safety net when an Error (or its cause) from an
// SDK/HTTP client carries `config.headers.Authorization` or OAuth `access_token`-style fields.
const SENSITIVE_KEY = /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|api[-_]?key|x-api-key|x-goog-api-key|xi-api-key|token|(?:access|refresh|id|bearer|session|upload)[-_]?token|(?:client[-_]?)?secret|private[-_]?key)$/i;
const MAX_SCRUB_DEPTH = 10;
const CENSOR = '[REDACTED]';

function isErrorLike(value: object): value is Error {
  return value instanceof Error;
}

/** Returns a copy of `value` with credential-bearing keys censored at any depth. Never mutates. */
export function scrubSecrets(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth > MAX_SCRUB_DEPTH) return '[Truncated]';
  if (isErrorLike(value)) {
    seen.add(value);
    return scrubSecrets(pino.stdSerializers.errWithCause(value), depth, seen);
  }
  // Dates, Buffers, URLs and typed arrays serialize themselves without exposing nested keys.
  if (ArrayBuffer.isView(value) || typeof (value as { toJSON?: unknown }).toJSON === 'function') return value;
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => scrubSecrets(item, depth + 1, seen));
  const out: Record<string, unknown> = {};
  const pg = isPostgresErrorShape(value);
  for (const [key, item] of Object.entries(value)) {
    if (pg && POSTGRES_PRIVATE_KEYS.has(key)) continue;
    out[key] = SENSITIVE_KEY.test(key) ? CENSOR : scrubSecrets(item, depth + 1, seen);
  }
  return out;
}

// PostgresError carries row values (detail: "Key (id)=(…) already exists."), function bodies (where, hint,
// internal_query) and, with debug on, the SQL text and bound parameters. Logs keep only identifiers (L-02).
const POSTGRES_PRIVATE_KEYS: ReadonlySet<string> = new Set([
  'detail', 'where', 'hint', 'internal_query', 'query', 'parameters', 'args', 'types',
]);

/** A PostgresError, or the plain object pino's errWithCause made of one (cause chains included). */
function isPostgresErrorShape(value: object): boolean {
  const candidate = value as { name?: unknown; type?: unknown; severity?: unknown; code?: unknown };
  if (candidate.name === 'PostgresError' || candidate.type === 'PostgresError') return true;
  return typeof candidate.severity === 'string' && typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code);
}

function serializeErr(value: unknown): unknown {
  // formatters.log has usually already scrubbed `err` into a plain object; errWithCause on that
  // would rename its `type` to "Object", so only real Errors (e.g. child bindings) go through it.
  return value instanceof Error ? scrubSecrets(value) : value;
}

export function resolveLogLevel(env: NodeJS.ProcessEnv = process.env): pino.LevelWithSilent {
  const requested = env.LOG_LEVEL;
  if (requested && (LEVELS as readonly string[]).includes(requested)) return requested as pino.LevelWithSilent;
  // Keeps `npm test` output clean; tests asserting on logs pass an explicit level.
  if (env.NODE_TEST_CONTEXT) return 'silent';
  return env.NODE_ENV === 'production' ? 'info' : 'debug';
}

export function createStudioLogger(options: { destination?: Destination; level?: pino.LevelWithSilent } = {}): pino.Logger {
  const { destination = 'stdout', level = resolveLogLevel() } = options;
  const dest = destination === 'stdout'
    ? pino.destination({ dest: 1, sync: true })
    : destination === 'stderr'
      ? pino.destination({ dest: 2, sync: true })
      : destination;
  return pino(
    {
      level,
      base: { service: 'mustangmation-studio' },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => scrubSecrets(object) as Record<string, unknown>,
      },
      redact: { paths: [...REDACT_PATHS], censor: CENSOR },
      serializers: { err: serializeErr },
      mixin: () => {
        const id = getCorrelationId();
        return id ? { correlationId: id } : {};
      },
    },
    dest,
  );
}

let root = createStudioLogger();

export function getLogger(): pino.Logger {
  return root;
}

export function setLogDestination(destination: Destination, level?: pino.LevelWithSilent): void {
  root = createStudioLogger({ destination, level });
}

/**
 * Logs an error that a route answers with a fixed message instead of formatApiError(), at `error`
 * level under the request's correlation ID, so the Reference the editor sees has a matching line.
 * Pass only identifiers in `fields`; never request bodies or credential values.
 */
export function logSwallowedError(err: unknown, msg: string, fields: Record<string, unknown> = {}): void {
  getLogger().error({ ...fields, correlationId: getCorrelationId(), err }, msg);
}

export function normalizePathForLog(path: string): string {
  return path
    .split('?')[0]
    .split('/')
    .map((segment) => (segment && (/\d/.test(segment) || segment.length > 24) ? ':id' : segment))
    .join('/');
}
