import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { kitDownload } from './support/openreel';

test('layered campaign kit separates the three enabled tracks, including trimmed loop audio and speech ducking', async ({
  page,
}, info) => {
  test.setTimeout(160000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const slider = (name: string) => page.getByRole('slider', { name, exact: true });
  const upload = (name: string) => page.locator('input[type=file][aria-label="Upload ' + name + '"]');
  const clip = info.outputPath('local-interview.webm');
  const voice = info.outputPath('local-voice.wav');
  const bed = info.outputPath('level-test.wav');
  const render = (...args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-y', ...args]);
  // Isolated test signals. No posting, model calls or external assets.
  render(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x240:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'flite=text=Choose your weekend now:voice=slt,apad=whole_dur=2',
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
  );
  render('-f', 'lavfi', '-i', 'flite=text=Fresh start,adelay=800,apad', '-t', '3', '-ar', '48000', voice);
  render('-f', 'lavfi', '-i', 'anoisesrc=color=white:amplitude=0.17:duration=3:seed=247', '-ar', '48000', bed);

  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Canvas size').selectOption('rectangle');
  await page.getByLabel('Creative type').selectOption('video');
  await button('Motion').click();
  await slider('Full duration').press('Home');
  await page.getByLabel('Entrance and movement').selectOption('None');
  await button('Media').click();
  await upload('visual').setInputFiles(clip);
  await expect(slider('Clip end')).toBeVisible({ timeout: 16000 });
  await slider('Clip start').fill('0.3');
  await slider('Clip end').fill('1.3');
  await page.getByText('Use original clip audio').click();
  await button('Audio').click();
  await page.getByLabel('Narration or transcript').fill('Fresh start.');
  await upload('voiceover').setInputFiles(voice);
  await expect(slider('Voiceover volume')).toBeVisible();
  await upload('soundtrack').setInputFiles(bed);
  await expect(slider('Soundtrack volume')).toBeVisible();
  await page.getByLabel('Lower background audio during speech').check();
  await expect(slider('Background reduction')).toHaveValue('12');
  await button('Export').click();
  await button('Editing kit').click();
  const dialog = page.getByRole('dialog', { name: 'Editing kit', exact: true });
  await expect(dialog).toContainText('narration, soundtrack, clip audio');
  await dialog.getByLabel(/Include transparent titles/).check();
  const { manifest, root } = await kitDownload(page, dialog, info);
  expect(manifest.sequence).toMatchObject({ width: 300, height: 250, frames: 90 });
  expect(manifest.audio.map((t) => t.track)).toEqual(['narration', 'soundtrack', 'clip-audio']);
  expect(manifest.clips).toHaveLength(1);
  expect(manifest.clips[0]).toMatchObject({
    titleLayer: 'titles/01.png',
    source: { offsetSec: 0.3, endSec: 1.3, loop: true },
  });
  const pcm = (file: string) => {
    const data = render('-i', path.join(root, 'audio', file + '.wav'), '-ar', '16000', '-ac', '1', '-f', 'f32le', '-');
    expect(data.length).toBe(48000 * 4);
    return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  };
  const speech = pcm('narration'),
    background = pcm('soundtrack'),
    original = pcm('clip-audio');
  const rms = (a: Float32Array, at: number) => {
    const from = Math.round(at * 16000),
      length = 1600;
    let sum = 0;
    for (const x of a.subarray(from, from + length)) sum += x * x;
    return Math.sqrt(sum / length);
  };
  expect(rms(speech, 0.25)).toBe(0);
  expect(rms(speech, 1.1)).toBeGreaterThan(0.005);
  expect(rms(original, 0.2)).toBeGreaterThan(0.001);
  expect(rms(background, 0.25)).toBeGreaterThan(0.001);
  const reduction = 20 * Math.log10(rms(background, 0.25) / rms(background, 1.1));
  expect(reduction).toBeGreaterThan(10);
  expect(reduction).toBeLessThan(14);
  let aligned = 0,
    shifted = 0;
  for (let i = 1200; i < 7700; i++) {
    aligned += Math.abs(original[i] - original[i + 32000]);
    shifted += Math.abs(original[i] - original[i + 30600]);
  }
  expect(aligned).toBeLessThan(shifted * 0.25);
  await dialog.getByLabel('Placement').selectOption('wide');
  await expect(button('Download editing kit')).toBeEnabled();
  await button('Other formats').click();
  await expect(page.getByRole('dialog', { name: 'Export creative' })).toBeVisible();
});
