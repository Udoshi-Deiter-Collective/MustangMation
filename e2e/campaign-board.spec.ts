import { compareMaster } from './support/previewParity';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Locator } from '@playwright/test';
import { signIn, openStage } from './support/studio';
import { checkMasterFit } from './support/masterReview';
import { guideCamera } from './support/verioCapture';

test.use({ actionTimeout: 20000 });

// Warm the native video controls by actually playing the local master.
// Wait for decoded playback so the lesson doesn't capture a buffering ring.
async function watchOpening(video: Locator, seconds: number) {
  await video.evaluate(async (player: HTMLVideoElement) => {
    player.currentTime = 0;
    await player.play();
  });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), {timeout:15000})
    .toBeGreaterThan(0.9);
  await video.evaluate((v: HTMLVideoElement, time) => {
    v.pause();
    v.currentTime = time;
  }, seconds);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3)).toBe(true);
}

const script = [
  'Looking for a quiet weekend on the coast? Come away with Maré and leave the rush of the city behind.',
  'Wake to a view of the mountains. Start with breakfast outside and a slow morning by the pool.',
  'Back in the villa, open the windows and settle into your favorite chair with a book you have been saving.',
  'At sunset, gather your friends for a long supper around the table in the garden.',
  'Then choose a spot under the lights. Settle in for a movie in the open air.',
  'Make the weekend your own. Explore the dates and plan your stay with Maré.',
];

test('a local advertising storyboard keeps all six uploaded visuals, the script and an explicit approval step', async ({
  page,
}, info) => {
  test.setTimeout(process.env.VERIO_RENDER_BOARD ? 480000 : 115000);
  const camera = guideCamera(page, info);
  await camera.prepare();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const uploads: string[] = [];
  const unwanted: string[] = [];
  await page.route(/\/api\/(pipeline\/|campaigns\/generate|publish\/)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/pipeline/panel' && request.postDataJSON().source.kind === 'upload') {
      uploads.push(url.pathname);
      return route.continue();
    }
    unwanted.push(url.pathname);
    return route.abort();
  });
  await signIn(page, 'editor', { campaigns: true });
  await camera.take('12-create');
  await page
    .getByRole('navigation', { name: 'Creative tools' })
    .getByRole('button', { name: 'Templates', exact: true })
    .click();
  await camera.take('13-templates');
  await page
    .getByRole('navigation', { name: 'Creative tools' })
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  await page
    .getByLabel('Campaign brief')
    .fill('Maré coastal retreat. A weekend of quiet coves, courtyard stays and dinner under the stars.');
  await page.getByLabel('Creative type').selectOption('video');
  const files = ['coast', 'house', 'lounge', 'gather', 'cinema', 'horizon'].map(
    (id) => 'public/campaign/' + id + '.webp',
  );
  const direct = page.locator('input[type=file][aria-label="Attach media"]');
  if (await direct.count()) await direct.setInputFiles(files);
  else {
    await button('Attach media').click();
    await page.locator('input[type=file][aria-label="Upload photos or clips"]').setInputFiles(files);
  }
  await expect(button('Remove horizon.webp')).toBeVisible({ timeout: 15000 });
  await button('Create ad').click();
  await page.getByLabel('Campaign name').fill('Maré · Coastal weekend');
  await page.getByLabel('Brand name').fill('Maré');
  await page.getByRole('textbox', { name: 'Headline', exact: true }).fill('Take the long way.');
  await page.getByRole('textbox', { name: 'Supporting text' }).fill('A weekend of quiet coves and outdoor cinema.');
  await page.getByLabel('Call to action').fill('Plan your stay');
  await button('Design').click();
  await page.getByLabel('Required disclosure').fill('Dates subject to availability.');
  await button('Copy').click();
  await expect(button('Version history · Saved')).toBeVisible();
  await camera.take('14-editor');
  await button('Script & storyboard').click();
  await button('Use my script and visuals').click();
  const check = button('Check timing with local voice');
  await page.getByLabel('Spoken script').fill('Take a moment to discover the coast with us. Plan your stay.');
  await check.click();
  await expect(page.getByText(/Add about .* words to the script/)).toBeVisible();
  await page.getByLabel('Spoken script').fill(script.join('\n'));
  await expect(page.getByLabel('Local voice preview')).toHaveCount(0);
  await check.click();
  await expect(page.getByText(/Estimated fit/)).toBeVisible();
  await page.getByLabel('Production length').selectOption('crosspost-65s');
  await expect(page.getByText(/Add about .* words to the script/)).toBeVisible();
  await page.getByLabel('Production length').selectOption('rapid-30s');
  await expect(page.getByText(/Estimated fit/)).toBeVisible();
  await camera.take('15-board-plan');
  await button('Create storyboard draft').click();
  const panel = page.getByTestId('storyboard-panel-1');
  await expect(panel).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('6 of 6 illustrations ready')).toBeVisible();
  await expect(page.getByText('Draft, awaiting approval')).toBeVisible();
  expect(uploads).toHaveLength(6);
  await page.reload();
  await openStage(page, 'AI Animator');
  await expect(panel).toBeVisible();
  const images = page.locator('[data-testid^="storyboard-panel-"] img');
  await expect(images).toHaveCount(6);
  await expect
    .poll(() => images.evaluateAll((items) => items.every((item) => (item as HTMLImageElement).naturalWidth === 1080)))
    .toBe(true);
  if (camera.capture) await expect(page.getByTestId('preview-time')).toBeVisible({ timeout: 20000 });
  await camera.take('05-stage3-animator');
  const expand = button('Expand preview');
  await expand.click();
  const review = page.getByRole('dialog', { name: 'Expanded preview' });
  const wording = review.getByText('Dates subject to availability.', { exact: true });
  await expect(review.getByText('Required wording from the brief')).toBeVisible();
  await expect(wording).toBeVisible();
  await review.getByLabel('Jump to scene').selectOption('6');
  await expect(review.getByLabel('Jump to scene')).toHaveValue('6');
  await expect(wording).toBeVisible();
  if (camera.capture) {
    const frame = review.getByLabel('Preview frame');
    const finalCard = String(Number(await frame.getAttribute('max')) - 30);
    await frame.fill(finalCard);
    await expect(review.locator('canvas')).toHaveAttribute('data-frame', finalCard);
    const guides = review.getByLabel('Show safe zone and caption band');
    await guides.check();
    await camera.take('25-expanded-preview');
    await guides.uncheck();
  }
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();
  await panel.click();
  await expect(page.getByRole('textbox', { name: 'Narration', exact: true })).toHaveValue(script[0]);
  await button('Close').first().click();
  if (camera.capture) {
    await openStage(page, 'AI Script Writer');
    await expect(button('Review storyboard')).toBeVisible();
    await camera.take('04-stage2-script-writer');
    await openStage(page, 'AI Animator');
  }
  await page
    .getByTestId('stage3-next-bar')
    .getByRole('button', { name: /Approve/ })
    .click();
  await expect(page.getByTestId('stage4-next-bar')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Include Verio corner emblem/ })).not.toBeChecked();
  await expect(page.getByRole('radio', { name: /Slideshow/ })).toBeChecked();
  await expect(page.getByTestId('render-master-button')).toBeEnabled();
  await camera.take('06-stage4-video-producer');
  if (process.env.VERIO_RENDER_BOARD) {
    if (process.env.E2E_BASE_URL) throw new Error('The local render exercise needs the isolated studio.');
    await page.getByTestId('render-master-button').click();
    const notice = page.getByTestId('export-notice');
    await expect(notice).toHaveAttribute('data-severity', /success|error/, { timeout: 350000 });
    expect(await notice.getAttribute('data-severity'), await notice.innerText()).toBe('success');
    await expect(page.getByTestId('file-check')).toHaveCount(11);
    const download = page.locator('a[download][href*="/api/media/"]').first();
    await expect(download).toHaveAttribute('href', /\.mp4/);
    const file = await page.request.get((await download.getAttribute('href'))!);
    expect(file.ok()).toBe(true);
    await writeFile(info.outputPath('mare-weekend.mp4'), await file.body());
    await compareMaster(page, info, info.outputPath('mare-weekend.mp4'), [0.7, 3.4, 16.4, 24.5, 9.6]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByTestId('proceed-to-publish-button')).toBeEnabled({ timeout: 15000 });
    await expect(page.getByTestId('generate-video').getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
    const master = page.locator('video[aria-label^="Master video preview"]').first();
    await expect(master).toBeInViewport();
    await watchOpening(master, 1.5);
    await checkMasterFit(page, info);
    await camera.take('06-stage4-video-producer');
    await button('Inspect frames').click();
    const inspect = page.getByRole('dialog', { name: 'Inspect master frames' });
    await expect(inspect.getByLabel('Decoded master frame 45')).toBeVisible({ timeout: 15000 });
    await inspect.getByLabel('Show safe zone and caption band').check();
    await camera.take('24-review-frames');
    await page.keyboard.press('Escape');
    await expect(button('Inspect frames')).toBeFocused();
    await openStage(page, 'Video Catalogue');
    if (camera.capture) {
      const video = page.locator('video[aria-label^="Preview frame"]').first();
      await expect.poll(() => video.evaluate((el) => (el as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
    }
    await camera.take('08-video-catalogue');
    await openStage(page, 'Video Producer');
    await page.getByTestId('proceed-to-publish-button').click();
    for (const id of ['youtube', 'instagram', 'tiktok', 'facebook']) {
      const card = page.getByTestId('platform-card-' + id);
      await expect(card).toContainText('Plan your stay');
      await expect(card).toContainText('Dates subject to availability.');
      await expect(card).toContainText('Not connected');
    }
    await expect(page.getByTestId('publish-blocker')).toHaveCount(0);
    if (camera.capture) {
      const preview = page.getByTestId('publish-preview').locator('video');
      await watchOpening(preview, 2);
    }
    await camera.take('07-stage5-publisher-monitor');
    await button('Edit channel copy').click();
    await page.getByRole('textbox', { name: 'TikTok caption', exact: true }).fill('A new weekend on the coast.');
    await button('Restore required wording').click();
    await expect(page.getByRole('textbox', { name: 'TikTok caption', exact: true })).toHaveValue(
      'A new weekend on the coast.\nDates subject to availability.',
    );
    await expect(page.getByRole('textbox', { name: 'Instagram Reels caption', exact: true })).toHaveValue(
      /Plan your stay/,
    );
    await button('Done editing').click();
  }
  if (camera.capture) {
    for (const [stage, file] of [
      ['The List', '03-stage1-the-list'],
      ['Studio Home', '02-studio-home'],
      ['Schedule & Calendar', '09-schedule-calendar'],
      ['Analytics', '10-analytics'],
    ] as const) {
      await openStage(page, stage);
      await camera.take(file);
    }
  }
  expect(unwanted).toEqual([]);
});
