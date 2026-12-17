import { expect, type Page } from '@playwright/test';

export type StageName =
  | 'The List'
  | 'AI Script Writer'
  | 'AI Animator'
  | 'Video Producer'
  | 'Publisher & Monitor'
  | 'Video Catalogue'
  | 'Playbook & QA Rules';

export function studioCredentials(): { username: string; password: string } {
  const username = process.env.E2E_ADMIN_USERNAME;
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!username || !password) throw new Error('E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD are not set.');
  return { username, password };
}

export async function signIn(page: Page): Promise<void> {
  const { username, password } = studioCredentials();
  await page.goto('/');
  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The workspace restores the last-open stage, so the landing heading is not always Stage 1.
  await expect(page.locator('header button[aria-label="Sign out"]')).toBeVisible();
}

export async function openStage(page: Page, name: StageName): Promise<void> {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await page
    .getByRole('navigation', { name: 'Pipeline stages' })
    .getByRole('button', { name: new RegExp(escaped) })
    .click();
}

export async function selectTopic013(page: Page): Promise<void> {
  await openStage(page, 'The List');
  await page.getByRole('button', { name: /^Topic 013:/ }).click();
}

export async function ensureStoryboardApproved(page: Page): Promise<void> {
  await openStage(page, 'AI Animator');
  const approve = page.getByRole('button', { name: 'Approve gate' });
  if (await approve.isVisible()) {
    await approve.click();
    await expect(approve).toBeHidden();
  }
}
