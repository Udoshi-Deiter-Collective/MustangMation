import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioLogger, normalizePathForLog, resolveLogLevel, scrubSecrets, setLogDestination, getLogger } from './logger';
import { newCorrelationId, runWithContext } from './requestContext';

function capture() {
  const lines: string[] = [];
  const logger = createStudioLogger({ destination: { write: (m) => { lines.push(m); } }, level: 'debug' });
  return { lines, logger };
}

test.after(() => setLogDestination('stdout'));

test('redacts credentials in headers and bodies', () => {
  const { lines, logger } = capture();
  logger.info({
    headers: { authorization: 'Bearer S1', cookie: 'mustangmation_session=S2', 'set-cookie': 'S3', 'x-goog-api-key': 'S4', 'xi-api-key': 'S5' },
    body: { password: 'S6', apiKey: 'S7', token: 'S8', accessToken: 'S9', refreshToken: 'S10', secret: 'S11', clientSecret: 'S12', value: 'S13' },
    password: 'S14',
    authorization: 'S15',
  }, 'x');
  const line = lines.join('');
  for (let i = 1; i <= 15; i += 1) assert.ok(!line.includes(`S${i}"`) && !line.includes(`=S${i}`) && !line.includes(`Bearer S${i}`), `S${i} leaked: ${line}`);
  assert.ok(line.includes('[REDACTED]'));
});

function assertNoLeak(line: string, secrets: string[]) {
  for (const secret of secrets) assert.ok(!line.includes(secret), `${secret} leaked: ${line}`);
  assert.ok(line.includes('[REDACTED]'));
}

test('redacts capitalized header names', () => {
  const { lines, logger } = capture();
  logger.info({ headers: { Authorization: 'Bearer CAP-1', Cookie: 'CAP-2', 'Set-Cookie': 'CAP-3', 'X-Goog-Api-Key': 'CAP-4', 'XI-API-KEY': 'CAP-5' } }, 'x');
  assertNoLeak(lines.join(''), ['CAP-1', 'CAP-2', 'CAP-3', 'CAP-4', 'CAP-5']);
});

test('redacts snake_case OAuth fields', () => {
  const { lines, logger } = capture();
  logger.info({
    access_token: 'SN-1',
    body: { refresh_token: 'SN-2', client_secret: 'SN-3', api_key: 'SN-4', id_token: 'SN-5', client_id: 'public-client-id' },
  }, 'x');
  const line = lines.join('');
  assertNoLeak(line, ['SN-1', 'SN-2', 'SN-3', 'SN-4', 'SN-5']);
  assert.ok(line.includes('public-client-id'), 'non-secret fields survive');
});

test('redacts at depth three and beyond', () => {
  const { lines, logger } = capture();
  logger.info({ a: { b: { c: { authorization: 'DEEP-1', d: { e: { apiKey: 'DEEP-2', list: [{ password: 'DEEP-3' }] } } } } } }, 'x');
  assertNoLeak(lines.join(''), ['DEEP-1', 'DEEP-2', 'DEEP-3']);
});

test('redacts err.config.headers and err.cause.headers', () => {
  const { lines, logger } = capture();
  const cause = Object.assign(new Error('upstream refused'), { headers: { Authorization: 'Bearer CAUSE-1', 'x-goog-api-key': 'CAUSE-2' } });
  const err = Object.assign(new Error('provider call failed', { cause }), {
    config: { headers: { authorization: 'Bearer CFG-1' }, data: { client_secret: 'CFG-2' } },
  });
  logger.error({ err }, 'boom');
  const line = lines.join('');
  assertNoLeak(line, ['CAUSE-1', 'CAUSE-2', 'CFG-1', 'CFG-2']);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.err.type, 'Error');
  assert.equal(parsed.err.message, 'provider call failed');
  assert.equal(parsed.err.cause.message, 'upstream refused');
  assert.match(parsed.err.stack, /provider call failed/);
});

test('redacts an Error passed as the first argument and in child bindings', () => {
  const { lines, logger } = capture();
  logger.error(Object.assign(new Error('direct'), { headers: { Authorization: 'Bearer DIRECT-1' } }));
  logger.child({ err: Object.assign(new Error('bound'), { access_token: 'BOUND-1' }) }).warn('child');
  assertNoLeak(lines.join(''), ['DIRECT-1', 'BOUND-1']);
  assert.equal(JSON.parse(lines[0]).err.message, 'direct');
});

test('scrubSecrets handles cycles and leaves input untouched', () => {
  const input: Record<string, unknown> = { token: 'CYC-1', nested: { ok: 1 } };
  input.self = input;
  const out = scrubSecrets(input) as Record<string, unknown>;
  assert.equal(out.token, '[REDACTED]');
  assert.equal(out.self, '[Circular]');
  assert.equal(input.token, 'CYC-1');
  assert.deepEqual(out.nested, { ok: 1 });
});

test('lines carry ISO time, label level and service', () => {
  const { lines, logger } = capture();
  logger.info('hello');
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.level, 'info');
  assert.equal(parsed.service, 'mustangmation-studio');
  assert.ok(!Number.isNaN(Date.parse(parsed.time)));
  assert.equal(typeof parsed.time, 'string');
  assert.ok(!('correlationId' in parsed));
});

test('lines inside a context carry the correlationId', () => {
  const { lines, logger } = capture();
  runWithContext({ correlationId: 'c-1', user: null }, () => logger.info('in'));
  assert.equal(JSON.parse(lines[0]).correlationId, 'c-1');
});

test('resolveLogLevel', () => {
  assert.equal(resolveLogLevel({ LOG_LEVEL: 'warn' }), 'warn');
  assert.equal(resolveLogLevel({ NODE_ENV: 'production' }), 'info');
  assert.equal(resolveLogLevel({}), 'debug');
  assert.equal(resolveLogLevel({ NODE_TEST_CONTEXT: 'child' }), 'silent');
  assert.equal(resolveLogLevel({ LOG_LEVEL: 'nonsense', NODE_ENV: 'production' }), 'info');
});

test('normalizePathForLog and newCorrelationId', () => {
  assert.equal(normalizePathForLog('/api/media/download/013/VID_013_master.mp4?x=1'), '/api/media/download/:id/:id');
  assert.equal(normalizePathForLog('/api/workspace'), '/api/workspace');
  assert.match(newCorrelationId(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(getLogger());
});
