import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { parseRows } from '../src/campaign/batch';
import { FORMATS, formats } from '../src/campaign/model';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function download(page: Page, info: TestInfo, label: string) {
  const modal = page.getByRole('dialog');
  const result = Promise.race([
    page.waitForEvent('download', { timeout: 45000 }),
    modal
      .getByRole('alert')
      .waitFor({ timeout: 45000 })
      .then(async () => {
        throw new Error(await modal.getByRole('alert').innerText());
      }),
  ]);
  await button(page, 'Download ' + label).click();
  const file = await result;
  const path = info.outputPath(file.suggestedFilename());
  await file.saveAs(path);
  await expect(page.getByRole('dialog', { name: 'Export ready' })).toBeVisible();
  return path;
}

async function loadCsv(page: Page, kind: string, csv: string, count: number) {
  await button(page, kind).click();
  await page
    .locator('input[type=file][aria-label="Choose CSV"]')
    .setInputFiles({ name: 'campaign.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await button(page, 'Import ' + count + ' rows').click();
}

test('localized display and social packages have distinct files, measured dimensions, copy and stable variant keys', async ({
  page,
}, info) => {
  test.setTimeout(100000);
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Destination URL').fill('https://example.test/scent?ad=rose&source=display');
  await button(page, 'Variants').click();
  await loadCsv(
    page,
    'Import catalog CSV',
    'key,headline,body,cta,locale,link,alt\nParis,Un parfum,Bois de rose,Découvrir,fr,https://example.test/fr,Flacon rose\nRoma,Aria fresca,Rose e cedro,Scopri,IT,https://example.test/it,Bottiglia di profumo',
    2,
  );
  await button(page, 'Export variants').click();
  await page.getByLabel('File format').selectOption('png');
  await button(page, 'All sizes').click();
  await page.getByText('Include original and all 2 variants').click();
  await expect(page.getByText('36 creatives · ZIP')).toBeVisible();
  const file = await download(page, info, 'ZIP');
  const zip = await JSZip.loadAsync(await readFile(file));
  const manifest = await zip.file('manifest.csv')!.async('string');
  const rows = parseRows(manifest);
  expect(rows).toHaveLength(36);
  expect(Object.keys(zip.files)).toHaveLength(37);
  const expected = formats.map((key) => FORMATS[key].w + 'x' + FORMATS[key].h).sort();
  for (const key of ['Original', 'Paris', 'Roma']) {
    const subset = rows.filter((row) => row.key === key);
    expect(subset.map((row) => row.width + 'x' + row.height).sort()).toEqual(expected);
    for (const row of subset) {
      const data = await zip.file(row.filename)!.async('nodebuffer');
      expect(data.subarray(1, 4).toString()).toBe('PNG');
      expect([data.readUInt32BE(16), data.readUInt32BE(20), data.length]).toEqual([
        Number(row.width),
        Number(row.height),
        Number(row.bytes),
      ]);
      expect(row.social_copy).toContain(row.url);
      expect(row.social_copy).toContain(row.headline);
      if (key === 'Paris') {
        expect(row.social_copy).toContain('Découvrir');
        expect(row.alt).toBe('Flacon rose');
        expect(row.url).toBe('https://example.test/fr');
      }
      if (key === 'Roma') expect(row.url).toBe('https://example.test/it');
    }
  }
  await page.keyboard.press('Escape');
  await loadCsv(
    page,
    'Import results',
    'key,impressions,clicks,spend,conversions,revenue\nParis,250,21,10,1,45\nRoma,200,17,16,2,120',
    2,
  );
  await button(page, 'Compare creatives').click();
  await page.getByLabel('Order by').selectOption('Return on ad spend');
  const best = page.locator('.vc-compare button').first();
  await expect(best).toContainText('Roma');
  await expect(best).toContainText('7.50×');
  await best.click();
  await button(page, 'Make a separate campaign').click();
  await expect(page.getByLabel('Campaign name')).toHaveValue(/Roma/);
  await expect(page.getByLabel('Destination URL')).toHaveValue('https://example.test/it');
  await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Aria fresca');
});

test('display animation has finite playback and its HTML5 companion preserves the link and all scenes', async ({
  page,
}, info) => {
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  await page.getByLabel('Canvas size').selectOption('rectangle');
  await page.getByLabel('Creative type').selectOption('animation');
  await button(page, 'Motion').click();
  await button(page, '6s').click();
  await button(page, 'Export').click();
  await page.getByLabel('File format').selectOption('html');
  await expect(button(page, 'Download HTML5 ad')).toBeDisabled();
  await page.keyboard.press('Escape');
  await button(page, 'Copy').click();
  const url = 'https://example.test/zest?fruit=orange&ref=display';
  await page.getByLabel('Destination URL').fill(url);
  await button(page, 'Export').click();
  await page.getByLabel('File format').selectOption('gif');
  const gif = await download(page, info, 'Animated GIF');
  const stats = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', gif], { encoding: 'utf8' }),
  ).streams;
  expect(stats).toHaveLength(1);
  expect(stats[0]).toMatchObject({ codec_name: 'gif', width: 300, height: 250, nb_frames: '24' });
  expect(Number(stats[0].duration)).toBeCloseTo(6, 2);
  const frames = execFileSync('ffmpeg', ['-v', 'error', '-i', gif, '-f', 'framemd5', '-'], { encoding: 'utf8' });
  expect(
    new Set(
      frames
        .split('\n')
        .filter((row) => row.startsWith('0,'))
        .map((row) => row.split(',').at(-1)),
    ).size,
  ).toBeGreaterThan(5);
  await expect(page.getByText(/over the 150 KB target/)).toBeVisible();
  await button(page, 'Export another format').click();
  await page.getByText('Compact display GIF · 150 KB limit').click();
  const compact = await download(page,info,'Animated GIF');
  expect((await readFile(compact)).length).toBeLessThanOrEqual(150_000);
  const optimized=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',compact],{encoding:'utf8'})).streams[0];
  expect(optimized).toMatchObject({codec_name:'gif',width:300,height:250,nb_frames:'3'});
  expect(Number(optimized.duration)).toBeCloseTo(6,2);
  await button(page, 'Export another format').click();
  await page.getByLabel('File format').selectOption('html');
  const html = await download(page, info, 'HTML5 ad');
  const zip = await JSZip.loadAsync(await readFile(html));
  const index = await zip.file('index.html')!.async('string');
  expect(index).not.toContain('<script');
  expect(Object.keys(zip.files)).toHaveLength(4);
  const display = await page.context().newPage();
  await display.emulateMedia({ reducedMotion: 'no-preference' });
  await display.route('https://preview.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const asset = zip.file(path);
    if (!asset) return route.abort();
    return route.fulfill({
      body: await asset.async('nodebuffer'),
      contentType: path.endsWith('.html') ? 'text/html' : 'image/jpeg',
    });
  });
  await display.goto('https://preview.test/index.html');
  await expect(display.getByRole('link')).toHaveAttribute('href', url);
  await expect(display.locator('meta[name="ad.size"]')).toHaveAttribute('content', 'width=300,height=250');
  expect(
    await display.locator('img').evaluateAll((list) => list.map((el) => (el as HTMLImageElement).naturalWidth)),
  ).toEqual([300, 300, 300]);
  const last = display.locator('img').last();
  await expect(last).toHaveCSS('opacity', '0');
  await display.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  await expect(last).toHaveCSS('opacity', '1');
  await display.close();
});

test('a catalog with custom headings can drive its own clickable ad without a global URL',async({page},info)=>{
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page,'Variants').click();
  await button(page,'Import catalog CSV').click();
  await page.locator('input[type=file][aria-label="Choose CSV"]').setInputFiles({
    name:'client-feed.csv',mimeType:'text/csv',
    buffer:Buffer.from('Item Code,Tag Line,Client Page,Image Description\nrose-1,The rose collection,https://example.test/rose,Perfume on silk'),
  });
  await expect(page.getByText('Choose a column for headline.')).toBeVisible();
  await page.getByLabel('Column for key').selectOption('item code');
  await page.getByLabel('Column for headline').selectOption('tag line');
  await page.getByLabel('Column for url').selectOption('client page');
  await button(page,'Import 1 row').click();
  await expect(page.getByLabel('Variant destination URL')).toHaveValue('https://example.test/rose');
  await button(page,'Export variants').click();
  await page.getByLabel('File format').selectOption('html');
  const all=page.getByText('Include original and all 1 variant');
  await all.click();
  await expect(button(page,'Download ZIP')).toBeDisabled();
  await all.click();
  const out=await download(page,info,'HTML5 ad');
  const zip=await JSZip.loadAsync(await readFile(out));
  const markup=await zip.file('index.html')!.async('text');
  expect(markup).toContain('href="https://example.test/rose"');
  expect(markup).toContain('aria-label="Perfume on silk"');
});

test('reframing a vertical ad leaves the square layout untouched and the image can be relinked',async({page})=>{
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page,'Media').click();
  const select=page.getByLabel('Canvas size');
  const zoom=page.getByRole('slider',{name:'Zoom'});
  await select.selectOption('story');
  await page.getByText('Adjust only Story').click();
  await zoom.press('End');
  await expect(zoom).toHaveValue('3');
  await select.selectOption('square');
  await expect(zoom).toHaveValue('1');
  await button(page,'Fit entire image').click();
  await select.selectOption('story');
  await expect(zoom).toHaveValue('3');
  await expect(button(page,'Fill')).toHaveAttribute('aria-pressed','true');
  await page.getByText('Adjust only Story').click();
  await expect(zoom).toHaveValue('1');
  await expect(button(page,'Fit entire image')).toHaveAttribute('aria-pressed','true');
});
