import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { signIn } from './support/studio';
import { guideCamera } from './support/verioCapture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
test.use({ actionTimeout: 10000 });

test('adapt every scene without a provider and keep the original campaign intact', async ({ page }, info) => {
  const camera = guideCamera(page, info);
  await camera.prepare();
  const calls: string[] = [];
  await page.route('**/api/campaigns/generate', (route) => {
    calls.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  await button(page, 'Design').click();
  await page.getByLabel('Required disclosure').fill('Only in participating stores.');
  await button(page, 'Variants').click();
  await button(page, 'Adapt for a market').click();
  const modal = page.getByRole('dialog', { name: 'Adapt for a market' });
  const local = button(page, 'Create local campaign');
  await expect(local).toBeDisabled();
  await expect(button(page, 'Translate with AI')).toHaveCount(0);
  await modal.getByLabel('Target language and market').fill('Français, Canada');
  await modal.getByLabel('Local headline').fill('Plein de soleil.');
  await modal.getByLabel('Local supporting text').fill('Orange sanguine et fines bulles.');
  await modal.getByLabel('Local call to action').fill('Où acheter');
  await expectNoSeriousViolations(page, info, { label: 'local market copy' });
  await camera.take('17-market');
  await modal.getByLabel('Scene to adapt').selectOption('1');
  await modal.getByLabel('Local headline').fill('Zest au Canada');
  await modal.getByLabel('Scene to adapt').selectOption('2');
  await modal.getByLabel('Local headline').fill('À découvrir.');
  await button(page, 'Voiceover & alt text').click();
  await modal.getByLabel('Local narration').fill('Zest au soleil. Découvrez nos fines bulles.');
  await modal.getByLabel('Local alt text').fill('Une boisson à l’orange sanguine');
  await expectNoSeriousViolations(page, info, { label: 'local transcript' });
  await button(page, 'Link & wording').click();
  await modal.getByLabel('Local destination URL').fill('missing');
  await expect(local).toBeDisabled();
  await modal.getByLabel('Local destination URL').fill('https://example.test/fr');
  await expect(modal.getByLabel('Required wording')).toHaveValue('Only in participating stores.');
  await modal.getByLabel('Required wording').fill('Dans les magasins participants.');
  await expectNoSeriousViolations(page, info, { label: 'local disclosure' });
  await local.click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Citrus splash · Français, Canada');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Plein de soleil.');
  await expect(page.getByLabel('Destination URL')).toHaveValue('https://example.test/fr');
  await page.getByText('Creative brief', { exact: true }).click();
  await expect(page.getByLabel('Language and market')).toHaveValue('Français, Canada');
  await expect(page.getByLabel('Alt text')).toHaveValue('Une boisson à l’orange sanguine');
  await button(page, 'Audio').click();
  await expect(page.getByLabel('Narration or transcript')).toHaveValue('Zest au soleil. Découvrez nos fines bulles.');
  await button(page, 'Back to campaigns').click();
  await page.getByText('Citrus splash', { exact: true }).first().click();
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Bright by nature.');
  expect(calls).toEqual([]);
});

test('translator requires permission and fills all scenes before review', async ({ page }) => {
  let count = 0;
  await page.route('**/api/campaigns', async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, capabilities: { ...body.capabilities, copy: true } } });
  });
  await page.route('**/api/campaigns/generate', async (route) => {
    const request = route.request().postDataJSON();
    count++;
    expect(request.task).toBe('translate');
    expect(request.confirmed).toBe(true);
    expect(request.input.market).toBe('Italian');
    expect(request.input.copy.scenes).toHaveLength(3);
    expect(Object.keys(request.input).sort()).toEqual(['brand', 'copy', 'market', 'product']);
    const copy = request.input.copy;
    await route.fulfill({
      json: {
        translation: {
          ...copy,
          cta: 'Acquista',
          scenes: copy.scenes.map((item: Record<string, string>, i: number) => ({
            ...item,
            headline: ['Arancia', 'Zest', 'Sole'][i],
          })),
        },
      },
    });
  });
  await signIn(page, 'editor', { campaigns: true });
  await page.getByTitle('Use Citrus splash template').click();
  await button(page, 'Variants').click();
  await button(page, 'Adapt for a market').click();
  await page.getByLabel('Target language and market').fill('Italian');
  await button(page, 'Translate with AI').click();
  await expect(button(page, 'Translate draft')).toBeVisible();
  expect(count).toBe(0);
  await button(page, 'Translate draft').click();
  await expect(page.getByLabel('Local headline')).toHaveValue('Arancia');
  await page.getByLabel('Scene to adapt').selectOption('2');
  await expect(page.getByLabel('Local headline')).toHaveValue('Sole');
  await expect(page.getByLabel('Local call to action')).toHaveValue('Acquista');
  expect(count).toBe(1);
});
