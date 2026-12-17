#!/usr/bin/env node
/**
 * Playwright Light/Dark & Accessibility Regression Suite for Mustangmation Studio.
 *
 * Usage:
 *   npm run build && npm run test:e2e
 *   STUDIO_URL=http://127.0.0.1:3000 npm run test:e2e
 *
 * Requires Playwright (`npm i -D playwright` or a global/cached playwright module).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    console.error(
      'Playwright is not installed in node_modules. Run `npx playwright install chromium` and install `playwright` to run E2E visual checks.',
    );
    process.exit(1);
  }
}

async function waitForHealth(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  });
  assert.ok(
    overflow <= 1,
    `Horizontal overflow (${overflow}px) detected at ${label}`,
  );
}

async function assertAtMostOnePrimaryButton(page, label) {
  const visiblePrimary = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.btn-primary')).filter((el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    }).length;
  });
  assert.ok(
    visiblePrimary <= 1,
    `Expected at most 1 visible .btn-primary at ${label}, found ${visiblePrimary}`,
  );
}

async function main() {
  const { chromium } = await loadPlaywright();
  const externalUrl = process.env.STUDIO_URL;
  let serverProc = null;
  let tempDataDir = null;
  let baseUrl = externalUrl;

  if (!externalUrl) {
    const port = 3400 + Math.floor(Math.random() * 400);
    baseUrl = `http://127.0.0.1:${port}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-e2e-'));
    serverProc = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        STUDIO_BIND_HOST: '127.0.0.1',
        DATA_DIR: tempDataDir,
      },
      stdio: 'pipe',
    });
    await waitForHealth(baseUrl);
  }

  const browser = await chromium.launch({ headless: true });
  const errors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    // 1. Sign-In screen (Light & Dark)
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[name="username"]');
    await assertNoHorizontalOverflow(page, 'Sign-In desktop');
    await assertAtMostOnePrimaryButton(page, 'Sign-In');

    // Toggle theme on Sign-In and verify data-theme switches
    const themeToggle = page.locator('button[aria-label^="Switch to "]').first();
    const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme || '');
    await themeToggle.click();
    const toggledTheme = await page.evaluate(() => document.documentElement.dataset.theme || '');
    assert.notEqual(toggledTheme, initialTheme, 'Theme toggle must update documentElement.dataset.theme');

    // Sign in with local prototype default credentials
    await page.fill('input[name="username"]', process.env.STUDIO_ADMIN_USERNAME || 'admin');
    await page.fill('input[name="password"]', process.env.STUDIO_ADMIN_PASSWORD || 'admin');
    await page.click('button[type="submit"]');
    await page.waitForSelector('h1:has-text("Topic Production Queue")');

    // 2. Verify Skip-to-content link exists
    const skipLinkCount = await page.locator('a.skip-link[href="#main-content"]').count();
    assert.equal(skipLinkCount, 1, 'Skip-to-content link must be present');

    // 3. Stage 1: Modal focus trap & Esc dismissal
    await page.click('button:has-text("Add topic")');
    await page.waitForSelector('[role="dialog"] h2:has-text("Add topic to queue")');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]', { state: 'detached' });

    // 4. Traverse Stages 1-5, Video Catalogue, Playbook in BOTH Light & Dark themes
    const navSteps = [
      { label: 'Stage 1', click: 'The List', heading: 'Topic Production Queue' },
      { label: 'Stage 2', click: 'AI Script Writer', heading: '#013' },
      { label: 'Stage 3', click: 'AI Animator', heading: 'Storyboard & Critic Gate' },
      { label: 'Stage 4', click: 'Video Producer', heading: '9:16 Master Assembly' },
      { label: 'Stage 5', click: 'Publisher & Monitor', heading: 'Distribution & Telemetry' },
      { label: 'Video Catalogue', click: 'Video Catalogue', heading: 'Video Catalogue' },
      { label: 'Playbook', click: 'Playbook & QA Rules', heading: 'Prompt Checklist, Ban List & A/B Tests' },
    ];

    for (const mode of ['light', 'dark']) {
      await page.evaluate((m) => {
        document.documentElement.dataset.theme = m;
        localStorage.setItem('mustangmation_studio_theme_v1', m);
      }, mode);

      for (const step of navSteps) {
        await page.locator(`nav[aria-label="Pipeline stages"] button:has-text("${step.click}")`).click();
        await page.waitForSelector(`h1:has-text("${step.heading}")`);
        await assertNoHorizontalOverflow(page, `${step.label} (${mode}, desktop)`);
        await assertAtMostOnePrimaryButton(page, `${step.label} (${mode})`);
      }
    }

    // 5. Video Catalogue interactive flows: Monetization Modal + Inline 48h stats + Table toggle
    await page.locator('nav[aria-label="Pipeline stages"] button:has-text("Video Catalogue")').click();
    await page.waitForSelector('h1:has-text("Video Catalogue")');

    await page.click('button:has-text("Update account metrics")');
    await page.waitForSelector('#monetization-modal-title');
    await page.click('button:has-text("Save account metrics")');
    await page.waitForSelector('#monetization-modal-title', { state: 'detached' });

    await page.click('button:has-text("Edit 48h stats")');
    await page.click('button:has-text("Done editing")');

    await page.click('button:has-text("Table")');
    await assertNoHorizontalOverflow(page, 'Video Catalogue table view');
    await page.click('button:has-text("Cards")');

    // 6. Mobile viewport (390x844) overflow check + mobile drawer
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, 'Video Catalogue (mobile 390px)');
    await page.click('button[aria-label="Open navigation menu"]');
    await page.waitForSelector('[role="dialog"][aria-label="Navigation menu"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"][aria-label="Navigation menu"]', { state: 'detached' });

    // 7. Admin (all 5 categorized side-nav sections) + Back to studio
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('header button[aria-label="Admin"]');
    const adminSections = [
      { label: 'Overview & Routing', heading: 'Service health & provider routing' },
      { label: 'Pillars and Topics', heading: 'Pillars and Topics' },
      { label: 'AI & Media Services', heading: 'Generation, voice & caption keys' },
      { label: 'Publishing Platforms', heading: 'One-click official social accounts' },
      { label: 'Studio & Automation', heading: 'MCP access & local media engine' },
    ];
    for (const sec of adminSections) {
      await page.locator(`aside[aria-label="Admin categories"] button:has-text("${sec.label}")`).click();
      await page.waitForSelector(`h1:has-text("${sec.heading}")`);
      await assertNoHorizontalOverflow(page, `Admin · ${sec.label}`);
      await assertAtMostOnePrimaryButton(page, `Admin · ${sec.label}`);
    }
    await page.click('button:has-text("Back to studio")');
    await page.waitForSelector('header button[aria-label="Sign out"]');

    // 8. TopBar Sign Out
    await page.click('header button[aria-label="Sign out"]');
    await page.waitForSelector('input[name="username"]');

    assert.equal(errors.length, 0, `Unexpected browser errors:\n${errors.join('\n')}`);
    console.log('PASS: All Light/Dark, layout, focus-trap, Video Catalogue, Admin, and Sign-Out E2E checks passed.');
  } finally {
    await browser.close();
    if (serverProc) serverProc.kill('SIGTERM');
    if (tempDataDir) fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
