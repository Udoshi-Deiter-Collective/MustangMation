import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const w = 270,
  h = 480;
const cells = w * h;

/** Only this page sees the short test film. Desktop media engines seek with byte ranges. */
export async function previewFilm(page: Page, code: string, movie: Buffer, filmSec: number) {
  await page.route(`**/api/media/timeline/${code}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        picture: { filename: 'verified-film.webm', versionId: 9, filmSec, sync: { inSync: true, reason: null } },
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
}

/** Compare decoded file pixels with the real player's pixels. The quarter-size
 * comparison smooths codec noise and differences in font antialiasing. */
export async function compareMaster(
  page: Page,
  info: TestInfo,
  file: string,
  seconds: number[],
  kind: 'master' | 'draft' = 'master',
) {
  const source = page.getByRole('group', { name: 'Preview monitor source' });
  const producer = await page.getByTestId('stage4-next-bar').isVisible();
  if (producer) {
    await expect(source.getByRole('button', { name: 'Master', exact: true })).toHaveAttribute('aria-pressed', 'true', {
      timeout: 30000,
    });
    await source.getByRole('button', { name: 'Preview', exact: true }).click();
  }
  const group = page.getByRole('group', { name: 'Video preview' });
  const canvas = group.getByTestId('preview-canvas');
  const slider = group.getByLabel('Preview position');
  await expect(page.getByTestId('preview-length')).toContainText('from the voiceover', { timeout: 30000 });
  await expect(slider).toBeVisible();
  await expect(group).not.toContainText('Some brand fonts did not load');
  const sheet = createCanvas(w * seconds.length, h * 2);
  const ctx = sheet.getContext('2d');
  const rows = [];
  for (const [index, time] of seconds.entries()) {
    const frame = Math.round(time * 30);
    await slider.fill(String(time));
    await expect(canvas).toHaveAttribute('data-frame', String(frame));
    const preview = await canvas.evaluate(
      (source: HTMLCanvasElement, { w, h }) => {
        const small = document.createElement('canvas');
        small.width = w;
        small.height = h;
        const context = small.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        context.drawImage(source, 0, 0, w, h);
        return small.toDataURL('image/png').split(',')[1];
      },
      { w, h },
    );
    // Decode directly to the same RGBA channels as the canvas. Going through PNG
    // can apply a second transfer curve to decoded BT.709 samples on image load.
    const pixels = execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-threads',
      '2',
      '-ss',
      String(time),
      '-i',
      file,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      `scale=${w}:${h}:flags=area+accurate_rnd+full_chroma_int`,
      '-pix_fmt',
      'rgba',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      '-',
    ]);
    ctx.drawImage(await loadImage(Buffer.from(preview, 'base64')), index * w, 0);
    expect(pixels.byteLength).toBe(cells * 4);
    const still = ctx.createImageData(w, h);
    still.data.set(pixels);
    ctx.putImageData(still, index * w, h);
    const a = ctx.getImageData(index * w, 0, w, h).data;
    const b = pixels;
    let difference = 0,
      changed = 0,
      lightest = 0,
      darkest = 255;
    for (let i = 0; i < a.length; i += 4) {
      let peak = 0;
      for (let channel = 0; channel < 3; channel++) {
        const d = Math.abs(a[i + channel] - b[i + channel]);
        difference += d;
        peak = Math.max(peak, d);
        lightest = Math.max(lightest, b[i + channel]);
        darkest = Math.min(darkest, b[i + channel]);
      }
      if (peak > 48) changed++;
    }
    rows.push({ time, frame, mean: difference / (cells * 3), changed: changed / cells, contrast: lightest - darkest });
  }
  await writeFile(info.outputPath('preview-over-' + kind + '.png'), sheet.toBuffer('image/png'));
  await writeFile(
    info.outputPath(kind === 'master' ? 'frame-comparison.json' : 'frame-comparison-draft.json'),
    JSON.stringify(rows, null, 2),
  );
  for (const row of rows) {
    expect(row.contrast, kind + ' looks blank at ' + row.time).toBeGreaterThan(80);
    expect(row.mean, 'average channel difference at ' + row.time).toBeLessThan(5);
    expect(row.changed, 'fraction of pixels materially different at ' + row.time).toBeLessThan(0.02);
  }
  if (producer) {
    await source.getByRole('button', { name: 'Master', exact: true }).click();
    await expect(page.locator('video[aria-label^="Master video preview"]')).toBeVisible();
  }
}
