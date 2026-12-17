import pino from 'pino';
import { getCorrelationId } from './requestContext';

type Destination = 'stdout' | 'stderr' | { write(msg: string): void };

const LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const SENSITIVE_KEYS = ['authorization', 'cookie', 'password', 'apiKey', 'token', 'accessToken', 'refreshToken', 'secret', 'clientSecret'];
const HEADER_KEYS = ['set-cookie', 'x-goog-api-key', 'xi-api-key'];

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
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
      serializers: { err: pino.stdSerializers.errWithCause },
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

export function normalizePathForLog(path: string): string {
  return path
    .split('?')[0]
    .split('/')
    .map((segment) => (segment && (/\d/.test(segment) || segment.length > 24) ? ':id' : segment))
    .join('/');
}
