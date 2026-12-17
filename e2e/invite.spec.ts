import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';

test('invite, accept once, reuse refused, disable ends the session', async ({ page, browser }) => {
  const email = `e2e-invitee-${randomBytes(4).toString('hex')}@example.test`;
  const password = `pw-${randomBytes(12).toString('hex')}`;

  await signIn(page, 'admin');
  await page.locator('header button[aria-label="Admin"]').click();
  const nav = page.locator('aside[aria-label="Admin categories"]');
  await nav.getByRole('button', { name: 'Users & access' }).click();
  await page.getByRole('button', { name: 'Create invite' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Invite someone' });
  await dialog.getByLabel('Name').fill('E2E Invitee');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  const link = await page.locator('#one-time-link').inputValue();
  expect(link).toContain('http');
  await page.getByRole('button', { name: 'Done' }).click();

  // Invitee accepts in a clean context.
  const inviteeCtx = await browser.newContext();
  const invitee = await inviteeCtx.newPage();
  await invitee.goto(link);
  await expect(invitee.getByRole('heading', { name: 'Welcome, E2E Invitee' })).toBeVisible();
  await invitee.locator('input[name="new-password"]').fill(password);
  await invitee.locator('input[name="confirm-password"]').fill(password);
  await invitee.getByRole('button', { name: 'Set password and sign in' }).click();
  await expect(invitee.locator('header button[aria-label="Sign out"]')).toBeVisible();
  expect(invitee.url()).not.toContain(link.split('#')[0].split('?')[1] ?? 'no-token-marker');
  expect(invitee.url()).not.toMatch(/invite|token/i);

  // The link is single use.
  const reuseCtx = await browser.newContext();
  const reuse = await reuseCtx.newPage();
  await reuse.goto(link);
  await expect(reuse.getByText('This link was already used.')).toBeVisible();
  await reuseCtx.close();

  // Admin disables the invitee.
  await page.getByRole('searchbox').or(page.locator('#users-search')).first().fill(email);
  // The list re-renders after filtering, which can close a menu opened too early; retry the open.
  await expect(async () => {
    await page.getByRole('button', { name: 'More actions for E2E Invitee' }).first().click();
    await expect(page.getByRole('menuitem', { name: 'Disable account' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole('menuitem', { name: 'Disable account' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable account' }).click();
  // Scoped to the invitee's row: the toolbar's "Disabled" filter is always visible, so an unscoped match can't fail.
  await expect(page.getByText('E2E Invitee disabled.')).toBeVisible();
  const inviteeRow = page.getByRole('row').filter({ hasText: email });
  await expect(inviteeRow.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(inviteeRow.getByText('Active', { exact: true })).toHaveCount(0);

  // The invitee's very next request is refused.
  await invitee.reload();
  await expect(invitee.locator('input[name="email"]')).toBeVisible();
  // A disabled account gets the disabled outcome, not the generic session-ended one (UI-SPEC: account disabled mid-session).
  await expect(invitee.getByText('This account is disabled. Ask a studio admin to re-enable it.')).toBeVisible();
  await expect(invitee.getByText('Your session ended.', { exact: false })).toHaveCount(0);
  await inviteeCtx.close();

  // Audit trail records it.
  await nav.getByRole('button', { name: 'Audit trail' }).click();
  await expect(page.getByRole('heading', { name: 'Who did what, and when' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'User invited', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'User disabled', exact: true }).first()).toBeVisible();
});
