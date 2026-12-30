import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { ensureStoryboardApproved, openStoryboardPanel, openStage, signIn } from './support/studio';
import { kitDownload } from './support/openreel';
import { parseSrt } from '../src/campaign/captions';
import { join } from 'node:path';
import { compareMaster, previewFilm } from './support/previewParity';

async function downloadDraft(page: Page, info: TestInfo, narrated: boolean, seconds: number) {
  const panel = page.getByTestId('video-preview');
  const draft = panel.getByRole('button', { name: 'Download draft' });
  const cancelled = panel.getByRole('button', { name: 'Cancel draft download' });
  await expect(panel).toContainText(narrated ? 'Narration only' : 'Silent');
  const writes: string[] = [];
  const requests = (request: import('@playwright/test').Request) => {
    if (request.method() === 'POST' && /\/api\/(jobs|media\/upload|pipeline|campaigns\/finish)/.test(request.url()))
      writes.push(request.url());
  };
  page.on('request', requests);
  // Verify cancellation releases the decoder without altering the preview.
  await draft.click();
  await cancelled.click();
  await expect(draft).toBeEnabled();
  const saved = page.waitForEvent('download', { timeout: 105000 });
  await draft.click();
  const file = await saved;
  page.off('request', requests);
  expect(writes).toEqual([]);
  expect(file.suggestedFilename()).toMatch(/^verio-review-draft-540x960\.(mp4|webm)$/);
  const path = info.outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const { streams } = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-count_frames',
        '-show_entries',
        'stream=codec_type,width,height,nb_read_frames,sample_rate',
        '-of',
        'json',
        path,
      ],
      { encoding: 'utf8' },
    ),
  );
  expect(streams).toHaveLength(narrated ? 2 : 1);
  expect(streams[0]).toMatchObject({
    codec_type: 'video',
    width: 540,
    height: 960,
    nb_read_frames: String(Math.round(seconds * 30)),
  });
  if (narrated) {
    expect(streams[1]).toMatchObject({ codec_type: 'audio', sample_rate: '48000' });
    const pcm = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-xerror', '-i', path, '-map', '0:a', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'],
      { maxBuffer: 4000000 },
    );
    const audio = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
    expect(audio.some((sample) => Math.abs(sample) > 800)).toBe(true);
    expect(Math.abs(audio.length / 8000 - seconds)).toBeLessThan(0.04);
  }
  return path;
}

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
  test.setTimeout(155000);
  await withBoard(browser, page, async (code) => {
    // The source's own speech must stay muted and out of the draft and editing kit.
    const moviePath = test.info().outputPath('colours-with-speech.webm');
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
      '-f',
      'lavfi',
      '-i',
      'flite=text=Embedded speech from the original film must stay silent during review.:voice=slt',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[picture]',
      '-map',
      '[picture]',
      '-map',
      '2:a',
      '-c:v',
      'libvpx-vp9',
      '-g',
      '10',
      '-threads',
      '2',
      '-speed',
      '7',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      moviePath,
    ]);
    await previewFilm(page, code, await readFile(moviePath), 24);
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
    await expect(film).toHaveAttribute('aria-hidden', 'true');
    await expect(film).toHaveCSS('pointer-events', 'none');
    await expect(film).toHaveJSProperty('muted', true);
    const filmVolume = await film.evaluate((video: HTMLVideoElement) => video.volume);
    await inspect(0, false);
    await inspect(20, true);
    await inspect(2, false);
    // Expanding the film must reuse the same muted decoder, including on WebKit.
    await panel.getByRole('button', { name: 'Expand preview' }).click();
    const dialog = page.getByRole('dialog', { name: 'Expanded preview' });
    const large = dialog.locator('canvas');
    await expect(film).toHaveCount(1);
    await expect(large).toHaveAttribute('data-frame', '60');
    await dialog.getByLabel('Preview frame').fill('600');
    await expect(large).toHaveAttribute('data-frame', '600');
    const blue = await large.evaluate((el: HTMLCanvasElement) => el.getContext('2d')!.getImageData(15, 1600, 1, 1).data[2]);
    expect(blue).toBeGreaterThan(190);
    const saving = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Save frame' }).click();
    const picture = await saving;
    expect(picture.suggestedFilename()).toBe('verio-preview-frame-0600.png');
    const png = test.info().outputPath(picture.suggestedFilename());
    await picture.saveAs(png);
    const pixelBlue = execFileSync('ffmpeg', [
      '-v', 'error', '-i', png, '-frames:v', '1', '-vf', 'crop=2:2:14:1600', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ]);
    expect(pixelBlue[2] - pixelBlue[0]).toBeGreaterThan(190);
    const guides = dialog.getByLabel('Show safe zone and caption band');
    await guides.check();
    await dialog.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(async () => Number(await large.getAttribute('data-frame'))).toBeGreaterThan(605);
    const cleanDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Save clean frame' }).click();
    const clean = await cleanDownload;
    await expect(film).toHaveJSProperty('paused', true);
    await expect(guides).toBeChecked();
    const frozen = await dialog.getByLabel('Preview frame').inputValue();
    expect(clean.suggestedFilename()).toBe(`verio-preview-frame-${frozen.padStart(4, '0')}.png`);
    await guides.uncheck();
    const matches = await large.evaluate(async (c: HTMLCanvasElement, png: string) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + png;
      await img.decode();
      const copy = document.createElement('canvas');
      copy.width = img.naturalWidth;
      copy.height = img.naturalHeight;
      copy.getContext('2d')!.drawImage(img, 0, 0);
      return copy.toDataURL() === c.toDataURL();
    }, (await readFile(await clean.path())).toString('base64'));
    expect(matches).toBe(true);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await expect(canvas).toHaveAttribute('data-frame', frozen);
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
    const snapshot = test.info().outputPath(download.suggestedFilename());
    await download.saveAs(snapshot);
    const pixel = execFileSync('ffmpeg', [
      '-v', 'error', '-i', snapshot, '-frames:v', '1', '-vf', 'crop=2:2:14:1600', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ]);
    expect(pixel[0] - pixel[2]).toBeGreaterThan(190);
    await panel.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(2);
    expect(await film.evaluate((video: HTMLVideoElement) => [video.muted, video.volume, video.playbackRate]))
      .toEqual([true, 0, 0.8]);
    await panel.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
    await expect(film).toHaveJSProperty('volume', filmVolume);
    const path = await downloadDraft(page, test.info(), false, 30);
    for (const time of [14, 16]) {
      const color = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-xerror',
        '-ss',
        String(time),
        '-i',
        path,
        '-frames:v',
        '1',
        '-vf',
        'crop=2:2:8:800',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        '-',
      ]);
      expect(time < 15 ? color[0] - color[2] : color[2] - color[0]).toBeGreaterThan(170);
    }
    // Editing kits have no preview-only overlays, brand mark or mixed sound.
    // The first and last cuts prove that the decoder advanced between encoders.
    await panel.getByText('Editing kit · OpenReel').click();
    const { manifest, root } = await kitDownload(page, panel, test.info());
    expect(manifest.audio).toEqual([]);
    expect(manifest.sequence).toMatchObject({ width: 1080, height: 1920, frames: 900 });
    expect(manifest.clips.length).toBeGreaterThan(1);
    for (const clip of [manifest.clips[0], manifest.clips.at(-1)!]) {
      const pixels = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-xerror',
        '-i',
        join(root, clip.file),
        '-frames:v',
        '1',
        '-vf',
        'scale=108:192',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        '-',
      ]);
      for (let offset = 0; offset < pixels.length; offset += 3) {
        const red = pixels[offset],
          blue = pixels[offset + 2];
        if ((clip.inFrame === 0 ? red - blue : blue - red) < 200)
          throw new Error('Unexpected overlay or wrong frame in ' + clip.file);
      }
    }
    await expect(panel.getByText(/Kit ready/)).toBeVisible();
    await inspect(24, true);
    await inspect(1, false);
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
  test.setTimeout(465000);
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
    const draft = await downloadDraft(page, info, true, 27);
    await compareMaster(page, info, draft, [0.5, 5.2, 20, 8.7, 25.9], 'draft');
    const panel = page.getByTestId('video-preview');
    await panel.getByText('Editing kit · OpenReel').click();
    const kit = await kitDownload(page, panel, info);
    expect(kit.manifest.sequence).toMatchObject({ width: 1080, height: 1920, frames: 810 });
    expect(kit.manifest.audio).toHaveLength(1);
    expect(kit.manifest.audio[0].track).toBe('narration');
    const cues = parseSrt(await kit.read('captions.srt'), 27);
    expect(cues.length).toBeGreaterThan(2);
    expect(kit.manifest.captions?.count).toBe(cues.length);
    expect(kit.manifest.captions?.timing).not.toBe('planned storyboard');
    const pcm = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-xerror',
      '-i',
      join(kit.root, 'audio/narration.wav'),
      '-ar',
      '8000',
      '-ac',
      '1',
      '-f',
      's16le',
      '-',
    ]);
    expect(pcm.byteLength).toBe(27 * 8000 * 2);
    expect(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2).some((v) => Math.abs(v) > 800)).toBeTruthy();
  });
});
