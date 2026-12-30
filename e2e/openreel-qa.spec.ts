import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { expectNoSeriousViolations } from './support/axe';
import { inspectReturnedFrames } from './support/masterReview';
import { signIn } from './support/studio';
import { voiceAndCues } from './support/openreel';
import { parseEditReturn, publicEdit } from '../src/utils/editReturn';

test('a low-bitrate edit stays blocked until an optimized copy passes File QA', async ({ page }, info) => {
  test.setTimeout(240000);
  if (process.env.E2E_BASE_URL) throw new Error('Run this exercise on a scratch workspace.');
  const withManifest = process.env.VERIO_OPENREEL_PROOF === 'layered';
  const actual = withManifest || process.env.VERIO_OPENREEL_PROOF === '1';
  const file = actual ? 'build/openreel-validation/openreel-check.mp4' : info.outputPath('under-target.mp4');
  if (!actual) {
    // Exercise the same rejection and repair in CI without a third-party app.
    const { wav } = await voiceAndCues(info);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-loop',
      '1',
      '-framerate',
      '30',
      '-i',
      'public/campaign/coast.webp',
      '-i',
      wav,
      '-t',
      '30',
      '-vf',
      'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920',
      '-af',
      'volume=-12dB',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      '-threads',
      '4',
      '-crf',
      '29',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      file,
    ]);
  }
  const hash = async () =>
    createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  const before = await hash();
  let attempts = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/campaigns/encode') attempts++;
  });
  const encode: string[] = [],
    uploads: string[] = [],
    rejected: string[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname === '/api/campaigns/encode') encode.push(url.search);
    if (url.pathname === '/api/media/upload') uploads.push(url.search);
    if (url.pathname.endsWith('/provenance') && response.status() === 404) rejected.push(url.pathname);
  });
  await signIn(page, 'editor', { campaigns: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page
    .getByRole('navigation', { name: 'Creative tools' })
    .getByRole('button', { name: 'Publish', exact: true })
    .click();
  await button('Upload video').click();
  const upload = page.getByRole('dialog', { name: 'Upload a finished video' });
  await upload.getByLabel('Choose external video file').setInputFiles(file);
  await upload.getByText(/Bringing back an edit/).click();
  const manifest = withManifest
    ? await readFile('build/openreel-validation/manifest.json')
    : Buffer.from(
        JSON.stringify(publicEdit('Coast · Delivery check', 'Explore the coast.', 'Dates subject to availability.')),
      );
  const copy = parseEditReturn(manifest.toString('utf8'));
  await upload.getByLabel('Editing manifest', { exact: true }).setInputFiles({
    name: 'manifest.json',
    mimeType: 'application/json',
    buffer: manifest,
  });
  await button('Use this title and copy').click();
  await upload.getByLabel('Edited with (optional)').fill(actual ? 'OpenReel' : 'External editor');
  await expect(upload.getByLabel('Optimize volume and bitrate')).not.toBeChecked();
  await button('Upload & check edit').click();
  const bitrate = page.locator('[data-check-id="bin-bitrate"]');
  const loudness = page.locator('[data-check-id="bin-loudness"]');
  await expect(bitrate).toHaveAttribute('data-passed', 'false', { timeout: 95000 });
  await expect(page.getByTestId('proceed-to-publish-button')).toHaveCount(0);
  await expect(page.getByTestId('file-check')).toHaveCount(11);
  await expect(page.getByTestId('stage4-next-action')).toContainText('Replace video');
  await expect(page.getByTestId('qa-edit-advice')).toContainText('Optimize volume and bitrate');
  expect(encode).toEqual([]);
  await page.screenshot({ path: info.outputPath('blocked-upload.png') });
  const previous = await page.getByTestId('file-checks').innerText();
  await page.getByTestId('stage4-next-action').click();
  const replace = page.getByRole('dialog', { name: 'Upload external video' });
  await expect(replace.getByLabel('Target topic')).toContainText(copy.title);
  await replace.getByLabel('Choose external video file').setInputFiles(file);
  await replace.getByLabel('Created with (optional)').fill(actual ? 'OpenReel' : 'External editor');
  const optimize = replace.getByLabel('Optimize volume and bitrate');
  const normalize = replace.getByLabel('Normalize to 1080');
  await normalize.check();
  await optimize.check();
  await expect(normalize).not.toBeChecked();
  // A dropped response must leave the original, its failed checks and the
  // destination intact. Only the explicit retry is allowed to upload a copy.
  const target = await replace.getByLabel('Target topic').inputValue();
  await page.route('**/api/campaigns/encode', (route) => route.abort('connectionreset'), { times: 1 });
  await button('Upload & audit video').press('Enter');
  const retry = replace.getByRole('button', { name: 'Retry optimization & upload' });
  const notice = replace.getByRole('alert');
  await expect(notice).toContainText('Your file and settings are still selected.');
  await expect(retry).toBeFocused();
  await expect(replace.getByText(basename(file), { exact: true })).toBeVisible();
  await expect(replace.getByLabel('Target topic')).toHaveValue(target);
  await expect(replace.getByLabel('Created with (optional)')).toHaveValue(actual ? 'OpenReel' : 'External editor');
  await expect(optimize).toBeChecked();
  await expect(normalize).not.toBeChecked();
  await expect(page.getByTestId('proceed-to-publish-button')).toHaveCount(0);
  await expect(bitrate).toHaveAttribute('data-passed', 'false');
  await expect(loudness).toHaveAttribute('data-passed', 'false');
  expect(uploads).toHaveLength(1);
  expect(encode).toEqual([]);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(notice).toBeInViewport({ ratio: 1 });
  // The previous upload notification can still be on screen. A box inside
  // the viewport can have its right edge covered by that notification.
  expect(await notice.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((x) => el.contains(document.elementFromPoint(left + x * width, top + height / 2)));
  })).toBe(true);
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click({ trial: true });
  await page.screenshot({ path: info.outputPath('interrupted-optimization.png') });
  await expectNoSeriousViolations(page, info, { label: 'interrupted optimization' });
  expect(attempts).toBe(1);
  await page.setViewportSize(viewport);
  await retry.press('Enter');
  await expect(replace.getByText('Optimizing a copy', { exact: false })).toBeVisible();
  await expect(replace).toBeHidden({ timeout: 110000 });
  await expect(bitrate).toHaveAttribute('data-passed', 'true');
  await expect(loudness).toHaveAttribute('data-passed', 'true');
  await expect(page.getByTestId('file-check')).toHaveCount(11);
  await expect(page.getByTestId('qa-manual-review')).toContainText('Safe zones');
  await expect(page.getByTestId('proceed-to-publish-button')).toBeEnabled({ timeout: 19000 });
  await expect(page.getByTestId('qa-edit-advice')).toHaveCount(0);
  await page.getByText('Show every file check').click();
  await writeFile(
    info.outputPath('measured.txt'),
    previous + '\n\nOptimized\n' + (await page.getByTestId('file-checks').innerText()),
  );
  await page.screenshot({ path: info.outputPath('optimized-upload.png') });
  expect(attempts).toBe(2);
  expect(encode).toEqual(['']);
  expect(uploads).toHaveLength(2);
  expect(uploads[1]).toContain('optimized.mp4');
  expect(uploads.map((q) => new URLSearchParams(q).get('topicCode'))[0]).toBe(
    new URLSearchParams(uploads[1]).get('topicCode'),
  );
  expect(uploads[1]).not.toContain('campaign=');
  expect(rejected).toEqual([]);
  expect(await hash()).toEqual(before);
  const link = page
    .getByRole('region', { name: 'Uploaded 9:16 master player' })
    .getByRole('link', { name: 'Download' });
  const dl = await page.request.get((await link.getAttribute('href'))!);
  expect(dl.ok()).toBeTruthy();
  await writeFile(info.outputPath('optimized.mp4'), await dl.body());

  await inspectReturnedFrames(page, info, info.outputPath('optimized.mp4'));
  expect(uploads).toHaveLength(2);
  expect(encode).toEqual(['']);

  // Switching from a rejected master to its repaired copy must keep the
  // public text and disclosure without connecting or choosing any channel.
  await expect(page.locator('[data-testid="file-check"][data-status=not_assessed]')).toHaveCount(3);
  await expect(page.locator('[data-testid="file-check"][data-passed=true]')).toHaveCount(8);
  await page.getByTestId('proceed-to-publish-button').click();
  const firstLine = copy.publicCopy.trim().split(/\r?\n/)[0] || copy.title;
  for (const id of ['youtube', 'tiktok', 'instagram', 'facebook']) {
    const card = page.getByTestId('platform-card-' + id);
    await expect(card).toContainText(firstLine);
    if (copy.requiredWording) await expect(card).toContainText(copy.requiredWording);
    await expect(card).toContainText('Not connected');
  }
  await page.screenshot({ path: info.outputPath('repaired-drafts.png') });
});
