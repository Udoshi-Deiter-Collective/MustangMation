import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';

test('visitors can play a vertical creative, export a still and reach sign-in', async ({page}, testInfo) => {
  const writes: string[] = [];
  page.on('request', req => {
    if (!['HEAD','GET'].includes(req.method()) && req.url().includes('/api/')) writes.push(req.url());
  });
  await page.goto('/');
  await expect(page.getByRole('heading', {level:1})).toHaveText('What are you advertising?');
  await expectNoSeriousViolations(page, testInfo, {label:'create',mode:'gate'});
  await page.getByTitle('Use Citrus splash template').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Citrus splash');
  const canvas = page.locator('.vc-canvas canvas');
  await expect(canvas).toBeVisible();
  await expectNoSeriousViolations(page, testInfo, {label:'campaign-editor',mode:'gate'});
  const capture = () => canvas.evaluate((node:HTMLCanvasElement) => node.toDataURL('image/webp',.1).slice(-320));
  const before = await capture();
  await page.getByRole('button',{name:'Play preview'}).click();
  await expect.poll(async () => Number(await page.getByLabel('Preview position').inputValue())).toBeGreaterThan(.6);
  await page.getByRole('button',{name:'Pause preview'}).click();
  expect(await capture()).not.toEqual(before);
  const text = page.getByRole('textbox',{name:'Headline',exact:true});
  await text.fill('An extra squeeze');
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  await expect(text).toHaveValue('Bright by nature.');
  await page.getByRole('button',{name:'Redo',exact:true}).click();
  await expect(text).toHaveValue('An extra squeeze');
  await page.getByRole('button',{name:'Export',exact:true}).click();
  await page.getByLabel('File format').selectOption('png');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button',{name:'Download PNG'}).click();
  const png = await readFile(await (await downloading).path());
  expect(png.subarray(1,4).toString()).toBe('PNG');
  expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([1080,1920]);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Back to campaigns'}).click();
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Continue to sign in'}).click();
  await expect(page.getByRole('heading',{name:'Sign in'})).toBeVisible();
  expect(writes).toEqual([]);
});

test('the single desktop workspace remains navigable on compact laptops with reduced motion',async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:1200,height:760});
  await page.goto('/');
  // The shared shell must not animate layout when a monitor resizes.
  await expect(page.locator('#root')).toHaveCSS('transition-duration','0s');
  const nav = page.getByRole('navigation',{name:'Creative tools'});
  await expect(nav).toBeVisible();
  await nav.getByRole('button',{name:'Templates'}).click();
  await page.getByRole('searchbox',{name:'Search templates'}).fill('fragrance');
  await page.getByTitle('Use Fragrance launch template').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue('Fragrance launch');
  await expect(page.getByRole('button',{name:'Export',exact:true})).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1200);
  await page.getByRole('button',{name:'Back to campaigns'}).click();
  await nav.getByRole('button',{name:'Brand kits'}).click();
  await expect(page.getByRole('heading',{name:'Brand kits',exact:true})).toBeVisible();
});
