import { expect, test, type Locator } from '@playwright/test';
import { openAccountMenu, openAdminFromMenu, openStage, selectTopic013, signIn, type StageName } from './support/studio';

async function expectDepth(locator: Locator, inset: boolean) {
  await expect(locator).toBeVisible();
  const shadow = await locator.evaluate((element) => getComputedStyle(element).boxShadow);
  expect(shadow).not.toBe('none');
  expect(shadow.includes('inset')).toBe(inset);
}

const destinations: StageName[] = [
  'Studio Home', 'The List', 'AI Script Writer', 'AI Animator', 'Video Producer',
  'Publisher & Monitor', 'Schedule & Calendar', 'Video Catalogue', 'Analytics', 'Playbook & QA Rules',
];

for (const theme of ['light', 'dark'] as const) {
  test(`surface depth and compact navigation in ${theme}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    // Only the optional documentation captures use a public-facing demo name.
    if (process.env.STUDIO_CAPTURE_UI) {
      await page.route('**/api/auth/{login,session}', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replaceAll('E2E Admin', 'Alex Morgan') });
      });
    }
    const capture = async (name: string) => {
      if (process.env.STUDIO_CAPTURE_UI) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: testInfo.outputPath(name + '.png'), animations: 'disabled' });
      }
    };
    await page.goto('/studio');
    await expectDepth(page.locator('input[name="email"]'), true);
    if (theme === 'light') {
      const showcase = page.locator('.mm-auth-showcase');
      for (const selector of ['.mm-auth-stage-chip', '.mm-auth-stage-chip__num', '.mm-auth-gallery-btn']) {
        const control = showcase.locator(selector).first();
        await expectDepth(control, selector.endsWith('__num'));
        await expect(control).not.toHaveCSS('box-shadow', /rgba?\(255, 255, 255[,)]/);
      }
    }
    await capture('login');
    await page.setViewportSize({ width: 390, height: 844 });
    await capture('phone-login');
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    await selectTopic013(page);
    await openStage(page, 'Studio Home');
    await expectDepth(page.locator('.studio-metrics button').first(), false);
    await expectDepth(page.locator('.studio-rail [aria-current=page]:visible'), true);
    await expect(page.locator('.studio-metrics svg').first().evaluate((icon) => {
      const css = getComputedStyle(icon);
      return icon.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    })).resolves.toBeGreaterThanOrEqual(16);
    await capture('home');
    for (const [i, destination] of destinations.entries()) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openStage(page, destination);
      await expect(page.locator('main h1')).toBeVisible();
      await capture('desktop-' + i);
      await page.setViewportSize({ width: 390, height: 844 });
      await capture('phone-' + i);
      if (destination === 'The List') {
        const filter = page.getByRole('button', { name: 'Filter by pillar' });
        await filter.click();
        await expect(page.locator('#queue-pillars')).toBeVisible();
        await page.getByRole('button', { name: 'Hide pillars' }).click();
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect.soft(overflow, destination).toBeLessThanOrEqual(1);
    }
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await openStage(page, 'Studio Home');
    await expect(page.getByTestId('studio-home')).toBeVisible();
    const tasks = page.locator('#home-task-list li');
    if (await tasks.count() > 3) {
      await page.getByRole('button', { name: /Show all .* tasks/ }).click();
      await expect(tasks.last()).toBeVisible();
      await page.getByRole('button', { name: 'Show fewer tasks' }).click();
      await expect(tasks.last()).toBeHidden();
    }
    if (process.env.STUDIO_CAPTURE_UI) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openAdminFromMenu(page);
      await expect(page.getByText('Service health & provider routing', { exact: true })).toBeVisible();
      await capture('admin');
      await page.setViewportSize({ width: 390, height: 844 });
      await capture('phone-admin');
    }
  });
}

test('all settings sections keep their selection and fit a phone', async ({ page }) => {
  await signIn(page);
  await openAdminFromMenu(page);
  for (const section of ['Admin categories', 'Account sections']) {
    const nav = page.locator(`aside[aria-label="${section}"] nav`);
    const buttons = nav.getByRole('button');
    await expect(buttons).toHaveCount(section === 'Admin categories' ? 7 : 5);
    for (const button of await buttons.all()) {
      await button.click();
      await expect(button).toHaveAttribute('aria-current', 'page');
      await expectDepth(button, true);
      await page.setViewportSize({ width: 390, height: 844 });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        await button.innerText()).toBeLessThanOrEqual(1);
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    if (section === 'Admin categories') {
      await page.getByRole('button', { name: /Back to studio/ }).click();
      await openAccountMenu(page);
      await page.getByRole('menuitem', { name: 'Account settings' }).click();
    }
  }
});

test('forced colors keep keyboard focus and the current destination visible', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await signIn(page);
  await openStage(page, 'The List');
  // System colors vary with the active high-contrast palette.
  const highlight = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.cssText = 'forced-color-adjust: none; color: Highlight';
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  async function expectSelection(control: Locator) {
    await expect(control).toBeVisible();
    await expect(control).not.toBeFocused();
    await expect(control).toHaveCSS('outline-style', 'solid');
    await expect(control).toHaveCSS('outline-width', '2px');
    await expect(control).toHaveCSS('outline-color', highlight);
    await expect(control).toHaveCSS('outline-offset', '-2px');
  }
  const search = page.getByRole('searchbox', { name: 'Search topics' });
  await search.focus();
  await page.keyboard.press('Tab');
  const filters = page.getByRole('group', { name: 'Filter by topic status' });
  const button = filters.getByRole('button', { name: 'All', exact: true });
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  await expect(button).toHaveCSS('outline-width', '4px');
  await page.keyboard.press('Shift+Tab');
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('outline-style', 'solid');
  await expectSelection(page.locator('.studio-rail [aria-current=page]:visible'));
  await expectSelection(filters.locator('.ember-segmented-btn-active'));
  await page.getByRole('button', { name: 'Open onboarding guide' }).click();
  await expectSelection(page.getByRole('tab', { selected: true }));
});
