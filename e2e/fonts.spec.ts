import { expect, test } from '@playwright/test';
import { openStage, selectTopic013, signIn } from './support/studio';

// Brand fonts must come from the app's own origin; Google hosts are blocked and must never be requested.
test('brand fonts load from the app origin with Google font hosts blocked', async ({ page }) => {
  const googleRequests: string[] = [];
  for (const host of ['fonts.googleapis.com', 'fonts.gstatic.com']) {
    await page.route(`**/${host}/**`, (route) => {
      googleRequests.push(route.request().url());
      return route.abort();
    });
  }
  page.on('request', (request) => {
    if (/fonts\.(googleapis|gstatic)\.com/.test(request.url())) googleRequests.push(request.url());
  });

  const documentResponse = page.waitForResponse((r) => r.request().resourceType() === 'document');
  await signIn(page);
  const csp = (await (await documentResponse).allHeaders())['content-security-policy'] ?? '';
  expect(csp).toContain("font-src 'self'");
  expect(csp).not.toContain('googleapis');
  expect(csp).not.toContain('gstatic');

  await selectTopic013(page);
  await openStage(page, 'Video Producer');
  await expect(page.locator('h1')).toContainText('#013');

  const loaded = await page.evaluate(async () => {
    await Promise.all([
      document.fonts.load('750 48px "Archivo"'),
      document.fonts.load('600 28px "JetBrains Mono"'),
      document.fonts.load('700 48px "DM Sans"'),
      document.fonts.load('700 84px "Bricolage Grotesque"'),
    ]);
    await document.fonts.ready;
    return (
      document.fonts.check('750 48px "Archivo"') &&
      document.fonts.check('600 28px "JetBrains Mono"') &&
      document.fonts.check('700 48px "DM Sans"') &&
      document.fonts.check('700 84px "Bricolage Grotesque"')
    );
  });
  expect(loaded).toBe(true);

  await expect(page.locator('main h1')).toHaveCSS('font-family', /Archivo/);
  const font = await page.request.get('/fonts/archivo-latin-variable.woff2');
  expect(font.status()).toBe(200);
  expect(font.headers()['content-type']).toMatch(/font|woff|octet-stream/);

  expect(googleRequests).toEqual([]);
});
