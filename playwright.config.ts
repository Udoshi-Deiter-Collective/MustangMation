import { randomBytes, randomInt } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { CREDENTIALS } from './src/types/admin';

// Set at module load in the runner process so forked workers inherit identical values.
process.env.E2E_PORT ??= String(randomInt(4100, 4900));
process.env.E2E_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), 'mustangmation-e2e-'));
process.env.E2E_ADMIN_USERNAME ??= `e2e-${randomBytes(4).toString('hex')}`;
process.env.E2E_ADMIN_PASSWORD ??= randomBytes(18).toString('base64url');

// Read by the server but not listed in CREDENTIALS: the shared Meta token fallback, publishing
// account IDs and Gemini model overrides. Blank so the run never targets a real account or model.
const EXTRA_PROVIDER_ENV = ['META_PAGE_ACCESS_TOKEN', 'IG_BUSINESS_ACCOUNT_ID', 'FB_PAGE_ID', 'GEMINI_TEXT_MODEL', 'GEMINI_TTS_MODEL'];

function credentialFreeEnv(): Record<string, string> {
  const names = [...Object.values(CREDENTIALS).map((credential) => credential.env), ...EXTRA_PROVIDER_ENV];
  return Object.fromEntries(names.map((name) => [name, '']));
}

const port = process.env.E2E_PORT;
const baseURL = `http://127.0.0.1:${port}`;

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
  webServer: {
    command:
      process.env.E2E_SKIP_BUILD === '1'
        ? 'node --import tsx server.ts'
        : 'npm run build && node --import tsx server.ts',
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
      DATA_DIR: process.env.E2E_DATA_DIR,
      STUDIO_ADMIN_USERNAME: process.env.E2E_ADMIN_USERNAME,
      STUDIO_ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD,
      LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
      STUDIO_ORIGIN: '',
      STUDIO_SECURE_COOKIES: 'false',
      STUDIO_DEV_PROXY_AUTH: '',
      STUDIO_TRUST_PROXY: '',
      STUDIO_SETTINGS_KEY: '',
      // Every Admin credential (AI providers, YouTube/TikTok OAuth, Meta tokens, MCP), derived from
      // CREDENTIALS so a newly added credential is blanked too, plus EXTRA_PROVIDER_ENV.
      ...credentialFreeEnv(),
    },
  },
});
