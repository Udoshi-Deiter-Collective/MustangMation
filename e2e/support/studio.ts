import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export type StageName =
  | 'Studio Home'
  | 'The List'
  | 'AI Script Writer'
  | 'AI Animator'
  | 'Video Producer'
  | 'Publisher & Monitor'
  | 'Schedule & Calendar'
  | 'Video Catalogue'
  | 'Analytics'
  | 'Playbook & QA Rules';

export type E2eRole = 'admin' | 'editor';

export function studioCredentials(role: E2eRole = 'admin'): { email: string; password: string } {
  const prefix = role === 'admin' ? 'E2E_ADMIN' : 'E2E_EDITOR';
  const email = process.env[`${prefix}_EMAIL`];
  const password = process.env[`${prefix}_PASSWORD`];
  if (!email || !password) throw new Error(`${prefix}_EMAIL / ${prefix}_PASSWORD are not set.`);
  return { email, password };
}

export async function signIn(
  page: Page,
  role: E2eRole = 'admin',
  options?: { keepOnboarding?: boolean; campaigns?: boolean },
): Promise<void> {
  const { email, password } = studioCredentials(role);
  if (!options?.keepOnboarding) {
    // Dismiss the first-run onboarding modal by default so existing specs land directly on the workspace.
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem('mustangmation_studio_onboarding_v1', 'seen');
      } catch {
        // Ignore storage errors on non-origin documents.
      }
    });
  }
  await page.goto(options?.campaigns ? '/studio' : '/production');
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (options?.keepOnboarding) {
    await expect(page.getByRole('dialog', {name: 'Welcome to Verio Forge'})).toBeVisible();
    return;
  }
  // The workspace restores the last-open stage, so the landing heading is not always Stage 1.
  await expect(page.getByRole('button', { name: /^Account: / })).toBeVisible();
}

export async function openAccountMenu(page: Page): Promise<void> {
  const menu = page.getByRole('menu', { name: 'Account menu' });
  if (!(await menu.isVisible())) {
    await page.getByRole('button', { name: /^Account: / }).click();
    await expect(menu).toBeVisible();
  }
}

export async function openAdminFromMenu(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.getByRole('menu', { name: 'Account menu' }).getByRole('menuitem', { name: /^Admin$/ }).click();
}

export async function openJobsTrayFromMenu(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.getByTestId('menu-jobs-item').click();
}

export async function signOutFromMenu(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.getByRole('menu', { name: 'Account menu' }).getByRole('menuitem', { name: /^Sign out$/ }).click();
}

/** A new isolated browser context signed in as `role`; caller closes the context. */
export async function signInFresh(browser: Browser, role: E2eRole = 'admin'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, role);
  return { context, page };
}

export async function openStage(page: Page, name: StageName): Promise<void> {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nav = page.getByRole('navigation', { name: 'Pipeline stages' });
  await nav.waitFor({ state: 'visible' });
  const target = nav.getByRole('button', { name: new RegExp(escaped) });
  if (!(await target.isVisible())) {
    const toggle = nav.getByTestId('sidebar-active-production-toggle');
    if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false') {
      await toggle.click();
    }
  }
  await target.click();
}

export async function selectTopic013(page: Page): Promise<void> {
  await openStage(page, 'The List');
  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: '013', exact: true }) }).first().click();
}

export async function openStoryboardPanel(page:Page, index:number) {
  const panel=page.getByTestId('storyboard-panel-'+index);
  await expect(panel).toBeVisible();
  if (await panel.getAttribute('aria-pressed') !== 'true') await panel.click();
  await expect(panel).toHaveAttribute('aria-pressed','true');
}

export async function reopenStoryboardNote(page:Page) {
  await openStoryboardPanel(page,2);
  const notes=page.getByTestId('panel-critic-notes');
  await notes.getByRole('button',{name:'Re-open note'}).first().click({timeout:10000});
  await expect(notes.getByRole('button',{name:'Mark resolved'}).first()).toBeVisible();
}

export async function ensureStoryboardApproved(page: Page): Promise<void> {
  await openStage(page, 'AI Animator');
  const bar = page.getByTestId('stage3-next-bar');
  // Wait for the bar to settle before deciding there is nothing to approve.
  await expect(bar.getByRole('button', { name: /^(Approve|Continue)/ })).toBeVisible();
  const approve = bar.getByRole('button', { name: /^Approve/ });
  if (await approve.isVisible()) {
    await approve.click();
    await expect(page.getByText('Storyboard approved.').first()).toBeVisible();
    await expect(approve).toBeHidden();
  }
}

/** Opens a stage's "More" menu and picks an item. */
export async function pickFromStageMenu(page: Page, name: string | RegExp): Promise<void> {
  await page.getByTestId('stage-menu').click();
  await page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name }).click();
}
