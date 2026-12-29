import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { ensureStoryboardApproved, openStoryboardPanel, openStage, signIn } from './support/studio';
import { compareMaster } from './support/previewParity';

async function withBoard(browser: Browser, page: Page, exercise: (code: string) => Promise<void>) {
  const code = await createSampleCopyTopic(browser, 'Frame inspection');
  try {
    await signIn(page);
    await selectTopic(page, code);
    await exercise(code);
  } finally {
    await removeSampleCopyTopic(browser, code);
  }
}

test('seek a decoded film forward and back, step in frames and save the displayed picture', async ({
  browser,
  page,
}) => {
  test.setTimeout(120000);
  await withBoard(browser, page, async (code) => {
    // A silent two-colour film of known length. No provider requests.
    const moviePath = test.info().outputPath('silent-colours.webm');
    execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=180x320:r=10:d=12',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=180x320:r=10:d=12',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0',
      '-c:v',
      'libvpx-vp9',
      '-g',
      '10',
      '-threads',
      '2',
      '-speed',
      '7',
      '-an',
      '-f',
      'webm',
      moviePath,
    ]);
    const movie = await readFile(moviePath);
    await page.route(`**/api/media/timeline/${code}`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: {
          ...body,
          picture: { filename: 'verified-film.webm', versionId: 9, filmSec: 24, sync: { inSync: true, reason: null } },
        },
      });
    });
    await page.route(`**/api/media/download/${code}/verified-film.webm`, (route) => {
      const match = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '');
      if (!match) return route.fulfill({ contentType: 'video/webm', body: movie });
      const start = Number(match[1]),
        end = Math.min(movie.length - 1, Number(match[2] || movie.length - 1));
      return route.fulfill({
        status: 206,
        contentType: 'video/webm',
        headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${movie.length}` },
        body: movie.subarray(start, end + 1),
      });
    });
    await openStage(page, 'AI Animator');
    const panel = page.getByTestId('video-preview');
    const slider = panel.getByLabel('Preview position');
    const canvas = panel.getByTestId('preview-canvas');
    const film = panel.locator('video');
    await expect(slider).toBeVisible();
    const inspect = async (seconds: number, blue: boolean) => {
      await slider.fill(String(seconds));
      await expect(canvas).toHaveAttribute('data-frame', String(seconds * 30));
      const [r, , b] = await canvas.evaluate((el: HTMLCanvasElement) =>
        Array.from(el.getContext('2d')!.getImageData(15, 1600, 1, 1).data),
      );
      expect(blue ? b - r : r - b).toBeGreaterThan(190);
      expect(await film.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeCloseTo(seconds * 0.8, 2);
    };
    await inspect(20, true);
    await inspect(2, false);
    await panel.getByText(/Inspect frame 60/).click();
    await panel.getByRole('button', { name: 'Next frame' }).click();
    await expect(canvas).toHaveAttribute('data-frame', '61');
    await panel.getByRole('button', { name: 'Previous frame' }).click();
    await expect(canvas).toHaveAttribute('data-frame', '60');
    const save = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Save frame' }).click();
    const download = await save;
    expect(download.suggestedFilename()).toBe('verio-preview-frame-0060.png');
    expect(await download.failure()).toBeNull();
    await panel.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(2);
    expect(await film.evaluate((video: HTMLVideoElement) => [video.muted, video.playbackRate])).toEqual([true, 0.8]);
    await panel.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
  });
});

test('unsupported board lettering blocks paid work while local text and image replacement stay available', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  await withBoard(browser, page, async () => {
    await openStage(page, 'AI Animator');
    await openStoryboardPanel(page, 1);
    const pressed: string[] = [];
    await page.route(/\/api\/(pipeline\/panel|jobs(?:\/generate-video)?)$/, (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      pressed.push(route.request().url());
      return route.abort();
    });
    const field = page.getByLabel('On-screen text', { exact: true });
    const initial = await field.inputValue();
    await field.fill('こんにちは');
    await expect(page.getByTestId('video-preview')).toContainText('Scene 1 has text in Japanese');
    await expect(page.getByRole('button', { name: 'Illustrate panel', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Illustrate missing panels', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Replace image')).toBeEnabled();
    await expect(field).toBeEditable();
    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('generation-text-warning')).toContainText('Scene 1 has text in Japanese');
    await expect(page.getByRole('button', { name: 'Generate voiceover', exact: true })).toBeDisabled();
    await expect(page.getByTestId('generate-video')).toHaveCount(0);
    await page.getByTestId('generation-text-warning').getByRole('button', { name: 'Edit storyboard' }).click();
    await openStoryboardPanel(page, 1);
    await page.getByLabel('On-screen text', { exact: true }).fill(initial);
    await expect(page.getByRole('button', { name: 'Illustrate panel', exact: true })).toBeEnabled();
    await expect(page.getByTestId('preview-canvas')).toHaveAttribute('data-frame', '0');
    expect(pressed).toEqual([]);
  });
});

test('the desktop drawn preview matches a decoded 11-check master, including the chosen emblem', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(360000);
  await withBoard(browser, page, async () => {
    await openStage(page, 'AI Animator');
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await page.getByRole('checkbox', { name: /Include Verio corner emblem/ }).check();
    const render = page.getByTestId('render-master-button');
    await expect(render).toBeEnabled({ timeout: 30000 });
    await render.click();
    const notice = page.getByTestId('export-notice');
    await expect(notice).toHaveAttribute('data-severity', /success|error/, { timeout: 285000 });
    expect(await notice.getAttribute('data-severity'), await notice.innerText()).toBe('success');
    await expect(page.getByTestId('file-check')).toHaveCount(11);
    const link = page.locator('a[download][href*="/api/media/"]').first();
    await expect(link).toHaveAttribute('href', /\.mp4/);
    const mp4 = await page.request.get((await link.getAttribute('href'))!);
    expect(mp4.ok()).toBeTruthy();
    const file = info.outputPath('checked-master.mp4');
    await writeFile(file, await mp4.body());
    await openStage(page, 'AI Animator');
    await compareMaster(page, info, file, [0.5, 5.2, 20, 8.7, 25.9]);
  });
});
