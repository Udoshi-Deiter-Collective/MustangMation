import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';

// Guards D-15: the webServer env blanks every credential, so a developer .env (or shell export)
// can never make an e2e run spend provider credits or post to a real publishing account.
test('the e2e studio runs credential-free', async ({ page }) => {
  await signIn(page);
  const res = await page.request.get('/api/admin/settings');
  expect(res.status()).toBe(200);
  const settings = (await res.json()) as {
    credentials: Record<string, string>;
    platformReadiness: Record<string, boolean>;
  };
  const configured = Object.entries(settings.credentials).filter(([, status]) => status !== 'missing');
  expect(configured, 'no credential may be configured in the e2e run').toEqual([]);
  for (const [platform, ready] of Object.entries(settings.platformReadiness)) {
    expect(ready, `${platform} must not be publish-ready`).toBe(false);
  }
});
