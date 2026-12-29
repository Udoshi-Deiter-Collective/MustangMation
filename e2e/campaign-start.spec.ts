import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { signIn } from './support/studio';

test.use({ actionTimeout: 14000 });

test('publishing a catalog variant opens a new, vertical, unapproved draft without sending the original', async ({
  page,
}, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const requests: string[] = [];
  await page.route(/\/api\/(?:publish\/|campaigns\/(?:encode|generate))/, (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await signIn(page, 'editor', { campaigns: true });
  await page.getByTitle('Use Fragrance launch template').click();
  await button('Variants').click();
  await button('Variant').click();
  await page.getByLabel('Variant headline').fill('Aria fresca');
  await page.getByLabel('Variant destination URL').fill('https://example.test/roma');
  await page.getByLabel('Locale').fill('it');
  await button('Publish').click();
  const modal = page.getByRole('dialog', { name: 'Publish this variant' });
  await expect(modal).toContainText('Aria fresca');
  await expect(modal).toContainText('https://example.test/roma');
  await expectNoSeriousViolations(page, info, { label: 'selected variant handoff' });
  await button('Use original instead').click();
  await expect(page.getByRole('dialog', { name: 'Prepare for publishing' })).toBeVisible();
  await expect(button('Make a vertical copy')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('V1');
  await button('Publish').click();
  await button('Create publishing draft').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Fragrance launch · V1 · 9:16');
  await expect(page.getByLabel('Creative type', { exact: true })).toHaveValue('video');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Aria fresca');
  await expect(page.getByLabel('Destination URL')).toHaveValue('https://example.test/roma');
  await expect(button('Version history · Saved')).toBeVisible();
  await button('Back to campaigns').click();
  await page.getByTitle('Open Fragrance launch', { exact: true }).first().click();
  await expect(page.getByLabel('Creative type', { exact: true })).toHaveValue('still');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).not.toHaveValue('Aria fresca');
  expect(requests).toEqual([]);
});

test('a laptop brief produces the requested product, audience, offer and action without a provider', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const brief =
    'Create a vertical video ad for Cedar coffee for day hikers with 15% off through June 7. “Ready for dawn?” Shop now.';
  await page.getByLabel('Campaign brief').fill(brief);
  await button('Brief details').click();
  const form = page.getByRole('dialog', { name: 'Brief details' });
  await expect(form.getByLabel('Product or service')).toHaveAttribute('placeholder', 'Cedar coffee');
  await expect(form.getByLabel('Audience')).toHaveAttribute('placeholder', 'day hikers');
  await expect(form.getByLabel('Headline')).toHaveAttribute('placeholder', 'Ready for dawn?');
  await expect(form.getByLabel('Offer or supporting text')).toHaveAttribute('placeholder', '15% off through June 7');
  await expect(form.getByLabel('Call to action')).toHaveAttribute('placeholder', 'Shop now');
  await form.getByLabel('Brand name').fill('Cedar');
  await form.getByLabel('Offer or supporting text').fill('15% off through June 8.');
  await form.getByLabel('Call to action').fill('Order today');
  await expectNoSeriousViolations(page, info, { label: 'brief details on laptop' });
  await expect(button('Done')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('brief.png') });
  await button('Done').click();
  await expect(page.getByLabel('Creative type')).toHaveValue('video');
  await expect(page.getByLabel('Canvas size')).toHaveValue('story');
  await page.getByLabel('Campaign brief').press('Control+Enter');
  await expect(page.getByLabel('Brand name')).toHaveValue('Cedar');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Ready for dawn?');
  await expect(page.getByLabel('Supporting text')).toHaveValue('15% off through June 8.');
  await expect(page.getByLabel('Call to action')).toHaveValue('Order today');
  await page.getByText('Creative brief', { exact: true }).click();
  await expect(page.getByLabel('Audience')).toHaveValue('day hikers');
  await expect(page.getByLabel('Industry')).toHaveValue('Food & beverage');
  await expect(page.getByRole('textbox', { name: 'Brief', exact: true })).toHaveValue(brief);
});

test('a square still for a product keeps its name, offer and quoted headline', async ({ page }) => {
  await page.goto('/');
  await page
    .getByLabel('Campaign brief')
    .fill('A square still for Cedar coffee. “Ready for dawn?” Take 15% off through June 7. Shop now.');
  await page.getByRole('button', { name: 'Create ad' }).click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Cedar coffee');
  await expect(page.getByLabel('Creative type')).toHaveValue('still');
  await expect(page.getByLabel('Canvas size')).toHaveValue('square');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Ready for dawn?');
  await expect(page.getByLabel('Supporting text')).toHaveValue('Take 15% off through June 7.');
  await expect(page.getByLabel('Call to action')).toHaveValue('Shop now');
});

test('manual canvas and creative type take precedence over later instructions in a brief', async ({ page }) => {
  await page.goto('/');
  const brief = page.getByLabel('Campaign brief');
  const size = page.getByLabel('Canvas size');
  const kind = page.getByLabel('Creative type', { exact: true });
  await brief.fill('Create a 12-second 9:16 video ad for Cedar coffee.');
  await expect(size).toHaveValue('story');
  await expect(kind).toHaveValue('video');
  await size.selectOption('square');
  await kind.selectOption('animation');
  await brief.fill('Create a 12-second 16:9 video ad for Cedar coffee.');
  await expect(size).toHaveValue('square');
  await expect(kind).toHaveValue('animation');
  await page.getByRole('button', { name: 'Create ad' }).click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Cedar coffee');
  await expect(size).toHaveValue('square');
  await expect(kind).toHaveValue('animation');
  await page.getByRole('button', { name: 'Motion', exact: true }).click();
  await expect(page.getByLabel('Full duration')).toHaveValue('12');
});
test('each category supports every creative type and a chosen look respects the brief, upload and link', async ({
  page,
}, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  const brief = 'Create an ad for Cedar coffee with 15% off through June 7. “Ready for dawn?” Shop now.';
  await page.getByLabel('Campaign brief').fill(brief);
  await page.getByLabel('Canvas size').selectOption('feed');
  await page.locator('input[type=file][aria-label="Attach media"]').setInputFiles('public/campaign/coast.webp');
  await expect(button('Remove coast.webp')).toBeVisible();
  await button('Use product link').click();
  await page.getByLabel('Product page').fill('https://example.test/coffee');
  await button('Use as destination link').click();
  await button('Media library').click();
  await button('Create').click();
  await expect(page.getByLabel('Campaign brief')).toHaveValue(brief);
  await expect(button('Remove coast.webp')).toBeVisible();
  await button('View all').click();
  await expect(page.locator('button.vc-tile')).toHaveCount(29);
  await button('Templates').click();
  const filter = page.getByLabel('Filter by industry');
  const tile = page.getByTitle('Use Electric reveal template');
  for (const name of ['Stills', 'Videos', 'Animations']) {
    await button(name).click();
    await expect(page.locator('button.vc-tile')).toHaveCount(29);
    await filter.selectOption('Automotive');
    await expect(tile).toBeVisible();
    await filter.selectOption('Healthcare & life sciences');
    await expect(page.getByTitle('Use Patient welcome template')).toBeVisible();
    await filter.selectOption('');
  }
  await filter.selectOption('Automotive');
  await expectNoSeriousViolations(page, info, { label: 'browse with a brief' });
  await tile.click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Cedar coffee');
  await expect(page.getByLabel('Canvas size')).toHaveValue('feed');
  await expect(page.getByLabel('Creative type', { exact: true })).toHaveValue('animation');
  await expect(page.getByLabel('Destination URL')).toHaveValue('https://example.test/coffee');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Ready for dawn?');
  await expect(page.getByLabel('Supporting text')).toHaveValue('15% off through June 7');
  await page.getByText('Creative brief', { exact: true }).click();
  await expect(page.getByLabel('Industry')).toHaveValue('Food & beverage');
  await button('Media').click();
  await expect(button('Use coast.webp')).toHaveAttribute('aria-pressed', 'true');
  await button('Back to campaigns').click();
  await page
    .getByRole('navigation', { name: 'Creative tools' })
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  await expect(page.getByLabel('Campaign brief')).toHaveValue('');
  await expect(button('Remove coast.webp')).toHaveCount(0);
});
