import { randomBytes, randomInt } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { databaseUrlFor, newTestDatabaseName } from './server/db/testDb';
import { CLAUDE_CLI_MODEL, CREDENTIALS, LLM_PROVIDERS } from './src/types/admin';

const E2E_DIR_PREFIX = 'mustangmation-e2e-';
// Longer than any real run (CI caps the job at 40 min), so a concurrent run's directory is never swept.
const STALE_E2E_DIR_MS = 6 * 60 * 60 * 1000;

/** Removes data dirs left by runs that never reached globalTeardown (SIGKILL, CI cancel). */
function sweepStaleE2eDirs(): void {
  const root = tmpdir();
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_E2E_DIR_MS;
  for (const name of entries) {
    if (!name.startsWith(E2E_DIR_PREFIX)) continue;
    const dir = path.join(root, name);
    try {
      if (statSync(dir).mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true });
    } catch {
      // Another process removed it, or it is not ours to delete; either way, leave it.
    }
  }
}

// External-target mode: run the specs against an already-running local studio (the fresh-clone second-machine
// proof). No scratch database, data dir or web server is started, and teardown does nothing.
const externalBaseUrl = process.env.E2E_BASE_URL?.trim() || null;

function assertLocalNonProductionStudio(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('E2E_BASE_URL must be a local non-production studio');
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const localHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (!localHost || port === '3100') throw new Error('E2E_BASE_URL must be a local non-production studio');
}

if (externalBaseUrl) {
  assertLocalNonProductionStudio(externalBaseUrl);
  if (!process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD) {
    throw new Error('E2E_BASE_URL needs E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD');
  }
} else {
  // Set at module load in the runner process so forked workers inherit identical values.
  process.env.E2E_PORT ??= String(randomInt(4100, 4900));
  if (!process.env.E2E_DATA_DIR) {
    sweepStaleE2eDirs();
    // Only a path: the studio creates DATA_DIR on first write, so loading the config (e.g. --list)
    // leaves nothing behind. globalTeardown removes it after a run.
    process.env.E2E_DATA_DIR = path.join(tmpdir(), `${E2E_DIR_PREFIX}${randomBytes(6).toString('hex')}`);
  }
  // One freshly migrated database per run; globalTeardown drops it, e2e-db.ts prepare sweeps stale ones.
  process.env.E2E_DATABASE_NAME ??= newTestDatabaseName('e2e');
  process.env.E2E_ADMIN_EMAIL ??= `e2e-admin-${randomBytes(4).toString('hex')}@example.test`;
  process.env.E2E_ADMIN_PASSWORD ??= randomBytes(18).toString('base64url');
  process.env.E2E_EDITOR_EMAIL ??= `e2e-editor-${randomBytes(4).toString('hex')}@example.test`;
  process.env.E2E_EDITOR_PASSWORD ??= randomBytes(18).toString('base64url');
  process.env.E2E_SETTINGS_KEY ??= randomBytes(32).toString('hex');
}

// Read by the server but not listed in CREDENTIALS: the Zernio transport default, the shared Meta token fallback, publishing
// account IDs and model overrides. Blank so the run never targets a real account or model.
const EXTRA_PROVIDER_ENV = [
  'ZERNIO_API_KEY',
  'META_PAGE_ACCESS_TOKEN',
  'IG_BUSINESS_ACCOUNT_ID',
  'FB_PAGE_ID',
  'GEMINI_TEXT_MODEL',
  'GEMINI_TTS_MODEL',
  'GEMINI_VIDEO_MODEL',
  CLAUDE_CLI_MODEL.env,
  ...Object.values(LLM_PROVIDERS).map((provider) => provider.env),
];

function credentialFreeEnv(): Record<string, string> {
  const names = [...Object.values(CREDENTIALS).map((credential) => credential.env), ...EXTRA_PROVIDER_ENV];
  return Object.fromEntries(names.map((name) => [name, '']));
}

const port = process.env.E2E_PORT ?? '';
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${port}`;

// Playwright requires a default export here (same tooling exception as vite.config.ts).
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : 'list',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: externalBaseUrl ? undefined : {
    command: `npx tsx scripts/e2e-db.ts prepare ${process.env.E2E_DATABASE_NAME} && ${
      process.env.E2E_SKIP_BUILD === '1'
        ? 'node --import tsx server.ts'
        : 'npm run build && node --import tsx server.ts'
    }`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    // Empty strings stop a developer .env from injecting provider keys (dotenv never overrides defined vars).
    env: {
      NODE_ENV: 'production',
      PORT: port,
      STUDIO_BIND_HOST: '127.0.0.1',
      DATA_DIR: process.env.E2E_DATA_DIR ?? '',
      DATABASE_URL: databaseUrlFor(process.env.E2E_DATABASE_NAME ?? ''),
      DATABASE_MIGRATION_URL: '',
      WORKSPACE_BACKUP_INTERVAL_SECONDS: '0',
      STUDIO_ADMIN_USERNAME: '',
      STUDIO_ADMIN_PASSWORD: '',
      STUDIO_MCP_TOKEN: '',
      OIDC_ISSUER: '',
      OIDC_CLIENT_ID: '',
      OIDC_CLIENT_SECRET: '',
      OIDC_REDIRECT_URI: '',
      E2E_ADMIN_EMAIL: process.env.E2E_ADMIN_EMAIL ?? '',
      E2E_ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD ?? '',
      E2E_EDITOR_EMAIL: process.env.E2E_EDITOR_EMAIL ?? '',
      E2E_EDITOR_PASSWORD: process.env.E2E_EDITOR_PASSWORD ?? '',
      LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
      STUDIO_ORIGIN: '',
      STUDIO_SECURE_COOKIES: 'false',
      STUDIO_DEV_PROXY_AUTH: '',
      STUDIO_TRUST_PROXY: '',
      STUDIO_SETTINGS_KEY: process.env.E2E_SETTINGS_KEY ?? '',
      // Every Admin credential (AI providers, YouTube/TikTok OAuth, Meta tokens, MCP), derived from
      // CREDENTIALS so a newly added credential is blanked too, plus EXTRA_PROVIDER_ENV.
      ...credentialFreeEnv(),
    },
  },
});
