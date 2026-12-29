import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CREDENTIALS } from '../../src/types/admin';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Match the service's Node entry point. The tsx CLI may kill its child after
// a short signal-relay deadline, before a busy renderer can drain its lease.
// Resolve from this file because the test process runs in a scratch directory.
const TSX_LOADER = import.meta.resolve('tsx');

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** A cancellable delay: the caller clears it once a race is decided so no timer keeps the test process alive. */
function delay<T>(ms: number, value: T): { promise: Promise<T>; clear: () => void } {
  let handle: NodeJS.Timeout | undefined;
  const promise = new Promise<T>((resolve) => {
    handle = setTimeout(() => resolve(value), ms);
    handle.unref();
  });
  return { promise, clear: () => clearTimeout(handle) };
}

export interface StudioProcessOptions {
  /** Scratch database URL. The helper refuses anything that is not a mustangmation_test_* / e2e database. */
  dbUrl: string;
  dataDir: string;
  /** Overrides applied last. A value of undefined deletes the variable. */
  env?: Record<string, string | undefined>;
}

export interface StudioProcess {
  base: string;
  pid: number;
  kill(signal: NodeJS.Signals): void;
  output(): string;
  exit: Promise<number | null>;
  stop(): Promise<void>;
}

function assertScratchDb(url: string): void {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!/^mustangmation_(test|e2e)_/.test(name)) throw new Error(`Refusing to start a studio process against "${name}".`);
}

export function productionEnv(opts: StudioProcessOptions, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const credential of Object.values(CREDENTIALS)) env[credential.env] = '';
  for (const key of Object.keys(env)) if (key.startsWith('STUDIO_ADMIN_') || key.startsWith('OIDC_')) delete env[key];
  Object.assign(env, {
    NODE_ENV: 'production',
    PORT: String(port),
    STUDIO_BIND_HOST: '127.0.0.1',
    DATA_DIR: opts.dataDir,
    DATABASE_URL: opts.dbUrl,
    DATABASE_MIGRATION_URL: '',
    WORKSPACE_BACKUP_INTERVAL_SECONDS: '0',
    STUDIO_ORIGIN: '',
    STUDIO_SECURE_COOKIES: 'false',
    STUDIO_DEV_PROXY_AUTH: '',
    STUDIO_TRUST_PROXY: '',
    STUDIO_SETTINGS_KEY: randomBytes(32).toString('hex'),
    LOG_LEVEL: 'warn',
  });
  for (const [key, value] of Object.entries(opts.env ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

async function spawnStudio(opts: StudioProcessOptions): Promise<{ proc: StudioProcess; child: ChildProcessWithoutNullStreams }> {
  assertScratchDb(opts.dbUrl);
  const port = await freePort();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-proc-'));
  let out = '';
  const child = spawn(process.execPath, ['--import', TSX_LOADER, path.join(ROOT, 'server.ts')], { cwd: scratch, env: productionEnv(opts, port), stdio: 'pipe', detached: true });
  child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
  const exit = new Promise<number | null>((resolve) => child.once('exit', (code) => {
    fs.rmSync(scratch, { recursive: true, force: true });
    resolve(code);
  }));
  const proc: StudioProcess = {
    base: `http://127.0.0.1:${port}`,
    pid: child.pid ?? -1,
    // Include render subprocesses when simulating a full process-group failure.
    kill: (signal) => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
    },
    output: () => out,
    exit,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const grace = delay(10_000, undefined);
      try {
        await Promise.race([exit, grace.promise]);
      } finally {
        grace.clear();
      }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
      // Wait for the isolated process group, including any remaining renderer children.
      if (!(await groupGone(child.pid, 10_000))) {
        try { process.kill(-(child.pid as number), 'SIGKILL'); } catch { /* already gone */ }
        await groupGone(child.pid, 5_000);
      }
    },
  };
  return { proc, child };
}

async function groupGone(pid: number | undefined, timeoutMs: number): Promise<boolean> {
  if (pid === undefined) return true;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Starts server.ts in production mode and resolves once /api/health is 200; rejects with the output tail if it exits first. */
export async function startStudioProcess(opts: StudioProcessOptions, timeoutMs = 90_000): Promise<StudioProcess> {
  const { proc, child } = await spawnStudio(opts);
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`studio process exited early (${child.exitCode}): ${proc.output().slice(-2000)}`);
      try {
        const res = await fetch(`${proc.base}/api/health`);
        if (res.status === 200) return proc;
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`studio process did not become healthy: ${proc.output().slice(-2000)}`);
  } catch (err) {
    await proc.stop();
    throw err;
  }
}

/** Starts server.ts and resolves with the exit code and output when it refuses to boot. Rejects if it becomes healthy. */
export async function expectRefusal(opts: StudioProcessOptions, timeoutMs = 60_000): Promise<{ code: number | null; output: string }> {
  const { proc } = await spawnStudio(opts);
  const timer = delay(timeoutMs, 'timeout' as const);
  let result: number | null | 'timeout';
  try {
    result = await Promise.race([proc.exit, timer.promise]);
  } finally {
    timer.clear();
  }
  if (result === 'timeout') {
    await proc.stop();
    throw new Error(`expected a boot refusal but the process kept running: ${proc.output().slice(-2000)}`);
  }
  return { code: result, output: proc.output() };
}

/** Polls `fn` until it returns a truthy value or the timeout elapses. */
export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs: number, intervalMs = 250): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Process command lines that reference `dir` (an FFmpeg still working on files there). No shell: argument array, filtered in JS. */
export function ffmpegProcessesUnder(dir: string): string[] {
  const out = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return out.split('\n').filter((line) => line.includes(dir));
}
