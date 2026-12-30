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
  const compact = await download(page, info, 'Animated GIF');
  expect((await readFile(compact)).length).toBeLessThanOrEqual(150_000);
  const optimized = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', compact], { encoding: 'utf8' }),
  ).streams[0];
  expect(optimized).toMatchObject({ codec_name: 'gif', width: 300, height: 250, nb_frames: '3' });
  expect(Number(optimized.duration)).toBeCloseTo(6, 2);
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

test('a catalog with custom headings can drive its own clickable ad without a global URL', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page, 'Variants').click();
  await button(page, 'Import catalog CSV').click();
  await page.locator('input[type=file][aria-label="Choose CSV"]').setInputFiles({
    name: 'client-feed.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Item Code,Tag Line,Client Page,Image Description\nrose-1,The rose collection,https://example.test/rose,Perfume on silk',
    ),
  });
  await expect(page.getByText('Choose a column for headline.')).toBeVisible();
  await page.getByLabel('Column for key').selectOption('item code');
  await page.getByLabel('Column for headline').selectOption('tag line');
  await page.getByLabel('Column for url').selectOption('client page');
  await button(page, 'Import 1 row').click();
  await expect(page.getByLabel('Variant destination URL')).toHaveValue('https://example.test/rose');
  await button(page, 'Export variants').click();
  await page.getByLabel('File format').selectOption('html');
  const all = page.getByText('Include original and all 1 variant');
  await all.click();
  await expect(button(page, 'Download ZIP')).toBeDisabled();
  await all.click();
  const out = await download(page, info, 'HTML5 ad');
  const zip = await JSZip.loadAsync(await readFile(out));
  const markup = await zip.file('index.html')!.async('text');
  expect(markup).toContain('href="https://example.test/rose"');
  expect(markup).toContain('aria-label="Perfume on silk"');
});

test('export only the chosen rows, preserving order, file numbers and individual links', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page, 'Variants').click();
  await loadCsv(
    page,
    'Import catalog CSV',
    'key,headline,url\nA,One,https://example.test/1\nB,Two,\nC,Three,https://example.test/3',
    3,
  );
  await button(page, 'Export variants').click();
  await page.getByLabel('File format').selectOption('html');
  await button(page, 'Choose specific creatives').click();
  await button(page, 'Variants only').click();
  await expect(button(page, 'Download ZIP')).toBeDisabled();
  await button(page, 'Clear').click();
  await expect(page.getByText('Choose at least one creative.')).toBeVisible();
  const choices = page.getByRole('group', { name: 'Selected creatives' });
  for (const key of ['C', 'A']) await choices.getByText(key, { exact: true }).click();
  await expect(page.getByText('2 creatives · ZIP')).toBeVisible();
  await button(page, 'Preview selected sizes').click();
  await page.getByLabel('Preview creative').selectOption('C');
  await expect(page.getByLabel('Preview creative').locator('option')).toHaveText(['A', 'C']);
  const out = await download(page, info, 'ZIP');
  const zip = await JSZip.loadAsync(await readFile(out));
  const rows = parseRows(await zip.file('manifest.csv')!.async('string'));
  expect(rows.map((row) => row.key)).toEqual(['A', 'C']);
  expect(rows[0].filename).toContain('-002-');
  expect(rows[1].filename).toContain('-004-');
  for (const row of rows) {
    const creative = await JSZip.loadAsync(await zip.file(row.filename)!.async('nodebuffer'));
    expect(await creative.file('index.html')!.async('string')).toContain(row.url);
  }
});

test('reframing a vertical ad leaves the square layout untouched and the image can be relinked', async ({ page }) => {
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await button(page, 'Media').click();
  const select = page.getByLabel('Canvas size');
  const zoom = page.getByRole('slider', { name: 'Zoom' });
  await select.selectOption('story');
  await page.getByText('Adjust only Story').click();
  await zoom.press('End');
  await expect(zoom).toHaveValue('3');
  await select.selectOption('square');
  await expect(zoom).toHaveValue('1');
  await button(page, 'Fit entire image').click();
  await select.selectOption('story');
  await expect(zoom).toHaveValue('3');
  await expect(button(page, 'Fill')).toHaveAttribute('aria-pressed', 'true');
  await page.getByText('Adjust only Story').click();
  await expect(zoom).toHaveValue('1');
  await expect(button(page, 'Fit entire image')).toHaveAttribute('aria-pressed', 'true');
});

test('trimmed footage loops its own spoken track and image together on export', async ({ page }, info) => {
  test.setTimeout(95000);
  const clip = info.outputPath('spoken.webm');
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x240:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'flite=text=See the summer collection today:voice=slt,apad=whole_dur=2',
    '-c:v',
    'libvpx-vp9',
    '-threads',
    '2',
    '-deadline',
    'realtime',
    '-c:a',
    'libopus',
    '-ar',
    '48000',
    '-t',
    '2',
    clip,
  ]);
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Canvas size').selectOption('rectangle');
  await page.getByLabel('Creative type').selectOption('video');
  await button(page, 'Motion').click();
  await page.getByLabel('Full duration').press('Home');
  await page.getByLabel('Entrance and movement').selectOption('None');
  await button(page, 'Media').click();
  await page.locator('input[type=file][aria-label="Upload visual"]').setInputFiles(clip);
  const start = page.getByRole('slider', { name: 'Clip start' });
  const end = page.getByRole('slider', { name: 'Clip end' });
  await expect(end).toBeVisible({ timeout: 16000 });
  const setRange = (input: typeof start, n: number) =>
    input.evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(value));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, n);
  await setRange(start, 0.3);
  await setRange(end, 1.3);
  await expect(start).toHaveValue('0.3');
  await expect(end).toHaveValue('1.3');
  await page.getByText('Use original clip audio').click();
  await button(page, 'Play preview').click();
  await expect(button(page, 'Pause preview')).toBeVisible();
  await button(page, 'Pause preview').click();
  await button(page, 'Export').click();
  await expect(page.getByRole('dialog')).toContainText('Clip audio');
  const path = await download(page, info, 'Video');
  const streams = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', path], {
      encoding: 'utf8',
    }),
  ).streams;
  const video = streams.find((row: { codec_type: string }) => row.codec_type === 'video');
  expect([video.width, video.height, video.nb_read_frames]).toEqual([300, 250, '90']);
  const audio = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    path,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-f',
    's16le',
    '-',
  ]);
  const samples = new Int16Array(audio.buffer, audio.byteOffset, audio.byteLength / 2);
  expect(samples.length).toBeGreaterThanOrEqual(47900);
  function difference(values: ArrayLike<number>, a: number, b: number, length: number) {
    let delta = 0;
    for (let i = 0; i < length; i++) delta += Math.abs(values[i + a] - values[i + b]);
    return delta / length;
  }
  // The 1-second trim should repeat twice. Compare each stream against an
  // off-cycle window too so silence and frozen frames cannot make this pass.
  expect(difference(samples, 2000, 18000, 12000)).toBeLessThan(difference(samples, 2000, 10000, 12000) * 0.65);
  const pixels = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    path,
    '-an',
    '-vf',
    'scale=60:50',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-',
  ]);
  expect(difference(pixels, 3000 * 10, 3000 * 40, 3000 * 10)).toBeLessThan(
    difference(pixels, 3000 * 10, 3000 * 25, 3000 * 10) * 0.7,
  );
});

test('a still exported from a later scene matches the frame preview and the package copy', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  const last = page.getByRole('group', { name: 'Scene timeline' }).getByRole('button').nth(2);
  await last.click();
  await page.getByRole('textbox', { name: 'Headline', exact: true }).fill('Summer menu');
  await page.getByLabel('Supporting text').fill('Try the summer selection.');
  await button(page, 'Media').click();
  await button(page, 'Use Solid color').click();
  await button(page, 'Export').click();
  await page.getByLabel('File format').selectOption('png');
  await page.getByLabel('Export frame').fill('13.25');
  await page.getByLabel('Package with copy and file details').check();
  await button(page, 'Preview selected sizes').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.vc-proof canvas')).toBeVisible();
  await expect(dialog.locator('.vc-proof .vc-loading')).toHaveCount(0);
  const pixel = await dialog.locator('.vc-proof canvas').evaluate((el: HTMLCanvasElement) => {
    return [...el.getContext('2d')!.getImageData(1, 1, 1, 1).data];
  });
  const file = await download(page, info, 'ZIP');
  const zip = await JSZip.loadAsync(await readFile(file));
  const [row] = parseRows(await zip.file('manifest.csv')!.async('string'));
  expect(row.scene).toBe('3');
  expect(row.frame_seconds).toBe('13.25');
  expect(row.headline).toBe('Summer menu');
  expect(row.body).toBe('Try the summer selection.');
  expect(row.social_copy).toContain('Summer menu');
  expect(row.social_copy).not.toContain('Bright by nature');
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const img = await loadImage(await zip.file(row.filename)!.async('nodebuffer'));
  const ctx = createCanvas(img.width, img.height).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const actual = ctx.getImageData(1, 1, 1, 1).data;
  for (let i = 0; i < 4; i++) expect(Math.abs(actual[i] - pixel[i])).toBeLessThanOrEqual(2);
});
