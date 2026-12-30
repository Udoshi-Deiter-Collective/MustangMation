import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { studioCredentials } from './support/studio';

test('guest media transfers only on account confirmation and editable files always open as separate drafts', async ({
  page,
}, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const writes: string[] = [];
  page.on('request', (req) => {
    if (!['HEAD', 'GET'].includes(req.method()) && req.url().includes('/api/campaigns'))
      writes.push(new URL(req.url()).pathname);
  });
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  const title = 'Élan launch · guest copy';
  await page.getByLabel('Campaign name').fill(title);
  await button('Media').click();
  await page.locator('input[type=file][aria-label="Upload visual"]').setInputFiles('public/campaign/atelier.webp');
  await expect(button('Use atelier.webp')).toHaveAttribute('aria-pressed', 'true');
  await button('Save to account').click();
  const downloading = page.waitForEvent('download');
  await button('Download editable file').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.verio$/);
  const path = info.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  const data = await readFile(path);
  expect(data.subarray(0, 8).toString()).toBe('VERIO/1\n');
  expect(data.subarray(12 + data.readUInt32BE(8))).toEqual(await readFile('public/campaign/atelier.webp'));
  await button('Continue to sign in').click();
  const { email, password } = studioCredentials('editor');
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await button('Sign in').click();
  const dialog = page.getByRole('dialog', { name: 'Save to this account?' });
  await expect(dialog).toContainText(email);
  await expect(dialog).toContainText(title);
  expect(writes).toEqual([]);
  await button('Save to my account').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue(title);
  await button('Media').click();
  await expect(button('Use atelier.webp')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.getByLabel('Campaign name')).toHaveValue(title);
  await button('Back to campaigns').click();
  const open = page.locator('input[type=file][aria-label="Open .verio file"]');
  await open.setInputFiles({
    name: 'broken.verio',
    mimeType: 'application/octet-stream',
    buffer: data.subarray(0, data.length - 1),
  });
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('intact Verio Forge campaign');
  await button('Cancel').click();
  await open.setInputFiles(path);
  await button('Open as new draft').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue(title);
  await button('Back to campaigns').click();
  const uploads = writes.filter((v) => v === '/api/campaigns/assets');
  const saves = writes.filter((v) => v.startsWith('/api/campaigns/documents/'));
  expect(uploads).toHaveLength(2);
  expect(new Set(saves).size).toBe(2);
  await expect(page.getByText(title, { exact: true })).toHaveCount(2);
});
