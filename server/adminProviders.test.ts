import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getAdminSettings, getCredential, getProductionSettings, updateCredential, updateProductionSettings } from './adminSettings';
import { checkGeminiModel, createTextInteraction, elevenLabsVoiceover, providerFetch, transcribeCaptions } from './providerClient';
import { getSceneClip, startSceneClip } from './sceneClips';

test('settings isolate encrypted credentials and route text, voice, captions and clips', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-admin-test-'));
  const savedEnv = process.env.DATA_DIR;
  process.env.DATA_DIR = directory;
  try {
    const values = {
      openai: 'test-openai-credential',
      elevenlabs: 'test-elevenlabs-credential',
      deepgram: 'test-deepgram-credential',
      runway: 'test-runway-credential',
    } as const;
    for (const [name, value] of Object.entries(values)) updateCredential(name as keyof typeof values, value);
    assert.equal(getCredential('openai'), values.openai);
    assert.equal(getAdminSettings().credentials.openai, 'saved');
    const disk = readFileSync(path.join(directory, 'admin-settings.json'), 'utf8');
    assert.ok(!disk.includes(values.openai));
    assert.equal(statSync(path.join(directory, 'admin-settings.json')).mode & 0o777, 0o600);
    assert.equal(statSync(path.join(directory, 'admin-settings.key')).mode & 0o777, 0o600);
    const original = getProductionSettings();
    assert.equal(updateProductionSettings({ ...original.routing, voiceover: 'runway' }, original.elevenLabsVoiceId), false);
    assert.equal(updateProductionSettings({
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
    updateCredential('openai', null);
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
