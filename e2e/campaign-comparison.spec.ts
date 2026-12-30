import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { FORMATS, formats } from '../src/campaign/model';
import { expectNoSeriousViolations } from './support/axe';
import { signIn } from './support/studio';
import { guideCamera } from './support/verioCapture';

const image = (where: Locator) =>
  where.locator('canvas').evaluate((el: HTMLCanvasElement) => el.toDataURL());

test('two placements share one playhead and one voice through expansion, resizing and return', async ({ page }, info) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.addInitScript(() => {
    const heard = new Set<HTMLMediaElement>();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.muted && this.volume > 0) heard.add(this);
      return play.call(this);
    };
    Object.assign(window, { heard });
  });
  const heard = () => page.evaluate(() => {
    const items = Array.from((window as Window & { heard?: Set<HTMLMediaElement> }).heard ?? []);
    return [items.length, items.filter((item) => !item.paused).length];
  });
  const voice = info.outputPath('voice.wav');
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'flite=text=Bright by nature. Fresh citrus and a little fizz.,apad',
    '-ar', '48000', '-t', '15', voice,
  ]);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const stage = page.locator('.vc-stage');
  const slider = stage.getByRole('slider', { name: 'Preview position' });
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  await stage.getByLabel('Canvas size').selectOption('rectangle');
  await button('Audio').click();
  await page.locator('input[type=file][aria-label="Upload voiceover"]').setInputFiles(voice);
  await expect(page.getByRole('slider', { name: 'Voiceover volume' })).toBeVisible();
  await expect(stage.locator('.vc-loading')).toHaveCount(0);
  await slider.fill('1.5');
  const inline = await image(page.locator('.vc-canvas'));
  const open = button('Compare placements');
  await expect(open).toBeInViewport({ ratio: 1 });
  await open.press('Enter');
  const modal = page.getByRole('dialog');
  const primary = modal.getByRole('region', { name: 'Current placement' });
  const secondary = modal.getByRole('region', { name: 'Other placement' });
  const size = modal.getByLabel('Comparison size');
  const position = modal.getByRole('slider', { name: 'Preview position' });
  await expect(position).toHaveValue('1.5');
  expect(await image(primary) === inline).toBe(true);
  await expect(size).toHaveValue('story');
  await expect(size.locator('option')).toHaveCount(formats.length - 1);
  for (const id of formats.filter((id) => id !== 'rectangle')) {
    await size.selectOption(id);
    const { w, h } = FORMATS[id];
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const canvas = secondary.locator('canvas');
    await expect(canvas).toHaveAttribute('width', String(Math.round(w * scale)));
    await expect(canvas).toHaveAttribute('height', String(Math.round(h * scale)));
    await expect(canvas).toBeInViewport({ ratio: 1 });
    await expect(position).toHaveValue('1.5');
    expect(await image(primary) === inline).toBe(true);
  }
  await size.selectOption('mobile');
  const other = await image(secondary);
  const safe = modal.getByRole('button', { name: 'Safe area' });
  await safe.click();
  expect(await image(primary) === inline).toBe(false);
  expect(await image(secondary) === other).toBe(false);
  await safe.click();
  await expect(position).toBeInViewport({ ratio: 1 });
  await modal.getByRole('button', { name: 'Play preview' }).click();
  await expect.poll(heard).toEqual([1, 1]);
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(1.8);
  // Simulate a late paint. The next frame must follow the real recording,
  // without seeking the voice back to the last picture.
  await page.evaluate(() => {
    const { heard } = window as Window & { heard?: Set<HTMLMediaElement> };
    const voice = Array.from(heard ?? []).find((item) => !item.paused);
    if (!voice) throw new Error('The voice stopped during comparison.');
    voice.currentTime = 9;
  });
  await expect.poll(async () => Number(await position.inputValue()), { timeout: 4000 }).toBeGreaterThanOrEqual(8.98);
  await modal.getByRole('button', { name: 'Pause preview' }).click();
  await expect.poll(heard).toEqual([1, 0]);
  await position.fill('6.8');
  const later = await image(primary);
  expect(later === inline).toBe(false);
  expect(await image(secondary) === other).toBe(false);
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await expect(slider).toHaveValue('6.8');
  expect(await image(page.locator('.vc-canvas')) === later).toBe(true);
  await button('Play preview').click();
  await expect.poll(heard).toEqual([1, 1]);
  await button('Large preview').click();
  await expect(modal.getByRole('button', { name: 'Pause preview' })).toBeVisible();
  await modal.getByRole('button', { name: 'Compare placements' }).click();
  await expect(size).toHaveValue('story');
  await modal.getByRole('button', { name: 'Pause preview' }).click();
  await expect.poll(heard).toEqual([1, 0]);
  await page.keyboard.press('Escape');
  await expect(button('Large preview')).toBeFocused();
  await expect(page.getByLabel('Canvas size')).toHaveValue('rectangle');
});

test('an approved ad can be compared in a second size without writing a new version', async ({ page }, info) => {
  const camera = guideCamera(page, info);
  await camera.prepare();
  await signIn(page, 'editor', { campaigns: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByTitle('Use Fragrance launch template').click();
  // Create has its own size picker while the new template is being saved.
  const size = page.getByRole('region', { name: 'Canvas', exact: true }).getByLabel('Canvas size');
  await size.selectOption('feed');
  await expect(size).toHaveValue('feed');
  await button('Design').click();
  await page.getByLabel('Required disclosure').fill('Available at participating locations.');
  await button('Review').click();
  await button('Approve this version').click();
  const approved = button('Version history · Approved');
  await expect(approved).toBeVisible();
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/campaigns') && !['GET', 'HEAD'].includes(request.method())) writes.push(path);
  });
  await button('Compare placements').click();
  const modal = page.getByRole('dialog');
  await expect(modal.locator('canvas')).toHaveCount(2);
  await expect(modal.getByText('Available at participating locations.', { exact: true })).toBeVisible();
  await expect(modal.getByLabel('Comparison size')).toHaveValue('story');
  await expect(modal.locator('.vc-loading')).toHaveCount(0);
  await expect(modal.getByRole('slider')).toHaveCount(0);
  await expectNoSeriousViolations(page, info, { label: 'Compare placements' });
  await camera.take('26-compare-placements');
  await page.screenshot({ path: info.outputPath('placement-comparison.png') });
  await page.setViewportSize({ width: 1024, height: 720 });
  await modal.getByLabel('Comparison size').selectOption('wide');
  await modal.getByRole('button', { name: 'Safe area' }).click();
  expect(await modal.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
  await page.screenshot({ path: info.outputPath('placement-laptop.png') });
  await modal.getByRole('button', { name: 'Close dialog' }).click();
  await expect(approved).toBeVisible();
  await expect(size).toHaveValue('feed');
  expect(writes).toEqual([]);
});
