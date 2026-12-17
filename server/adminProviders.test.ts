import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import {
  getAdminSettings,
  getCredential,
  getProductionSettings,
  resolveProviderModel,
  updateCredential,
  updateProductionSettings,
  updateProviderModel,
} from './adminSettings';
import {
  checkGeminiModel,
  checkProviderModel,
  createTextInteraction,
  elevenLabsVoiceover,
  listProviderModels,
  providerFetch,
  transcribeCaptions,
} from './providerClient';
import { getSceneClip, startSceneClip } from './sceneClips';

test('settings isolate encrypted credentials and route text, voice, captions and clips', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-admin-test-'));
  const savedEnv = process.env.DATA_DIR;
  process.env.DATA_DIR = directory;
  const { db } = await useAdminSettingsTestDatabase(context);
  try {
    const values = {
      openai: 'test-openai-credential',
      elevenlabs: 'test-elevenlabs-credential',
      deepgram: 'test-deepgram-credential',
      runway: 'test-runway-credential',
    } as const;
    for (const [name, value] of Object.entries(values)) await updateCredential(name as keyof typeof values, value);
    assert.equal(getCredential('openai'), values.openai);
    assert.equal(getAdminSettings().credentials.openai, 'saved');
    const stored = await db.sql<{ ciphertext: string }[]>`select ciphertext from studio.admin_credentials`;
    assert.equal(stored.length, Object.keys(values).length);
    for (const row of stored) for (const value of Object.values(values)) assert.ok(!row.ciphertext.includes(value));
    assert.ok(!JSON.stringify(await db.sql`select value from studio.admin_settings`).includes(values.openai));
    // A second process (e.g. MCP stdio) sees the credential after its own load.
    resetAdminSettingsCacheForTests();
    const other = postgres(db.url, { max: 1, onnotice: () => {} });
    try {
      await initAdminSettings(other, { refreshMs: 0 });
      assert.equal(getCredential('openai'), values.openai);
    } finally {
      resetAdminSettingsCacheForTests();
      await other.end({ timeout: 5 });
    }
    await initAdminSettings(db.sql, { refreshMs: 0 });
    assert.equal(statSync(path.join(directory, 'admin-settings.key')).mode & 0o777, 0o600);
    const original = getProductionSettings();
    assert.equal(await updateProductionSettings({ ...original.routing, voiceover: 'runway' }, original.elevenLabsVoiceId), false);
    assert.equal(await updateProductionSettings({
      ...original.routing, script: 'openai', voiceover: 'elevenlabs', captions: 'deepgram', sceneClips: 'veo',
    }, original.elevenLabsVoiceId), true);

    const taskId = '11000000-0000-4000-8000-000000000001';
    context.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (url === 'https://api.openai.com/v1/chat/completions') {
        assert.equal(headers.get('authorization'), 'Bearer ' + values.openai);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.response_format.type, 'json_object');
        return Response.json({ choices: [{ message: { content: '{"title":"Example"}' } }] });
      }
      if (url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
        assert.equal(headers.get('xi-api-key'), values.elevenlabs);
        return new Response(new Uint8Array([10, 5]));
      }
      if (url.startsWith('https://api.deepgram.com/v1/listen')) {
        assert.equal(headers.get('authorization'), 'Token ' + values.deepgram);
        return Response.json({ results: { channels: [{ alternatives: [{ words: [{ word: 'hey', punctuated_word: 'Hey!', start: 0.2, end: 0.4 }] }] }] } });
      }
      if (url === 'https://api.dev.runwayml.com/v1/text_to_video') {
        assert.equal(headers.get('authorization'), 'Bearer ' + values.runway);
        assert.equal(JSON.parse(String(init?.body)).model, 'veo3.1_fast');
        return Response.json({ id: taskId });
      }
      if (url === `https://api.dev.runwayml.com/v1/tasks/${taskId}`) {
        return Response.json({ status: 'SUCCEEDED', output: ['https://fixtures.cloudfront.net/test.mp4'] });
      }
      if (url === 'https://fixtures.cloudfront.net/test.mp4') {
        assert.equal(headers.get('authorization'), null);
        return new Response(new Uint8Array(Buffer.from('0000ftypmock')));
      }
      assert.fail(`Unexpected provider call to ${url}`);
    });

    const result = await createTextInteraction('script', {
      model: 'gemini-4-hydrogen', input: 'Example', system_instruction: 'Write JSON',
      store: false, generation_config: { thinking_level: 'low' },
      response_format: { type: 'text', mime_type: 'application/json', schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
    });
    assert.deepEqual(JSON.parse(result.output_text), { title: 'Example' });
    assert.equal((await elevenLabsVoiceover('Hello', original.elevenLabsVoiceId)).subarray(0, 4).toString(), 'RIFF');
    assert.deepEqual(await transcribeCaptions('deepgram', Buffer.from('fake')), [{ text: 'Hey!', start: 0.2, end: 0.4 }]);
    assert.equal((await startSceneClip('013', 1, 'A sample prompt')).status, 'pending');
    assert.equal((await getSceneClip('013', 1))?.status, 'pending');
    const clip = await getSceneClip('013', 1, true);
    assert.equal(clip?.status, 'ready');
    assert.match(clip?.downloadUrl ?? '', /\/api\/media\/download\/013\/VID_013_scene_1/);
    assert.equal((await getSceneClip('013', 1))?.status, 'ready');
    await updateCredential('openai', null);
    assert.notEqual(getCredential('openai'), values.openai);
  } finally {
    if (savedEnv === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = savedEnv;
    rmSync(directory, { force: true, recursive: true });
  }
});

test('Admin model checks make one request and report the condition without provider text', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-check-test-'));
  const saved = { dataDir: process.env.DATA_DIR, key: process.env.GEMINI_API_KEY };
  process.env.DATA_DIR = directory;
  process.env.GEMINI_API_KEY = 'test-gemini-credential';
  await useAdminSettingsTestDatabase(context);
  context.after(() => {
    for (const [name, value] of [['DATA_DIR', saved.dataDir], ['GEMINI_API_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { code: 429, message: 'RAW quota detail, limit: 0', status: 'RESOURCE_EXHAUSTED' } }), {
      status: 429, headers: { 'content-type': 'application/json' },
    });
  });
  const result = await checkGeminiModel('text', 'gemini-test-model');
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.match(result.message, /^No quota/);
  assert.ok(!result.message.includes('RAW'));
});

test('an out-of-credits provider response says to add credits instead of showing a bare HTTP status', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ error: 'You do not have enough credits to run this task.', docUrl: 'https://docs.dev.runwayml.com/api' }),
    { status: 400, headers: { 'content-type': 'application/json' } },
  ));
  await assert.rejects(providerFetch('Runway', 'https://api.dev.runwayml.com/v1/text_to_video', { method: 'POST' }), (error: Error & { statusCode?: number }) => {
    assert.equal(error.statusCode, 402);
    assert.match(error.message, /^Runway has no API credits left\. Add credits/);
    return true;
  });

  context.mock.method(globalThis, 'fetch', async () => new Response('{"error":"Internal detail"}', { status: 400 }));
  await assert.rejects(providerFetch('Runway', 'https://api.dev.runwayml.com/v1/text_to_video', {}), (error: Error & { statusCode?: number }) => {
    assert.equal(error.statusCode, 502);
    assert.ok(!error.message.includes('Internal detail'));
    return true;
  });
});

test('Anthropic, OpenRouter, and Chinese LLM providers route, resolve models, strip think tags, and check models safely', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-llm-providers-'));
  const envKeys = [
    'DATA_DIR',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL',
    'OPENROUTER_API_KEY',
    'OPENROUTER_MODEL',
    'DEEPSEEK_API_KEY',
    'DEEPSEEK_MODEL',
    'DASHSCOPE_API_KEY',
    'QWEN_MODEL',
    'MOONSHOT_API_KEY',
    'MOONSHOT_MODEL',
    'ZHIPU_API_KEY',
    'ZHIPU_MODEL',
    'MINIMAX_API_KEY',
    'MINIMAX_MODEL',
  ] as const;
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  for (const k of envKeys) delete process.env[k];
  process.env.DATA_DIR = directory;
  const { db } = await useAdminSettingsTestDatabase(context);

  context.after(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    rmSync(directory, { recursive: true, force: true });
  });

  // Model precedence: default -> environment -> saved Admin override, with validation
  assert.equal(resolveProviderModel('anthropic').effective, 'claude-sonnet-5-5');
  assert.equal(resolveProviderModel('openrouter').effective, 'anthropic/claude-sonnet-5-5');
  assert.equal(resolveProviderModel('deepseek').effective, 'deepseek-chat');
  assert.equal(resolveProviderModel('qwen').effective, 'qwen-plus');
  assert.equal(resolveProviderModel('moonshot').effective, 'kimi-k2.5');
  assert.equal(resolveProviderModel('zhipu').effective, 'glm-4.7');
  assert.equal(resolveProviderModel('minimax').effective, 'MiniMax-M4');

  process.env.DEEPSEEK_MODEL = 'deepseek-reasoner';
  assert.equal(resolveProviderModel('deepseek').source, 'environment');
  assert.equal(resolveProviderModel('deepseek').effective, 'deepseek-reasoner');

  // Validation rejects traversal & whitespace, allows OpenRouter tags and uppercase MiniMax names
  assert.equal(await updateProviderModel('openrouter', '../etc/passwd'), false);
  assert.equal(await updateProviderModel('openrouter', 'bad model name'), false);
  assert.equal(await updateProviderModel('openrouter', 'deepseek/deepseek-chat:free'), true);
  assert.equal(await updateProviderModel('minimax', 'MiniMax-M4-Highspeed'), true);
  assert.equal(resolveProviderModel('openrouter').source, 'saved');
  assert.equal(resolveProviderModel('openrouter').effective, 'deepseek/deepseek-chat:free');
  assert.equal(resolveProviderModel('minimax').effective, 'MiniMax-M4-Highspeed');

  // Store encrypted API keys
  await updateCredential('anthropic', 'sk-ant-test-key-1234');
  await updateCredential('openrouter', 'sk-or-test-key-1234');
  await updateCredential('deepseek', 'sk-ds-test-key-1234');
  await updateCredential('qwen', 'sk-qw-test-key-1234');
  await updateCredential('moonshot', 'sk-ms-test-key-1234');
  await updateCredential('zhipu', 'zp-test-key-1234');
  await updateCredential('minimax', 'mm-test-key-1234');

  const seenUrls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;

    if (url === 'https://api.anthropic.com/v1/messages') {
      assert.equal(headers.get('x-api-key'), 'sk-ant-test-key-1234');
      assert.equal(headers.get('anthropic-version'), '2023-06-01');
      assert.equal(body?.model, 'claude-sonnet-5-5');
      return Response.json({ content: [{ type: 'text', text: '```json\n{"title":"Claude Script"}\n```' }] });
    }
    if (url === 'https://openrouter.ai/api/v1/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer sk-or-test-key-1234');
      assert.equal(headers.get('x-title'), 'Mustangmation Studio');
      assert.equal(body?.model, 'deepseek/deepseek-chat:free');
      return Response.json({ choices: [{ message: { content: '{"title":"OpenRouter Storyboard"}' } }] });
    }
    if (url === 'https://api.deepseek.com/v1/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer sk-ds-test-key-1234');
      assert.equal(body?.model, 'deepseek-reasoner');
      assert.equal(body?.response_format, undefined, 'deepseek-reasoner omits json_object response_format');
      return Response.json({
        choices: [{ message: { content: '<think>reasoning chain</think>\n{"title":"DeepSeek Publish"}' } }],
      });
    }
    if (url === 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer sk-qw-test-key-1234');
      assert.equal(body?.model, 'qwen-plus');
      return Response.json({ choices: [{ message: { content: '{"title":"Qwen Script"}' } }] });
    }
    if (url === 'https://api.moonshot.ai/v1/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer sk-ms-test-key-1234');
      return Response.json({ choices: [{ message: { content: '{"title":"Kimi Script"}' } }] });
    }
    if (url === 'https://api.z.ai/api/paas/v4/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer zp-test-key-1234');
      return Response.json({ choices: [{ message: { content: '{"title":"GLM Script"}' } }] });
    }
    if (url === 'https://api.minimax.io/v1/chat/completions') {
      assert.equal(headers.get('authorization'), 'Bearer mm-test-key-1234');
      assert.equal(body?.model, 'MiniMax-M4-Highspeed');
      return Response.json({ choices: [{ message: { content: '{"title":"MiniMax Script"}' } }] });
    }
    if (url === 'https://api.anthropic.com/v1/models') {
      return Response.json({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }, { id: '../bad' }] });
    }
    assert.fail(`Unexpected URL: ${url}`);
  });

  const sampleRequest = {
    model: 'gemini-4-carbon',
    input: 'Test prompt',
    system_instruction: 'Return JSON',
    store: false,
    generation_config: { thinking_level: 'low' as const },
    response_format: {
      type: 'text' as const,
      mime_type: 'application/json',
      schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    },
  };

  // Route script=anthropic, storyboard=openrouter, publishing=deepseek
  const base = getProductionSettings();
  assert.equal(
    await updateProductionSettings(
      { ...base.routing, script: 'anthropic', storyboard: 'openrouter', publishing: 'deepseek' },
      base.elevenLabsVoiceId,
    ),
    true,
  );
  assert.deepEqual(JSON.parse((await createTextInteraction('script', sampleRequest)).output_text), { title: 'Claude Script' });
  assert.deepEqual(JSON.parse((await createTextInteraction('storyboard', sampleRequest)).output_text), { title: 'OpenRouter Storyboard' });
  assert.deepEqual(JSON.parse((await createTextInteraction('publishing', sampleRequest)).output_text), { title: 'DeepSeek Publish' });

  // Exercise Qwen, Moonshot, Zhipu, MiniMax routes
  for (const [provider, expected] of [
    ['qwen', 'Qwen Script'],
    ['moonshot', 'Kimi Script'],
    ['zhipu', 'GLM Script'],
    ['minimax', 'MiniMax Script'],
  ] as const) {
    assert.equal(await updateProductionSettings({ ...base.routing, script: provider }, base.elevenLabsVoiceId), true);
    assert.deepEqual(JSON.parse((await createTextInteraction('script', sampleRequest)).output_text), { title: expected });
  }

  // Model listing filters out unsafe IDs
  assert.deepEqual(await listProviderModels('anthropic'), ['claude-opus-5-5', 'claude-sonnet-5-5']);

  // Single-request model probe succeeds cleanly
  const okCheck = await checkProviderModel('anthropic', 'claude-sonnet-5-5');
  assert.equal(okCheck.ok, true);
  assert.equal(okCheck.model, 'claude-sonnet-5-5');
  assert.ok(seenUrls.includes('https://api.anthropic.com/v1/messages'));
});
