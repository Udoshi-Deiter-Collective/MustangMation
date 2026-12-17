import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getAdminSettings,
  getProductionSettings,
  resolveClaudeCliModel,
  updateClaudeCliModel,
  updateProductionSettings,
} from './adminSettings';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import {
  buildClaudeCliArgs,
  buildClaudeCliEnv,
  isLocalSingleOperatorRuntime,
  runClaudeCliPrompt,
  type ClaudeCliExecutor,
} from './claudeCli';
import { checkServiceConnectivity } from './connectivityChecker';
import { checkClaudeCliModel, createTextInteraction, providerError } from './providerClient';

test('isLocalSingleOperatorRuntime permits only unset or loopback STUDIO_ORIGIN', () => {
  assert.equal(isLocalSingleOperatorRuntime({}), true);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: '' }), true);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: 'http://localhost:3000' }), true);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: 'http://127.0.0.1:4100' }), true);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: 'http://[::1]:3000' }), true);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: 'https://studio.example.net' }), false);
  assert.equal(isLocalSingleOperatorRuntime({ STUDIO_ORIGIN: 'not a url' }), false);
});

test('buildClaudeCliEnv strips Anthropic API keys and nested session markers', () => {
  const cleaned = buildClaudeCliEnv({
    PATH: '/usr/bin',
    HOME: '/home/operator',
    ANTHROPIC_API_KEY: 'sk-ant-should-be-removed',
    ANTHROPIC_AUTH_TOKEN: 'oauth-token-should-be-removed',
    CLAUDECODE: '1',
  });
  assert.equal(cleaned.PATH, '/usr/bin');
  assert.equal(cleaned.HOME, '/home/operator');
  assert.equal(cleaned.ANTHROPIC_API_KEY, undefined);
  assert.equal(cleaned.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(cleaned.CLAUDECODE, undefined);
});

test('buildClaudeCliArgs builds shell-free headless print flags with schema and system prompt', () => {
  const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] };
  const args = buildClaudeCliArgs({
    model: 'sonnet',
    systemPrompt: 'Return JSON only.',
    jsonSchema: schema,
  });
  assert.equal(args[0], '-p');
  assert.ok(args.includes('--output-format'));
  assert.equal(args[args.indexOf('--output-format') + 1], 'json');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(args.includes('--no-chrome'));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'Return JSON only.');
  assert.equal(args[args.indexOf('--json-schema') + 1], JSON.stringify(schema));
});

test('runClaudeCliPrompt extracts structured_output, falls back to result, and classifies errors safely', async () => {
  const structuredExecutor: ClaudeCliExecutor = async ({ env, stdin }) => {
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(stdin, 'Write a script');
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        structured_output: { title: 'Structured Answer' },
      }),
      stderr: '',
      timedOut: false,
    };
  };

  const structured = await runClaudeCliPrompt({
    model: 'sonnet',
    prompt: 'Write a script',
    env: { ANTHROPIC_API_KEY: 'sk-ant-leak-test' },
    executor: structuredExecutor,
    makeError: providerError,
  });
  assert.deepEqual(JSON.parse(structured.text), { title: 'Structured Answer' });

  const multilineResultExecutor: ClaudeCliExecutor = async () => ({
    exitCode: 0,
    stdout: 'diagnostic line\n' + JSON.stringify({ type: 'result', is_error: false, result: 'OK' }),
    stderr: '',
    timedOut: false,
  });
  const plain = await runClaudeCliPrompt({
    model: 'haiku',
    prompt: 'Say OK',
    env: {},
    executor: multilineResultExecutor,
    makeError: providerError,
  });
  assert.equal(plain.text, 'OK');

  // Remote STUDIO_ORIGIN is blocked without invoking the CLI
  let called = false;
  await assert.rejects(
    runClaudeCliPrompt({
      model: 'sonnet',
      prompt: 'hi',
      env: { STUDIO_ORIGIN: 'https://studio.example.net' },
      executor: async () => {
        called = true;
        return { exitCode: 0, stdout: '{}', stderr: '', timedOut: false };
      },
      makeError: providerError,
    }),
    (err: Error & { statusCode?: number }) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /local single-operator/i);
      return true;
    },
  );
  assert.equal(called, false);

  // Invalid model ID rejected before execution
  await assert.rejects(
    runClaudeCliPrompt({
      model: '../etc/passwd',
      prompt: 'hi',
      env: {},
      executor: structuredExecutor,
      makeError: providerError,
    }),
    (err: Error & { statusCode?: number }) => err.statusCode === 400,
  );

  // Error classification without leaking raw stderr details
  const errorCases: Array<{
    name: string;
    execResult: Awaited<ReturnType<ClaudeCliExecutor>>;
    expectedStatus: number;
    expectedPattern: RegExp;
  }> = [
    {
      name: 'ENOENT',
      execResult: { exitCode: null, stdout: '', stderr: 'SECRET-PATH', timedOut: false, spawnErrorCode: 'ENOENT' },
      expectedStatus: 503,
      expectedPattern: /not found on PATH/i,
    },
    {
      name: 'timeout',
      execResult: { exitCode: null, stdout: '', stderr: 'SECRET-TIMEOUT', timedOut: true },
      expectedStatus: 504,
      expectedPattern: /timed out/i,
    },
    {
      name: 'not logged in',
      execResult: { exitCode: 1, stdout: '', stderr: 'SECRET-TOKEN Not logged in, please login', timedOut: false },
      expectedStatus: 403,
      expectedPattern: /not signed in/i,
    },
    {
      name: 'pro usage limit',
      execResult: { exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'SECRET-ACCT You have hit your limit' }), stderr: '', timedOut: false },
      expectedStatus: 429,
      expectedPattern: /Pro usage or rate limit/i,
    },
    {
      name: 'overloaded',
      execResult: { exitCode: 1, stdout: '', stderr: 'SECRET-529 API overloaded', timedOut: false },
      expectedStatus: 503,
      expectedPattern: /capacity overload/i,
    },
    {
      name: 'unknown model',
      execResult: { exitCode: 1, stdout: '', stderr: 'SECRET-MODEL invalid model foo', timedOut: false },
      expectedStatus: 400,
      expectedPattern: /did not recognize model/i,
    },
  ];

  for (const tc of errorCases) {
    await assert.rejects(
      runClaudeCliPrompt({
        model: 'sonnet',
        prompt: 'hi',
        env: {},
        executor: async () => tc.execResult,
        makeError: providerError,
      }),
      (err: Error & { statusCode?: number }) => {
        assert.equal(err.statusCode, tc.expectedStatus, tc.name);
        assert.match(err.message, tc.expectedPattern, tc.name);
        assert.ok(!err.message.includes('SECRET-'), `must not leak raw stderr for ${tc.name}`);
        return true;
      },
    );
  }
});

test('claude-cli routes in Admin settings, checks models, runs createTextInteraction without API key, and honors STUDIO_ORIGIN in connectivity check', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-claude-cli-'));
  const envKeys = ['DATA_DIR', 'CLAUDE_CLI_MODEL', 'STUDIO_ORIGIN', 'ANTHROPIC_API_KEY'] as const;
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  for (const k of envKeys) delete process.env[k];
  process.env.DATA_DIR = directory;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-must-not-pass-to-cli';
  const { db } = await useAdminSettingsTestDatabase(context);

  context.after(() => {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(directory, { recursive: true, force: true });
  });

  // Model precedence: default -> env -> saved
  assert.deepEqual(resolveClaudeCliModel(), { saved: '', effective: 'sonnet', source: 'default' });
  process.env.CLAUDE_CLI_MODEL = 'opus';
  assert.deepEqual(resolveClaudeCliModel(), { saved: '', effective: 'opus', source: 'environment' });
  assert.equal(await updateClaudeCliModel('../bad'), false);
  assert.equal(await updateClaudeCliModel('haiku'), true);
  assert.deepEqual(resolveClaudeCliModel(), { saved: 'haiku', effective: 'haiku', source: 'saved' });
  assert.equal(getAdminSettings().claudeCliModel.effective, 'haiku');
  // Clearing removes the key (falls back to env), not a stored empty value.
  assert.equal(await updateClaudeCliModel(''), true);
  assert.deepEqual(resolveClaudeCliModel(), { saved: '', effective: 'opus', source: 'environment' });
  const [cleared] = await db.sql<{ has: boolean }[]>`select value ? 'claudeCliModel' as has from studio.admin_settings`;
  assert.equal(cleared.has, false);
  assert.equal(await updateClaudeCliModel('haiku'), true);

  // Route script stage to claude-cli via updateProductionSettings (updating model to sonnet at same time)
  const base = getProductionSettings();
  assert.equal(
    await updateProductionSettings(
      { ...base.routing, script: 'claude-cli' },
      base.elevenLabsVoiceId,
      undefined,
      undefined,
      undefined,
      'sonnet',
    ),
    true,
  );
  assert.equal(getProductionSettings().routing.script, 'claude-cli');
  assert.equal(resolveClaudeCliModel().effective, 'sonnet');

  // createTextInteraction executes claude-cli without needing any API key and validates schema
  let capturedArgs: string[] = [];
  let capturedEnv: NodeJS.ProcessEnv = {};
  const mockExecutor: ClaudeCliExecutor = async ({ args, env }) => {
    capturedArgs = args;
    capturedEnv = env;
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        type: 'result',
        is_error: false,
        structured_output: { title: 'Zero-API Claude CLI Script' },
      }),
      stderr: '',
      timedOut: false,
    };
  };

  const result = await createTextInteraction(
    'script',
    {
      model: 'gemini-4-carbon',
      input: 'Generate script JSON',
      system_instruction: 'Be concise',
      store: false,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      },
    },
    { claudeCliExecutor: mockExecutor },
  );
  assert.deepEqual(JSON.parse(result.output_text), { title: 'Zero-API Claude CLI Script' });
  assert.equal(capturedEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(capturedArgs[capturedArgs.indexOf('--model') + 1], 'sonnet');
  assert.ok(capturedArgs.includes('--json-schema'));

  // checkClaudeCliModel works cleanly
  const okCheck = await checkClaudeCliModel('sonnet', async () => ({
    exitCode: 0,
    stdout: JSON.stringify({ type: 'result', is_error: false, result: 'OK' }),
    stderr: '',
    timedOut: false,
  }));
  assert.equal(okCheck.ok, true);
  assert.equal(okCheck.model, 'sonnet');

  const failCheck = await checkClaudeCliModel('sonnet', async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'Not logged in',
    timedOut: false,
  }));
  assert.equal(failCheck.ok, false);
  assert.match(failCheck.message, /not signed in/i);

  // Connectivity checker respects non-local STUDIO_ORIGIN gate
  process.env.STUDIO_ORIGIN = 'https://studio.example.net';
  const blocked = await checkServiceConnectivity('claude-cli');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'error');
  assert.match(blocked.message, /local single-operator/i);
});
