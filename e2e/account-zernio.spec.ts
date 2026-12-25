import { expect, test, type Page } from '@playwright/test';
import { signIn } from './support/studio';

const STUDIO = { 'X-Studio-Request': '1' };
const TIKTOK_1 = 'a'.repeat(24);
const TIKTOK_2 = 'b'.repeat(24);

async function openZernio(page: Page) {
  await page.getByRole('button', { name: /^Account: / }).click();
  await page.getByRole('menuitem', { name: 'Account settings' }).click();
  await page.locator('aside[aria-label="Account sections"]').getByRole('button', { name: 'Zernio' }).click();
}

test('an editor has their own Zernio section; the server starts with nothing connected', async ({ page }) => {
  await signIn(page, 'editor');
  const status = await page.request.get('/api/account/zernio');
  expect(await status.json()).toMatchObject({ connected: false, accounts: [], accountIds: {} });
  // Refused by validation, so no request reaches Zernio.
  const bad = await page.request.put('/api/account/zernio/key', { headers: STUDIO, data: { apiKey: 'short' } });
  expect(bad.status()).toBe(400);
  await openZernio(page);
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Zernio' })).toBeDisabled();
});

test('connecting, choosing between accounts and disconnecting', async ({ page }) => {
  await signIn(page, 'editor');
  // Zernio itself is never called: the studio API is answered here.
  const empty = { connected: false, inUse: true, accounts: [], accountIds: {}, checkedAt: null };
  let state: Record<string, unknown> = empty;
  const sent: string[] = [];
  await page.route('**/api/account/zernio**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') sent.push(`${req.method()} ${path} ${req.postData() ?? ''}`.trim());
    if (req.method() === 'DELETE') {
      state = empty;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/key')) {
      state = {
        ...empty, connected: true, checkedAt: new Date().toISOString(),
        accounts: [
          { id: 'c'.repeat(24), platform: 'instagram', label: 'editor.science' },
          { id: TIKTOK_1, platform: 'tiktok', label: 'editor_one' },
          { id: TIKTOK_2, platform: 'tiktok', label: 'editor_two' },
        ],
      };
    }
    if (path.endsWith('/accounts')) state = { ...state, ...(req.postDataJSON() as object) };
    return route.fulfill({ json: state });
  });

  await openZernio(page);
  await page.getByLabel('Zernio API key').fill('sk_e2e_not_a_real_key');
  await page.getByRole('button', { name: 'Connect Zernio' }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(page.getByText('editor.science')).toBeVisible();
  await expect(page.getByLabel('Replace API key')).toHaveValue('');
  await page.getByLabel('TikTok account').selectOption(TIKTOK_2);
  await expect(page.getByLabel('TikTok account')).toHaveValue(TIKTOK_2);
  if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/zernio-connected.png` });

  await page.getByRole('button', { name: 'Disconnect Zernio' }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  expect(sent).toEqual([
    'PUT /api/account/zernio/key {"apiKey":"sk_e2e_not_a_real_key"}',
    `PUT /api/account/zernio/accounts {"accountIds":{"tiktok":"${TIKTOK_2}"}}`,
    'DELETE /api/account/zernio',
  ]);
});
