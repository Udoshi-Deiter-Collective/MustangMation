import { randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { signIn, studioCredentials } from './support/studio';

const STUDIO = { 'X-Studio-Request': '1' };

async function crawlAssets(request: APIRequestContext): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  const queue = ['/'];
  while (queue.length > 0) {
    const url = queue.shift() as string;
    if (seen.has(url)) continue;
    const res = await request.get(url);
    if (!res.ok()) continue;
    const body = await res.text();
    seen.set(url, body);
    for (const m of body.matchAll(/\/?assets\/[A-Za-z0-9_.\-]+\.(?:js|css)/g)) {
      const found = m[0].startsWith('/') ? m[0] : `/${m[0]}`;
      if (!seen.has(found)) queue.push(found);
    }
    for (const m of body.matchAll(/["'`]\.\/([A-Za-z0-9_.\-]+\.(?:js|css))["'`]/g)) {
      const found = `/assets/${m[1]}`;
      if (!seen.has(found)) queue.push(found);
    }
  }
  return seen;
}

test('a saved credential never appears in assets or API responses except the reveal', async ({ page }) => {
  const canary = `sec04-canary-${randomBytes(12).toString('hex')}`;
  const settingsKey = process.env.E2E_SETTINGS_KEY ?? '';
  await signIn(page, 'admin');
  const saved = await page.request.put('/api/admin/keys/gemini', { headers: STUDIO, data: { value: canary } });
  expect(saved.status()).toBe(200);

  try {
    const assets = await crawlAssets(page.request);
    expect(assets.size).toBeGreaterThan(2);
    for (const [url, body] of assets) {
      expect(body, `${url} leaks the canary`).not.toContain(canary);
      if (settingsKey) expect(body, `${url} leaks the settings key`).not.toContain(settingsKey);
    }

    const paths = ['/api/health', '/api/auth/session', '/api/settings/summary', '/api/workspace', '/api/account'];
    for (const p of [...paths, '/api/admin/settings', '/api/admin/audit']) {
      const res = await page.request.get(p);
      // A renamed or failing endpoint would pass the canary check without testing anything.
      expect(res.ok(), `${p} (admin) status ${res.status()}`).toBe(true);
      expect(await res.text(), `${p} (admin) leaks the canary`).not.toContain(canary);
    }

    const editor = await page.context().browser()!.newContext();
    const ep = await editor.newPage();
    await signIn(ep, 'editor');
    for (const p of paths) {
      const res = await ep.request.get(p);
      expect(res.ok(), `${p} (editor) status ${res.status()}`).toBe(true);
      expect(await res.text(), `${p} (editor) leaks the canary`).not.toContain(canary);
    }
    await editor.close();

    const reveal = await page.request.post('/api/admin/keys/gemini/reveal', {
      headers: STUDIO,
      data: { password: studioCredentials('admin').password },
    });
    expect(reveal.status()).toBe(200);
    expect(((await reveal.json()) as { value: string }).value).toBe(canary);
  } finally {
    await page.request.put('/api/admin/keys/gemini', { headers: STUDIO, data: { value: null } });
  }
});
