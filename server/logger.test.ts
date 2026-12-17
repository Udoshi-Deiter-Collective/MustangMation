import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioLogger, normalizePathForLog, resolveLogLevel, setLogDestination, getLogger } from './logger';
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
