import { expect, test } from '@playwright/test';
import { signIn, signInFresh } from './support/studio';

const mcpCall = (secret: string) => ({
  headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json, text/event-stream' },
  data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics', arguments: {} } },
});

test('personal MCP token lifecycle and sign out other devices', async ({ page, browser, request }) => {
  await signIn(page, 'editor');
  await page.getByRole('button', { name: /^Account: / }).click();
  await page.getByRole('menuitem', { name: 'Account settings' }).click();
  await page.locator('aside[aria-label="Account sections"]').getByRole('button', { name: 'MCP tokens' }).click();

  await page.getByRole('button', { name: 'Create token' }).first().click();
  await page.locator('#token-name').fill('E2E laptop');
  await page.getByRole('button', { name: 'Generate token' }).click();
  const secretDialog = page.getByRole('dialog', { name: 'Copy your token now' });
  await expect(secretDialog).toBeVisible();
  const secret = await page.locator('#token-secret').inputValue();
  expect(secret.length).toBeGreaterThan(20);
  await page.keyboard.press('Escape');
  await expect(secretDialog).toBeVisible();
  await secretDialog.getByRole('button', { name: 'Copy token' }).click();
  await page.locator('#token-secret').focus();
  await secretDialog.getByRole('button', { name: "I've saved it" }).click();
  await expect(secretDialog).toBeHidden();

  const ok = await request.post('/api/mcp', mcpCall(secret));
  expect(ok.status()).toBe(200);

  await page.getByRole('button', { name: 'Revoke token E2E laptop' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click();
  await expect(page.getByRole('button', { name: 'Revoke token E2E laptop' })).toHaveCount(0);
  const refused = await request.post('/api/mcp', mcpCall(secret));
  expect(refused.status()).toBe(401);

  // Second device signs in, then the first signs it out.
  const second = await signInFresh(browser, 'editor');
  await page.locator('aside[aria-label="Account sections"]').getByRole('button', { name: 'Sessions' }).click();
  await page.getByRole('button', { name: 'Sign out other devices' }).first().click();
  // Reload only after the revoke has committed; reloading on the click alone races the request under load.
  const revoked = page.waitForResponse((r) => r.url().endsWith('/api/account/sessions/revoke-others') && r.request().method() === 'POST');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out other devices' }).click();
  expect((await revoked).ok()).toBe(true);
  await second.page.reload();
  await expect(second.page.locator('input[name="email"]')).toBeVisible();
  await expect(second.page.getByText(/Your session ended/).first()).toBeVisible();
  await second.context.close();
});
