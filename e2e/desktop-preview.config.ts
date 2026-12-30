import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import studio from '../playwright.config';

// Keep the regular suite on Chromium. This opt-in run shares its local server,
// disposable workspace and credential-free settings across the desktop engines.
const root = path.resolve(import.meta.dirname, '..');
const viewport = { width: 1440, height: 900 };
const servers = studio.webServer ? [studio.webServer].flat() : [];
const measureSound = process.env.VERIO_PREVIEW_AUDIO === '1';
if (measureSound && (!servers.length || process.platform !== 'linux'))
  throw new Error('The output check needs Linux and an isolated local studio. Unset E2E_BASE_URL.');

export default defineConfig({
  ...studio,
  testDir: import.meta.dirname,
  testMatch: measureSound
    ? ['**/preview-output.ts']
    : [
        '**/campaign-comparison.spec.ts', '**/campaign-typography.spec.ts', '**/openreel-qa.spec.ts',
        '**/preview.spec.ts', '**/preview-parity.spec.ts',
      ],
  globalTeardown: path.join(import.meta.dirname, 'global-teardown.ts'),
  webServer: servers.map((server) => ({ ...server, cwd: root })),
  projects: [
    ...(studio.projects ?? []),
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport } },
  ],
});
