import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import { isValidLlmModelId, type ProviderModelCheck } from '../src/types/admin';
import { getLogger } from './logger';
import { logProviderCall } from './providerLog';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_STDOUT_BYTES = 5 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const DEFAULT_GENERATION_TIMEOUT_MS = 120_000;
const DEFAULT_CHECK_TIMEOUT_MS = 45_000;

export interface ClaudeCliAvailability {
  available: boolean;
  localAllowed: boolean;
  version?: string;
}

export interface ClaudeCliExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnErrorCode?: string;
}

export type ClaudeCliExecutor = (params: {
  args: string[];
  stdin: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}) => Promise<ClaudeCliExecResult>;

export type ClaudeCliErrorFactory = (
  statusCode: number,
  message: string,
  detail?: { category: 'overloaded' | 'no_quota' | 'rate_limited' | 'model_unavailable' | 'rejected' | 'timed_out' | 'failed'; retryable: boolean },
) => Error;

/**
 * Claude Code Pro/Max consumer subscriptions are restricted to personal single-operator local use.
 * Refuse CLI execution whenever STUDIO_ORIGIN points to a non-local (shared/remote) host.
 */
export function isLocalSingleOperatorRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  const origin = env.STUDIO_ORIGIN?.trim();
  if (!origin) return true;
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Removes API key env vars so the `claude` CLI authenticates via the operator's local Claude Code
 * subscription login rather than silently billing an Anthropic API key.
 */
export function buildClaudeCliEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDECODE;
  return env;
}

/** Checks whether the local `claude` binary is present on PATH and allowed in this runtime. */
export async function detectClaudeCli(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ClaudeCliAvailability> {
  const localAllowed = isLocalSingleOperatorRuntime(env);
  if (!localAllowed) {
    return { available: false, localAllowed: false };
  }
  return new Promise((resolve) => {
    execFile(
      'claude',
      ['--version'],
      { shell: false, timeout: 5_000, maxBuffer: 64 * 1024, env: buildClaudeCliEnv(env) },
      (error, stdout) => {
        if (error) {
          resolve({ available: false, localAllowed: true });
          return;
        }
        const version = stdout.trim().split(/\r?\n/)[0]?.trim() || 'Claude Code';
        resolve({ available: true, localAllowed: true, version });
      },
    );
  });
}

export function buildClaudeCliArgs(params: {
  model: string;
  systemPrompt?: string;
  jsonSchema?: object;
}): string[] {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    params.model,
    '--tools',
    '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--no-chrome',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    'user',
  ];
  if (params.systemPrompt?.trim()) {
    args.push('--system-prompt', params.systemPrompt);
  }
  if (params.jsonSchema) {
    args.push('--json-schema', JSON.stringify(params.jsonSchema));
  }
  return args;
}

const defaultExecutor: ClaudeCliExecutor = ({ args, stdin, timeoutMs, env }) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn('claude', args, {
      shell: false,
      cwd: os.tmpdir(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result: ClaudeCliExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_STDOUT_BYTES) {
        stdout += chunk.slice(0, MAX_STDOUT_BYTES - stdout.length);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_STDERR_BYTES) {
        stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ exitCode: null, stdout, stderr, timedOut, spawnErrorCode: error.code });
    });

    child.on('close', (code) => {
      finish({ exitCode: code, stdout, stderr, timedOut });
    });

    child.stdin.on('error', () => {
      // Child exited before consuming stdin; close handler reports the failure.
    });
    child.stdin.end(stdin, 'utf8');
  });

interface ClaudeJsonEnvelope {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
  structured_output?: unknown;
}

function classifyCliFailure(
  detail: string,
  model: string,
): {
  status: number;
  category: 'overloaded' | 'no_quota' | 'rate_limited' | 'model_unavailable' | 'rejected' | 'timed_out' | 'failed';
  retryable: boolean;
  message: string;
} {
  if (/not logged in|please login|sign in|authentication|unauthorized|invalid.*token|oauth/i.test(detail)) {
    return {
      status: 403,
      category: 'rejected',
      retryable: false,
      message: 'Claude Code CLI is not signed in. Run `claude` in a terminal on this machine to authenticate with your Claude Pro account.',
    };
  }
  if (/overloaded|529|503|high demand/i.test(detail)) {
    return {
      status: 503,
      category: 'overloaded',
      retryable: true,
      message: 'Claude Code CLI reported temporary capacity overload. Wait a moment and try again.',
    };
  }
  if (/usage limit|rate limit|quota|too many requests|429|hit your limit|credit/i.test(detail)) {
    return {
      status: 429,
      category: 'rate_limited',
      retryable: false,
      message: 'Claude Code CLI reached your Pro usage or rate limit. Wait for the window to reset or switch to an API provider in Admin.',
    };
  }
  if (/model.*not found|invalid model|unknown model|does not exist|404/i.test(detail)) {
    return {
      status: 400,
      category: 'model_unavailable',
      retryable: false,
      message: `Claude Code CLI did not recognize model "${model}". Try "sonnet", "opus", or "haiku" in Admin.`,
    };
  }
  return {
    status: 502,
    category: 'failed',
    retryable: true,
    message: 'Claude Code CLI could not complete this request. Run `claude -p OK` in a terminal to verify local sign-in.',
  };
}

function parseClaudeEnvelope(stdout: string): ClaudeJsonEnvelope | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ClaudeJsonEnvelope;
    }
  } catch {
    // Some CLI versions emit multiple lines; try the last JSON object line.
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (!candidate.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(candidate) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as ClaudeJsonEnvelope;
        }
      } catch {
        continue;
      }
    }
  }
  return null;
}

export async function runClaudeCliPrompt(params: {
  prompt: string;
  systemPrompt?: string;
  model: string;
  jsonSchema?: object;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  executor?: ClaudeCliExecutor;
  makeError: ClaudeCliErrorFactory;
}): Promise<{ text: string; structuredOutput?: unknown }> {
  const env = params.env ?? process.env;
  if (!isLocalSingleOperatorRuntime(env)) {
    throw params.makeError(
      403,
      'Claude Code CLI is restricted to local single-operator studio runs. Choose an API-based provider in Admin for remote or shared deployments.',
      { category: 'rejected', retryable: false },
    );
  }
  if (!isValidLlmModelId(params.model)) {
    throw params.makeError(400, 'Enter a valid Claude Code model alias (e.g. sonnet, opus, haiku) or model ID.', {
      category: 'model_unavailable',
      retryable: false,
    });
  }

  const args = buildClaudeCliArgs({
    model: params.model,
    systemPrompt: params.systemPrompt,
    jsonSchema: params.jsonSchema,
  });
  const executor = params.executor ?? defaultExecutor;
  const result = await executor({
    args,
    stdin: params.prompt,
    timeoutMs: params.timeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS,
    env: buildClaudeCliEnv(env),
  });

  if (result.spawnErrorCode === 'ENOENT') {
    throw params.makeError(
      503,
      'Claude Code CLI (`claude`) was not found on PATH. Install Claude Code on this machine and sign in, or switch to an API provider in Admin.',
      { category: 'rejected', retryable: false },
    );
  }
  if (result.timedOut) {
    throw params.makeError(
      504,
      'Claude Code CLI timed out before finishing. Try a faster model like "sonnet" or "haiku", or try again.',
      { category: 'timed_out', retryable: true },
    );
  }

  const envelope = parseClaudeEnvelope(result.stdout);
  if (result.exitCode !== 0 || envelope?.is_error) {
    const rawDetail = [
      typeof envelope?.result === 'string' ? envelope.result : '',
      result.stderr,
      result.stdout.slice(0, 500),
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 2_000);
    getLogger().warn(
      { exitCode: result.exitCode, model: params.model, subtype: envelope?.subtype },
      'claude cli invocation failed',
    );
    const classified = classifyCliFailure(rawDetail, params.model);
    throw params.makeError(classified.status, classified.message, {
      category: classified.category,
      retryable: classified.retryable,
    });
  }

  if (envelope) {
    if (envelope.structured_output !== undefined && envelope.structured_output !== null) {
      return {
        text: JSON.stringify(envelope.structured_output),
        structuredOutput: envelope.structured_output,
      };
    }
    if (typeof envelope.result === 'string') {
      return { text: envelope.result };
    }
  }
  return { text: result.stdout.trim() };
}

/** Sends a minimal one-word prompt through the local `claude` CLI to verify Pro login, model, and quota. */
export async function checkClaudeCliModel(
  model: string,
  makeError: ClaudeCliErrorFactory,
  executor?: ClaudeCliExecutor,
): Promise<ProviderModelCheck> {
  if (!isValidLlmModelId(model)) {
    throw makeError(400, 'Enter a valid Claude Code model alias (sonnet, opus, haiku) or model ID.');
  }
  const started = Date.now();
  const logCheck = (category: Parameters<typeof logProviderCall>[0]['category']) =>
    logProviderCall({ provider: 'claude-cli', operation: 'model_check', model, category, latencyMs: Date.now() - started });

  try {
    const answer = await runClaudeCliPrompt({
      model,
      systemPrompt: 'Reply concisely.',
      prompt: 'Reply with the single word OK.',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      executor,
      makeError,
    });
    if (!answer.text.trim()) {
      logCheck('failed');
      return { model, ok: false, latencyMs: Date.now() - started, message: 'Claude Code CLI responded without text.' };
    }
    logCheck('ok');
    return { model, ok: true, latencyMs: Date.now() - started, message: 'Responded via local Claude Code CLI.' };
  } catch (error) {
    const err = error as Error & { category?: Parameters<typeof logProviderCall>[0]['category'] };
    logCheck(err.category ?? 'failed');
    return {
      model,
      ok: false,
      latencyMs: Date.now() - started,
      message: err.message || 'Claude Code CLI check failed.',
    };
  }
}
