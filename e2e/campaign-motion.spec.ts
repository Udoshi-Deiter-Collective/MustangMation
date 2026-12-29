import { expect, test } from '@playwright/test';
import { guideCamera } from './support/verioCapture';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { expectNoSeriousViolations } from './support/axe';

test('keyframes, captions and measured voice ducking survive a browser video export', async ({ page }, info) => {
  test.setTimeout(145000);
  const camera = guideCamera(page, info);
  await camera.prepare();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const slider = (name: string) => page.getByRole('slider', { name, exact: true });
  const choice = (name: string) => page.getByRole('combobox', { name, exact: true });
  // A short synthetic spoken phrase in the left channel, stationary test noise
  // on the right so that the attenuated level is measurable after compression.
  const voice = info.outputPath('left-voice.wav'),
    bed = info.outputPath('right-noise.wav');
  const wav = (filter: string, pan: string, file: string) =>
    execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      filter,
      '-af',
      pan,
      '-ar',
      '48000',
      '-c:a',
      'pcm_s16le',
      '-t',
      '3',
      file,
    ]);
  wav('flite=text=Fresh start,adelay=800,apad', 'pan=stereo|c0=c0|c1=0*c0', voice);
  wav('anoisesrc=color=white:amplitude=0.18:duration=3:seed=195', 'pan=stereo|c0=0*c0|c1=c0', bed);

  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Canvas size').selectOption('rectangle');
  await page.getByLabel('Creative type').selectOption('video');
  await button('Motion').click();
  await slider('Full duration').press('Home');
  await choice('Entrance and movement').selectOption('None');
  await choice('Text motion').selectOption('Keyframes');
  await choice('Easing').selectOption('Linear');
  await slider('Preview position').fill('1.5');
  await button('Add keyframe').click();
  await expect(button('Keyframe 3 at 50%')).toHaveAttribute('aria-pressed', 'true');
  await slider('Text scale').fill('0.7');
  await slider('Text opacity').fill('0.45');
  await expect(slider('Preview position')).toHaveValue('1.5');
  await page.screenshot({ path: info.outputPath('motion-keys.png') });
  if (camera.capture) {
    await page.getByLabel('Canvas size').selectOption('square');
    await slider('Text opacity').fill('0.95');
    await slider('Text scale').fill('0.95');
    await page.locator('.vc-inspector').evaluate((el) => el.scrollTo(0, 0));
    await camera.take('20-motion');
    await page.getByLabel('Canvas size').selectOption('rectangle');
  }
  await expectNoSeriousViolations(page, info, { label: 'text motion keyframes' });
  await button('Remove keyframe').click();
  await expect(button('Keyframe 3 at 50%')).toHaveCount(0);
  await slider('Preview position').fill('1.5');
  await button('Add keyframe').click();
  await slider('Text scale').fill('0.65');
  await button('Audio').click();
  await page.getByLabel('Narration or transcript').fill('Fresh start.');
  await page.getByLabel('Burn in timed captions').check();
  await choice('Caption style').selectOption('Karaoke');
  const upload = (name: string) => page.locator('input[type=file][aria-label="Upload ' + name + '"]');
  await upload('voiceover').setInputFiles(voice);
  await expect(slider('Voiceover volume')).toBeVisible();
  await upload('soundtrack').setInputFiles(bed);
  await expect(slider('Soundtrack volume')).toBeVisible();
  await page.getByLabel('Lower background audio during speech').check();
  await expect(slider('Background reduction')).toHaveValue('12');
  await expect(page.locator('.vc-canvas .vc-loading')).toHaveCount(0);
  await slider('Preview position').fill('1.1');
  const highlighted = await page.locator('.vc-canvas canvas').evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    let n = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] > 245 && Math.abs(data[i + 1] - 226) < 14 && Math.abs(data[i + 2] - 113) < 14) n++;
    return n;
  });
  expect(highlighted).toBeGreaterThan(1);
  const preview = await page.locator('.vc-canvas canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await expectNoSeriousViolations(page, info, { label: 'ducking and word captions' });
  await page.screenshot({ path: info.outputPath('caption-automation.png') });
  await button('Play preview').click();
  await expect.poll(async () => Number(await slider('Preview position').inputValue())).toBeGreaterThan(1.25);
  await button('Pause preview').click();
  await button('Export').click();
  const received = page.waitForEvent('download', { timeout: 52000 });
  await button('Download Video').click();
  const download = await received;
  const path = info.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  const playback = await page.evaluate(
    async ({ preview, movie, mime }) => {
      const video = document.createElement('video');
      video.muted = true;
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(movie), (s) => s.charCodeAt(0))], { type: mime }));
      const wait = (event: string) =>
        new Promise<void>((resolve, reject) => {
          video.addEventListener(event, () => resolve(), { once: true });
          video.onerror = () => reject(new Error(video.error?.message || 'Export did not decode'));
        });
      try {
        const ready = wait('loadeddata');
        video.src = url;
        await ready;
        const positioned = wait('seeked');
        video.currentTime = 1.105;
        await positioned;
        const canvas = document.createElement('canvas');
        const width = (canvas.width = video.videoWidth),
          height = (canvas.height = video.videoHeight);
        const ctx = canvas.getContext('2d')!;
        const img = new Image();
        img.src = preview;
        await img.decode();
        const pixels = (image: CanvasImageSource) => {
          ctx.drawImage(image, 0, 0, width, height);
          return ctx.getImageData(0, 0, width, height).data;
        };
        const still = pixels(img),
          encoded = pixels(video);
        let delta = 0;
        for (let i = 0; i < still.length; i++) delta += Math.abs(still[i] - encoded[i]);
        const ended = wait('ended');
        await video.play();
        await ended;
        return {
          width,
          height,
          duration: video.duration,
          frames: video.getVideoPlaybackQuality().totalVideoFrames,
          difference: delta / (width * height * 3),
        };
      } finally {
        video.pause();
        URL.revokeObjectURL(url);
      }
    },
    {
      preview,
      movie: (await readFile(path)).toString('base64'),
      mime: path.endsWith('.webm') ? 'video/webm' : 'video/mp4',
    },
  );
  expect(playback).toMatchObject({ width: 300, height: 250 });
  expect(Math.abs(playback.duration - 3)).toBeLessThan(0.04);
  expect(playback.frames).toBeGreaterThan(30);
  expect(playback.difference).toBeLessThan(6);
  await info.attach('Decoded motion preview comparison', {
    contentType: 'application/json',
    body: Buffer.from(JSON.stringify(playback)),
  });
  // Decoding all samples can hide an encoder that assigns many packets
  // the same time, leaving browsers unable to play or seek the sound.
  const { packets } = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'fatal', '-select_streams', 'a:0', '-show_entries', 'packet=pts_time', '-of', 'json', path],
      { encoding: 'utf8' },
    ),
  ) as { packets: Array<{ pts_time: string }> };
  const pts = packets.map((p) => Number(p.pts_time));
  expect(pts.length).toBeGreaterThan(100);
  expect(pts[0]).toBeLessThanOrEqual(0);
  expect(pts.at(-1)).toBeGreaterThan(2.96);
  expect(pts.slice(1).every((t, i) => t > pts[i] && t - pts[i] < 1 / 30)).toBe(true);
  const raw = execFileSync('ffmpeg', [
    '-xerror',
    '-v',
    'error',
    '-i',
    path,
    '-vn',
    '-ac',
    '2',
    '-ar',
    '16000',
    '-f',
    'f32le',
    '-',
  ]);
  const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  expect(Math.abs(samples.length / (16000 * 2) - 3)).toBeLessThan(1 / 30);
  const rms = (channel: number, start: number, end: number) => {
    let sum = 0,
      count = 0;
    for (let i = Math.round(start * 16000) * 2 + channel; i < Math.round(end * 16000) * 2; i += 2) {
      sum += samples[i] ** 2;
      count++;
    }
    return Math.sqrt(sum / count);
  };
  // Measure the steady part of the spoken phrase, after the initial breath and attack.
  const reference = rms(1, 0.16, 0.5),
    underVoice = rms(1, 1.2, 1.85),
    after = rms(1, 2.35, 2.55);
  expect(rms(0, 1.2, 1.85)).toBeGreaterThan(0.015);
  expect(reference).toBeGreaterThan(0.01);
  expect(underVoice / reference).toBeGreaterThan(0.22);
  expect(underVoice / reference).toBeLessThan(0.28);
  expect(after / reference).toBeGreaterThan(0.85);
  await info.attach('Measured audio gains', {
    contentType: 'application/json',
    body: Buffer.from(
      JSON.stringify({ reference, underVoice, after, dropDb: 20 * Math.log10(underVoice / reference) }),
    ),
  });
});
