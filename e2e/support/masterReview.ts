import { expect, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expectNoSeriousViolations } from './axe';

/** Both actions belong with the picture, above the persistent publish bar. */
export async function checkMasterFit(page: Page, info: TestInfo) {
  const original = page.viewportSize()!;
  for (const alert of await page.getByRole('button', { name: /^Dismiss (message|notification)$/ }).all()) {
    if (await alert.isVisible()) await alert.click({ timeout: 800 }).catch(() => undefined);
  }
  const inspect = page.getByRole('button', { name: 'Inspect frames' });
  await expect(inspect).toBeVisible();
  for (const [width, height] of [
    [1024, 720],
    [1280, 800],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const metrics = await inspect.evaluate((button) => {
      const tools = button.parentElement!;
      const section = button.closest('section')!;
      const picture = section.querySelector('video')!.getBoundingClientRect();
      const meta = section.querySelector('.ember-badge')!.getBoundingClientRect();
      const results = document.querySelector('[aria-label="File QA results table"]');
      const download = tools.querySelector('a')!.getBoundingClientRect();
      const check = button.getBoundingClientRect();
      const dock = document.querySelector('[data-testid="stage4-next-bar"]')!.getBoundingClientRect();
      return {
        pictureClearance: Math.floor(
          Math.min(picture.top - meta.bottom, tools.getBoundingClientRect().top - picture.bottom),
        ),
        qaOverflow: results ? results.scrollWidth - results.clientWidth : 0,
        beforeDock: Math.floor(dock.top - Math.max(picture.bottom, check.bottom, download.bottom)),
        pictureHeight: Math.floor(picture.height),
        overflow: Math.max(0, section.scrollWidth - section.clientWidth, tools.scrollWidth - tools.clientWidth),
      };
    });
    if (width === 1024 || metrics.beforeDock < 0 || metrics.pictureClearance < 0)
      await page.screenshot({ path: info.outputPath('master-' + width + '.png') });
    expect.soft(metrics.beforeDock, JSON.stringify({ width, height, metrics })).toBeGreaterThanOrEqual(0);
    expect.soft(metrics.pictureClearance, JSON.stringify({ width, height, metrics })).toBeGreaterThanOrEqual(0);
    expect.soft(metrics.qaOverflow).toBe(0);
    expect.soft(metrics.overflow).toBe(0);
    expect.soft(metrics.pictureHeight).toBeGreaterThan(240);
  }
  await page.setViewportSize(original);
}

/** Inspect the actual optimized 30-second file, including the frame boundary
 * that changed on the OpenReel round trip. No approval or upload is implied. */
export async function inspectReturnedFrames(page: Page, info: TestInfo, file: string) {
  const open = page.getByRole('button', { name: 'Inspect frames' });
  const modal = page.getByRole('dialog', { name: 'Inspect master frames' });
  const number = modal.getByRole('spinbutton', { name: 'Frame', exact: true });
  const button = (name: string) => modal.getByRole('button', { name, exact: true });
  const picture = modal.locator('canvas');
  const show = async (index: number) => {
    await expect(picture).toHaveAttribute('aria-label', 'Decoded master frame ' + index, { timeout: 15000 });
    await expect(number).toHaveValue(String(index));
    await expect(picture).toBeVisible();
  };
  await checkMasterFit(page, info);
  await open.click();
  await show(0);
  await expect(button('Previous frame')).toBeDisabled();
  await expect(modal).toContainText('1080 × 1920 · 900 frames');
  await button('Before 5 s').click();
  await show(149);
  await button('Last frame').click();
  await show(899);
  await expect(button('Next frame')).toBeDisabled();
  await number.fill('900');
  await expect(button('Save frame PNG')).toBeDisabled();
  await expect(picture).toBeHidden();
  await number.fill('655');
  await show(655);
  await expect(modal.locator('output')).toHaveText('00:21.833');
  await button('Next frame').click();
  await show(656);
  const guide = modal.getByLabel('Show safe zone and caption band');
  const bare = await picture.evaluate((c: HTMLCanvasElement) => c.toDataURL().split(',')[1]);
  await guide.check();
  await expect(modal.locator('.vm-viewer svg')).toBeVisible();
  await expectNoSeriousViolations(page, info, { label: 'master frame review' });
  await page.screenshot({ path: info.outputPath('inspected.png') });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 720 });
  const room = await modal.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
  expect(room).toEqual([0, 0]);
  await page.screenshot({ path: info.outputPath('inspected-laptop.png') });
  await page.setViewportSize(viewport);
  const saving = page.waitForEvent('download');
  await button('Save frame PNG').click();
  const png = await saving;
  expect(png.suggestedFilename()).toBe('verio-master-frame-0656.png');
  const path = info.outputPath(png.suggestedFilename());
  await png.saveAs(path);
  expect((await readFile(path)).equals(Buffer.from(bare, 'base64'))).toBe(true);

  // Independent decode in presentation order. Verify that a near-cut request
  // delivers the selected picture, not just a changing label or seek target.
  const decode = (source: string, filter: string) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-threads',
      '2',
      '-i',
      source,
      '-vf',
      filter + 'scale=180:320:flags=area',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      '-',
    ]);
  const expected = decode(file, 'select=eq(n\\,656),');
  const actual = decode(path, '');
  expect(actual.length).toBe(180 * 320 * 3);
  expect(expected.length).toBe(actual.length);
  const diff = actual.reduce((sum, v, i) => sum + Math.abs(v - expected[i]), 0) / actual.length;
  expect(diff, 'Master frame 656 differs from the FFmpeg decoded picture').toBeLessThan(4);
  await button('Previous frame').click();
  await show(655);
  const timeline = modal.getByRole('slider', { name: 'Master frame position' });
  await timeline.press('ArrowRight');
  await show(656);
  await number.fill('320');
  await number.fill('280');
  await button('Opening').click();
  await show(0);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(open).toBeFocused();
}
