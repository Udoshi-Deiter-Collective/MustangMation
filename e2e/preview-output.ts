/** Check the sound the desktop emits, including the start of each play. See docs/TESTING_GUIDE.md. */
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { RATE, test } from './support/isolatedOutput';
import { previewFilm } from './support/previewParity';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { ensureStoryboardApproved, openStage, signIn } from './support/studio';

const TONE = 1900;
function measure(track: string, pcm: Buffer) {
  let energy = 0, peak = 0, cos = 0, sin = 0;
  const samples = pcm.length / 2;
  for (let i = 0; i < samples; i++) {
    const n = pcm.readInt16LE(2 * i);
    const angle = 2 * Math.PI * TONE * i / RATE;
    energy += n * n;
    peak = Math.max(peak, Math.abs(n));
    cos += n * Math.cos(angle);
    sin += n * Math.sin(angle);
  }
  // Amplitude at the film's known frequency distinguishes it from the selected voice.
  const marker = Math.round(2 * Math.hypot(cos, sin) / samples);
  return { track, samples, peak, rms: Math.round(Math.sqrt(energy / samples)), marker };
}

test('campaign comparison plays one continuous recording through layout changes', async ({ page, monitor }, info) => {
  test.setTimeout(90_000);
  const voice = info.outputPath('level-check.wav');
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${TONE}:sample_rate=${RATE}:duration=15`,
    '-c:a', 'pcm_s16le', voice,
  ]);
  await page.goto('/');
  await page.getByTitle('Use Citrus splash template').click();
  const stage = page.getByRole('region', { name: 'Canvas', exact: true });
  const modal = page.getByRole('dialog');
  await expect(stage.getByRole('slider', { name: 'Preview position' })).toBeVisible();
  await page.getByRole('button', { name: 'Audio', exact: true }).click();
  await page.locator('input[type=file][aria-label="Upload voiceover"]').setInputFiles(voice);
  await expect(page.getByRole('slider', { name: 'Voiceover volume' })).toHaveValue('1');
  await expect(stage.locator('.vc-loading')).toHaveCount(0);
  await stage.getByRole('button', { name: 'Play preview' }).click();
  await expect.poll(async () => Number(await stage.getByLabel('Preview position').inputValue())).toBeGreaterThan(.8);

  const readings: ReturnType<typeof measure>[] = [];
  async function listen(name: string, change: () => Promise<unknown>) {
    const start = monitor.size();
    await change();
    const after = monitor.size();
    await expect.poll(() => monitor.size() - after).toBeGreaterThan(RATE * .5);
    readings.push(measure(name, monitor.samples(start)));
  }
  await listen('compare', () => stage.getByRole('button', { name: 'Compare placements' }).click());
  await listen('resize', () => modal.getByLabel('Comparison size').selectOption('wide'));
  await listen('inline', () => page.keyboard.press('Escape'));
  await listen('expand', () => stage.getByRole('button', { name: 'Large preview' }).click());
  await modal.getByRole('button', { name: 'Pause preview' }).click();
  await expect.poll(() => monitor.samples(monitor.size() - RATE / 10).every(n => n === 0)).toBe(true);
  await writeFile(info.outputPath('placement-monitor.json'), JSON.stringify(readings, null, 2));
  // One full-level test source has peak 4095, RMS 2896. Silence, two copies
  // or repeated jumps through the tone change the level or its coherent amplitude.
  for (const row of readings) {
    expect(row.peak, row.track).toBeLessThan(4600);
    expect(row.rms, row.track).toBeGreaterThan(2600);
    expect(row.rms, row.track).toBeLessThan(3200);
    expect(row.marker, row.track).toBeGreaterThan(3300);
  }
});

test('muted starts are silent, only narration returns and the next player still has sound', async ({
  browser, page, monitor,
}, info) => {
  test.setTimeout(150_000);
  const code = await createSampleCopyTopic(browser, 'Monitor output');
  try {
    await signIn(page);
    await selectTopic(page, code);
    await openStage(page, 'AI Animator');
    await ensureStoryboardApproved(page);
    await openStage(page, 'Video Producer');
    await page.getByRole('button', { name: /^Generate voiceover$/ }).click();
    await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)', {
      timeout: 60_000,
    });

    // Write a seekable file so WebM includes its duration and cue points.
    const movie = info.outputPath('film-with-marker.webm');
    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=180x320:r=10:d=27',
      '-f', 'lavfi', '-i', `sine=frequency=${TONE}:sample_rate=${RATE}:duration=27`,
      '-map', '0:v', '-map', '1:a', '-c:v', 'libvpx-vp9', '-g', '10', '-threads', '2', '-speed', '7',
      '-c:a', 'libopus', '-f', 'webm', movie,
    ]);
    await previewFilm(page, code, await readFile(movie), 27);
    await openStage(page, 'AI Animator');
    const panel = page.getByTestId('video-preview');
    const inline = panel.getByRole('group', { name: 'Video preview' });
    const dialog = page.getByRole('dialog', { name: 'Expanded preview' });
    await expect(inline.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await expect(panel.locator('video')).toHaveCount(1);
    const readings = [];
    for (const track of ['muted start', 'selected voice', 'muted resume', 'voice again']) {
      // Switch surfaces on the same take. A second player would leak into the silent sections.
      if (track === 'muted resume') await inline.getByRole('button', { name: 'Expand preview' }).click();
      const expanded = track === 'muted resume' || track === 'voice again';
      const viewer = expanded ? dialog : inline;
      const button = (name: string) => viewer.getByRole('button', { name, exact: true });
      const position = async () => expanded
        ? Number(await dialog.getByLabel('Preview frame').inputValue()) / 30
        : Number(await inline.getByLabel('Preview position').inputValue());
      const muted = track.startsWith('muted');
      await button(muted ? 'Mute' : 'Unmute').click();
      const time = await position();
      const start = monitor.size();
      await button('Play').click();
      await expect.poll(position, { timeout: 15_000, intervals: [75, 140] }).toBeGreaterThan(time + 1.9);
      await expect(panel.locator('video')).toHaveJSProperty('muted', true);
      await expect(panel.locator('audio')).toHaveJSProperty('muted', muted);
      await button('Pause').click();
      // Drain the preceding playback queue before the next click. Include startup and the tail.
      const stopped = monitor.size();
      await expect.poll(() => monitor.size() - stopped).toBeGreaterThan(0.15 * RATE);
      await expect.poll(() => monitor.samples(monitor.size() - RATE / 10).every((n) => n === 0)).toBe(true);
      readings.push(measure(track, monitor.samples(start)));
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Positive control. If the virtual output or the source itself is silent, this must fail.
    await panel.locator('video').evaluate((film: HTMLVideoElement) => {
      const player = document.createElement('video');
      player.id = 'reference';
      player.src = film.currentSrc;
      player.playsInline = true;
      const trigger = document.createElement('button');
      trigger.innerText = 'Check original audio';
      trigger.onclick = () => { void player.play(); };
      document.body.append(player, trigger);
    });
    const start = monitor.size();
    await page.getByRole('button', { name: 'Check original audio' }).click();
    const original = page.locator('#reference');
    await expect.poll(() => original.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(1.7);
    readings.push(measure('original film', monitor.samples(start)));
    await original.evaluate((el: HTMLVideoElement) => el.pause());
    await writeFile(info.outputPath('monitor.json'), JSON.stringify(readings, null, 2));
    for (const row of readings) {
      expect(row.samples, row.track).toBeGreaterThan(RATE);
      if (row.track === 'original film') {
        expect(row.marker, row.track).toBeGreaterThan(1500);
      } else if (row.track.startsWith('muted')) {
        expect(row.peak, row.track).toBe(0);
      } else {
        expect(row.rms, row.track).toBeGreaterThan(40);
        expect(row.peak, row.track).toBeGreaterThan(900);
        expect(row.marker, row.track).toBeLessThan(150);
      }
    }
  } finally {
    await removeSampleCopyTopic(browser, code);
  }
});
