import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { CREDENTIALS } from '../src/types/admin';
import { hashPassword } from './auth/passwords';
import { createUser } from './auth/users';
import { createDatabaseNamed, databaseUrlFor, dropTestDatabase, newTestDatabaseName } from './db/testDb';
import { TEST_DB_NAME_RE } from './db/testNames';
import { freePort } from './testSupport/studioProcess';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_PREFIX = 'mustangmation-scratch-';
const PRODUCTION_PORT = 3100;

export interface ScratchState {
  label: string;
  pid: number;
  port: number;
  mode: 'production' | 'development';
  dbName: string;
  dataDir: string;
  logFile: string;
  adminEmail: string;
  startedAt: string;
  createdAt: string;
  geminiBaseUrl: string | null;
}

export function assertScratchPort(port: number): void {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Refusing port ${port}: scratch instances use unprivileged ports.`);
  if (port === PRODUCTION_PORT) throw new Error('Refusing port 3100: that is the production studio.');
}

export function assertScratchDbName(name: string): void {
  if (!TEST_DB_NAME_RE.test(name)) throw new Error(`Refusing database "${name}": scratch instances use mustangmation_test_* / mustangmation_e2e_* only.`);
}

/** A base-URL override is only for the loopback fault server; the real key must never be sent to it or to any other host. */
export function assertGeminiBaseUrlAllowed(opts: { geminiBaseUrl?: string; keyEnvFile?: string }): void {
  if (!opts.geminiBaseUrl) return;
  if (opts.keyEnvFile) throw new Error('--gemini-base-url (fault drill) cannot be combined with --key-env-file.');
  let host: string;
  try {
    host = new URL(opts.geminiBaseUrl).hostname;
  } catch {
    throw new Error('The Gemini base URL override is not a valid URL.');
  }
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') {
    throw new Error('The Gemini base URL override must be loopback (127.0.0.1, localhost or ::1).');
  }
}

export function assertScratchLabel(label: string): void {
  if (!/^[a-z0-9-]{1,32}$/.test(label)) throw new Error('Label must be 1-32 characters of a-z, 0-9 and "-".');
}

export function scratchStateDir(label: string): string {
  assertScratchLabel(label);
  return path.join(os.tmpdir(), `${STATE_PREFIX}${label}`);
}

function isUnderScratchRoot(dir: string): boolean {
  const resolved = path.resolve(dir);
  return path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith(STATE_PREFIX);
}

function isInsideScratchRoot(dir: string): boolean {
  const resolved = path.resolve(dir);
  const root = path.resolve(os.tmpdir());
  const rel = path.relative(root, resolved);
  return !rel.startsWith('..') && !path.isAbsolute(rel) && path.basename(rel.split(path.sep)[0] ?? '').startsWith(STATE_PREFIX);
}

/** Checked against /proc/<pid>/environ before any signal: the process must be the one this tool started. */
export function assertSafeStopTarget(target: { pid: number; environ: string; state: Pick<ScratchState, 'port' | 'dataDir'> }): void {
  const { pid, environ, state } = target;
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`Refusing to signal PID ${pid}.`);
  assertScratchPort(state.port);
  if (!isInsideScratchRoot(state.dataDir)) throw new Error('Refusing to stop: the recorded data directory is not a scratch directory.');
  const entries = new Set(environ.split('\0').filter(Boolean));
  if (!entries.has(`PORT=${state.port}`)) throw new Error(`Refusing to stop PID ${pid}: its PORT does not match the recorded port ${state.port}.`);
  if (!entries.has(`DATA_DIR=${state.dataDir}`)) throw new Error(`Refusing to stop PID ${pid}: its DATA_DIR does not match the recorded data directory.`);
}

/** Reads only GEMINI_API_KEY from a dotenv-style file; no other line is returned or kept. */
export function readKeyEnvFile(text: string): string {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?GEMINI_API_KEY\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value) return value;
  }
  throw new Error('GEMINI_API_KEY was not found in the key file.');
}

export function dbAgeHours(dbName: string, now: number = Date.now()): number {
  const match = TEST_DB_NAME_RE.exec(dbName);
  if (!match) throw new Error(`"${dbName}" is not a scratch database name.`);
  return (now / 1000 - Number(match[2])) / 3600;
}

const statePath = (label: string) => path.join(scratchStateDir(label), 'state.json');

/** The state directory is predictable under /tmp; trust it only when it is a real directory we own with no group/other access. */
export function assertOwnedStateDir(dir: string): void {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const uid = process.getuid?.();
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Refusing ${dir}: not a plain directory.`);
  if (uid !== undefined && st.uid !== uid) throw new Error(`Refusing ${dir}: owned by uid ${st.uid}, not ${uid}.`);
  if ((st.mode & 0o077) !== 0) throw new Error(`Refusing ${dir}: mode ${(st.mode & 0o777).toString(8)} allows group or other access.`);
}

export function readScratchState(label: string): ScratchState | null {
  assertOwnedStateDir(scratchStateDir(label));
  try {
    return JSON.parse(fs.readFileSync(statePath(label), 'utf8')) as ScratchState;
  } catch {
    return null;
  }
}

function writeSecret(file: string, content: string): void {
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const ROUTING = {
  gemini: { script: 'gemini', storyboard: 'gemini', publishing: 'gemini', voiceover: 'gemini', captions: 'studio', sceneClips: 'one-pass' },
  studio: { voiceover: 'studio', captions: 'studio', sceneClips: 'one-pass' },
} as const;

async function seedScratch(dbName: string, adminEmail: string, passwordFile: string, routing: keyof typeof ROUTING | undefined): Promise<void> {
  const sql = postgres(databaseUrlFor(dbName), { max: 1, onnotice: () => {} });
  try {
    const password = randomBytes(18).toString('base64url');
    await createUser(sql, {
      email: adminEmail, displayName: 'Scratch Admin', role: 'admin', status: 'active', passwordHash: await hashPassword(password),
    });
    writeSecret(passwordFile, `${password}\n`);
    await applyRouting(sql, routing);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function applyRouting(sql: postgres.Sql, routing: keyof typeof ROUTING | undefined): Promise<void> {
  if (!routing) return;
  const value = { routing: ROUTING[routing] };
  await sql`
    insert into studio.admin_settings (id, value) values (1, ${sql.json(value as never)})
    on conflict (id) do update set value = studio.admin_settings.value || ${sql.json(value as never)}, version = studio.admin_settings.version + 1, updated_at = now()`;
}

function childEnv(opts: {
  mode: 'production' | 'development'; port: number; dataDir: string; dbName: string; settingsKey: string;
  geminiKey: string; geminiBaseUrl: string | null;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const credential of Object.values(CREDENTIALS)) env[credential.env] = '';
  for (const key of Object.keys(env)) if (key.startsWith('STUDIO_ADMIN_') || key.startsWith('OIDC_')) delete env[key];
  for (const key of ['GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL']) env[key] = '';
  Object.assign(env, {
    NODE_ENV: opts.mode,
    PORT: String(opts.port),
    STUDIO_BIND_HOST: '127.0.0.1',
    DATA_DIR: opts.dataDir,
    DATABASE_URL: databaseUrlFor(opts.dbName),
    DATABASE_MIGRATION_URL: '',
    STUDIO_SETTINGS_KEY: opts.settingsKey,
    WORKSPACE_BACKUP_INTERVAL_SECONDS: '0',
    STUDIO_ORIGIN: '',
    STUDIO_SECURE_COOKIES: 'false',
    STUDIO_TRUST_PROXY: '',
    STUDIO_DEV_PROXY_AUTH: '',
    LOG_LEVEL: 'info',
    // The scratch instance must never read the repo .env.
    DOTENV_CONFIG_PATH: '/dev/null',
    GEMINI_API_KEY: opts.geminiKey,
  });
  if (opts.geminiBaseUrl) {
    env.GOOGLE_GEMINI_BASE_URL = opts.geminiBaseUrl;
    env.JOB_RETRY_BASE_MS = '1000';
  }
  return env;
}

async function waitHealthy(port: number, pid: number, logFile: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n') : '(no log)';
  throw new Error(`Scratch studio did not become healthy. Last log lines:\n${tail}`);
}

export interface StartScratchOptions {
  label: string;
  mode?: 'production' | 'development';
  keyEnvFile?: string;
  geminiBaseUrl?: string;
  routing?: keyof typeof ROUTING;
  reuse?: boolean;
}

export async function startScratch(opts: StartScratchOptions): Promise<ScratchState> {
  const mode = opts.mode ?? 'production';
  const stateDir = scratchStateDir(opts.label);
  assertGeminiBaseUrlAllowed(opts);
  if (opts.geminiBaseUrl && mode === 'production') {
    throw new Error('The studio refuses GOOGLE_GEMINI_BASE_URL in production; use --mode development.');
  }
  if (mode === 'production' && !fs.existsSync(path.join(ROOT, 'dist/index.html'))) throw new Error('Run npm run build first.');

  const previous = readScratchState(opts.label);
  if (previous && isAlive(previous.pid)) throw new Error(`Scratch instance "${opts.label}" is already running (PID ${previous.pid}). Stop it first.`);
  if (opts.reuse && !previous) throw new Error(`No scratch state for "${opts.label}" to reuse.`);
  if (!opts.reuse && previous) throw new Error(`Scratch state for "${opts.label}" exists. Use --reuse or stop it first.`);

  const dataDir = path.join(stateDir, 'data');
  const keyFile = path.join(stateDir, 'settings.key');
  const passwordFile = path.join(stateDir, 'admin-password.txt');
  const logFile = path.join(stateDir, 'server.log');
  const adminEmail = `scratch-${opts.label}@example.test`;
  let dbName: string;
  let createdAt: string;
  // Only what THIS start created is removed on failure, so a reused instance and its data are never touched.
  let createdDb = false;
  let createdDir = false;
  try {
    if (previous) {
      dbName = previous.dbName;
      createdAt = previous.createdAt;
      assertScratchDbName(dbName);
    } else {
      fs.mkdirSync(stateDir, { mode: 0o700 });
      createdDir = true;
      fs.chmodSync(stateDir, 0o700);
      fs.mkdirSync(dataDir, { mode: 0o700, recursive: true });
      dbName = newTestDatabaseName('e2e');
      assertScratchDbName(dbName);
      await createDatabaseNamed(dbName, { migrate: true });
      createdDb = true;
      createdAt = new Date().toISOString();
      writeSecret(keyFile, `${randomBytes(32).toString('hex')}\n`);
      await seedScratch(dbName, adminEmail, passwordFile, opts.routing);
    }
    if (previous && mode === 'production') {
      // A development run seeded admin@localhost; production refuses to start while any dev-seeded account is active.
      const sql = postgres(databaseUrlFor(dbName), { max: 1, onnotice: () => {} });
      try {
        await sql`update studio.users set status = 'disabled', disabled_at = now() where dev_seeded and status = 'active'`;
      } finally {
        await sql.end({ timeout: 5 });
      }
    }
    const settingsKey = fs.readFileSync(keyFile, 'utf8').trim();
    const geminiKey = opts.keyEnvFile
      ? readKeyEnvFile(fs.readFileSync(opts.keyEnvFile, 'utf8'))
      : opts.geminiBaseUrl ? 'drill-fault-key-not-real' : '';
    const port = await freePort();
    assertScratchPort(port);
    const fd = fs.openSync(logFile, 'a', 0o600);
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: ROOT,
      env: childEnv({ mode, port, dataDir, dbName, settingsKey, geminiKey, geminiBaseUrl: opts.geminiBaseUrl ?? null }),
      stdio: ['ignore', fd, fd],
      detached: true,
    });
    child.unref();
    fs.closeSync(fd);
    const pid = child.pid ?? -1;
    const state: ScratchState = {
      label: opts.label, pid, port, mode, dbName, dataDir, logFile, adminEmail,
      startedAt: new Date().toISOString(), createdAt, geminiBaseUrl: opts.geminiBaseUrl ?? null,
    };
    writeSecret(statePath(opts.label), JSON.stringify(state, null, 2));
    try {
      await waitHealthy(port, pid, logFile);
    } catch (err) {
      await signalGroup(pid, state);
      throw err;
    }
    return state;
  } catch (err) {
    // Direct cleanup: state.json may not exist yet, so stopScratch cannot be relied on here.
    if (createdDb) await dropTestDatabase(dbName!).catch(() => undefined);
    if (createdDir && isUnderScratchRoot(stateDir)) fs.rmSync(stateDir, { recursive: true, force: true });
    throw err;
  }
}

async function groupGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function signalGroup(pid: number, state: ScratchState): Promise<void> {
  if (!isAlive(pid)) return;
  let environ = '';
  try {
    environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
  } catch {
    // Process vanished between the liveness check and the read.
    return;
  }
  assertSafeStopTarget({ pid, environ, state });
  try { process.kill(-pid, 'SIGTERM'); } catch { process.kill(pid, 'SIGTERM'); }
  if (!(await groupGone(pid, 10_000))) {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    await groupGone(pid, 5_000);
  }
}

export async function stopScratch(label: string, opts: { keepData?: boolean } = {}): Promise<void> {
  const state = readScratchState(label);
  if (!state) throw new Error(`No scratch state for "${label}".`);
  await signalGroup(state.pid, state);
  if (opts.keepData) return;
  assertScratchDbName(state.dbName);
  await dropTestDatabase(state.dbName);
  const dir = scratchStateDir(label);
  if (isUnderScratchRoot(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

export function scratchStatus(label: string): { state: ScratchState; alive: boolean; dbAgeHours: number; warning: string | null } | null {
  const state = readScratchState(label);
  if (!state) return null;
  const age = dbAgeHours(state.dbName);
  return {
    state,
    alive: isAlive(state.pid),
    dbAgeHours: age,
    warning: age > 5
      ? 'WARNING: npm run test:e2e drops mustangmation_e2e_* databases older than 6 h. Do not run Playwright on this host while this instance is in use.'
      : null,
  };
}
