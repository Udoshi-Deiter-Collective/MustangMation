import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getProductionSettings, updateProductionSettings } from './adminSettings';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import { startFaultServer } from './testSupport/faultServer';
import { createTextInteraction, geminiError, paidGeminiError, isProviderError, type ProviderError } from './providerClient';
import { runStage4TtsSynthesis } from './pipelineService';

const SCHEMA = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } as never;
const TEXT_REQUEST = {
  model: 'gemini-test', input: 'drill', system_instruction: 'Write JSON', store: false,
  generation_config: { thinking_level: 'low' as const },
  response_format: { type: 'text' as const, mime_type: 'application/json', schema: SCHEMA },
};

async function setup(t: test.TestContext) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-fault-test-'));
  const saved = { dataDir: process.env.DATA_DIR, key: process.env.GEMINI_API_KEY, base: process.env.GOOGLE_GEMINI_BASE_URL, retries: process.env.GEMINI_RETRY_ATTEMPTS };
  process.env.DATA_DIR = directory;
  process.env.GEMINI_API_KEY = 'drill-fake-key-not-real';
  process.env.GEMINI_RETRY_ATTEMPTS = '2';
  await useAdminSettingsTestDatabase(t);
  const current = getProductionSettings();
  await updateProductionSettings({ ...current.routing, script: 'gemini', voiceover: 'gemini' }, current.elevenLabsVoiceId);
  t.after(() => {
    for (const [name, value] of [['DATA_DIR', saved.dataDir], ['GEMINI_API_KEY', saved.key], ['GOOGLE_GEMINI_BASE_URL', saved.base], ['GEMINI_RETRY_ATTEMPTS', saved.retries]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
}

test('fault server counts requests, never records the key and honors Retry-After', async () => {
  const fault = await startFaultServer({ steps: [{ kind: 'status', status: 429, retryAfterSec: 1 }], repeatLast: true });
  try {
    const res = await fetch(`${fault.url}/v1beta/interactions?key=secret-value`, { method: 'POST', headers: { 'x-goog-api-key': 'secret-value' }, body: '{"a":1}' });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '1');
    assert.ok(!(await res.text()).includes('limit: 0'));
    assert.equal(fault.requests.length, 1);
    assert.equal(fault.requests[0].path, '/v1beta/interactions');
    assert.equal(fault.requests[0].hadApiKey, true);
    assert.ok(!JSON.stringify(fault.requests).includes('secret-value'));
  } finally {
    await fault.close();
  }
});

test('fault server hang never answers and close() destroys the socket', async () => {
  const fault = await startFaultServer({ steps: [{ kind: 'hang' }] });
  const controller = new AbortController();
  const pending = fetch(`${fault.url}/x`, { signal: controller.signal }).catch((err: unknown) => err);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(fault.requests.length, 1);
  await fault.close();
  const result = await pending;
  assert.ok(result instanceof Error);
});

test('Gemini 503 and 429 surface as categorized, retryable provider errors', async (t) => {
  await setup(t);
  const fault = await startFaultServer({ steps: [{ kind: 'status', status: 503 }], repeatLast: true });
  t.after(() => fault.close());
  process.env.GOOGLE_GEMINI_BASE_URL = fault.url;

  const tts503 = await runStage4TtsSynthesis({ text: 'drill', purpose: 'job', provider: 'gemini' }).catch((e: unknown) => e);
  assert.ok(isProviderError(tts503));
  assert.equal((tts503 as ProviderError).category, 'overloaded');
  assert.equal((tts503 as ProviderError).retryable, true);
  assert.equal(fault.requests.length, 1);

  fault.setSteps([{ kind: 'status', status: 429, retryAfterSec: 1 }], true);
  const before = fault.requests.length;
  const tts429 = await runStage4TtsSynthesis({ text: 'drill', purpose: 'job', provider: 'gemini' }).catch((e: unknown) => e);
  assert.equal((tts429 as ProviderError).category, 'rate_limited');
  assert.equal((tts429 as ProviderError).retryable, true);
  assert.equal(fault.requests.length - before, 1);
});

test('a text call retries a 503 up to GEMINI_RETRY_ATTEMPTS and then reports overloaded', async (t) => {
  await setup(t);
  const fault = await startFaultServer({ steps: [{ kind: 'status', status: 503 }], repeatLast: true });
  t.after(() => fault.close());
  process.env.GOOGLE_GEMINI_BASE_URL = fault.url;
  const err = await createTextInteraction('script', TEXT_REQUEST).catch((e: unknown) => e);
  assert.ok(isProviderError(err));
  assert.equal((err as ProviderError).category, 'overloaded');
  assert.equal(fault.requests.length, 2);
});

test('a timed-out paid TTS call is never retryable and is marked possibly accepted', () => {
  const timeout = Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });
  assert.equal(geminiError(timeout).category, 'timed_out');
  const paid = paidGeminiError(timeout, 'tts-model') as ProviderError;
  assert.equal(paid.category, 'timed_out');
  assert.equal(paid.retryable, false);
  assert.equal(paid.possiblyAccepted, true);
});
