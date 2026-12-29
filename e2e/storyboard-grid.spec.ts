import { compareMaster } from './support/previewParity';
import { expect, test } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { execFileSync } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { openStage, signIn } from './support/studio';

let topicCode = '';
test.beforeAll(async ({ browser }) => {
  topicCode = await createSampleCopyTopic(browser, 'Pictorial storyboard');
});
test.afterAll(async ({ browser }) => {
  await removeSampleCopyTopic(browser, topicCode);
});

test('approve a pictorial storyboard and render its actual images with Slideshow', async ({ page }) => {
  test.setTimeout(300000);
  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Animator');
  // Only the text planning response is simulated. Uploads, approval, voice and render are real.
  const scenes = structuredClone(SAMPLE_RUN_TOPIC_13.stage3!.scenes);
  const third = scenes[2]!;
  const words = third.voiceover.split(' ');
  const split = Math.floor(words.length / 2);
  scenes.splice(
    2,
    1,
    { ...third, endSec: 15, voiceover: words.slice(0, split).join(' ') },
    { ...third, startSec: 15, voiceover: words.slice(split).join(' ') },
  );
  await page.route('**/api/pipeline/storyboard', (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        verificationStatus: 'draft',
        criticFlags: [],
        scenes: scenes.map((s, i) => ({ ...s, sceneNumber: i + 1, pictorial: true, camera: 'push' })),
      },
    }),
  );
  await page.getByRole('button', { name: 'Rewrite storyboard' }).click();
  await expect(page.getByText('0 of 6 illustrations ready')).toBeVisible();
  const approve = page.getByTestId('stage3-next-bar').getByRole('button', { name: /Approve/ });
  await expect(approve).toHaveCount(0);
  await expect(page.getByRole('radio',{name: /Animated Video/})).toBeChecked();
  for (let i = 0; i < 6; i++) {
    const canvas = createCanvas(270, 480);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = i % 2 ? '#173cb5' : '#bc251e';
    ctx.fillRect(0, 0, 270, 480);
    ctx.fillStyle = 'white';
    ctx.fillRect(20, 20, 40, 40);
    await page
      .locator('button[aria-pressed]')
      .filter({ hasText: new RegExp('^0' + (i + 1)) })
      .first()
      .click();
    await page
      .getByLabel('Replace image')
      .setInputFiles({ name: 'panel.jpg', mimeType: 'image/jpeg', buffer: canvas.toBuffer('image/jpeg', 90) });
    await expect(page.getByText(i + 1 + ' of 6 illustrations ready')).toBeVisible();
  }
  await page.getByLabel('Lock illustration').check();
  await expect(page.getByRole('button', { name: 'Regenerate panel' })).toBeDisabled();
  await page.getByRole('button', { name: 'Move earlier' }).click();
  await expect(page.getByText('Panel 5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Move later' }).click();
  await expect(page.getByText('Panel 6', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect
    .poll(() =>
      page
        .locator('button img[src*="panel-"]')
        .evaluateAll((imgs) => imgs.filter((el) => (el as HTMLImageElement).naturalWidth === 1080).length),
    )
    .toBe(6);
  await page.screenshot({ path: test.info().outputPath('board.png'), fullPage: true });
  await page.reload();
  await openStage(page, 'AI Animator');
  await expect(page.getByText('6 of 6 illustrations ready')).toBeVisible();
  await expect(page.getByRole('radio', {name: /Animated Video/})).toBeChecked();
  await approve.click();
  const panel = page.getByTestId('generate-video');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('radio', {name: /Animated Video/})).toBeChecked();
  await expect(panel.getByTestId('generate-blocked')).toContainText('Connect fal.ai');
  await expect(panel.getByRole('button', {name: 'Start'})).toHaveCount(0);
  await panel.getByRole('radio', {name: /Slideshow/}).check();
  await panel.getByRole('button', {name: 'Generate video'}).click();
  const submitted = page.waitForResponse((r) => r.url().endsWith('/api/jobs/generate-video'));
  await panel.getByRole('button', { name: 'Start' }).click();
  const jobs = (await (await submitted).json()).jobs;
  expect(jobs[0].chainId).toBeTruthy();
  expect(jobs.at(-1).chainId).toBe(jobs[0].chainId);
  await expect
    .poll(
      async () => {
        const { job } = await (await page.request.get('/api/jobs/' + jobs.at(-1).id)).json();
        return ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.state);
      },
      { timeout: 180000, intervals: [2000] },
    )
    .toBe(true);
  const { job } = await (await page.request.get('/api/jobs/' + jobs.at(-1).id)).json();
  expect(job.state, JSON.stringify(job.error)).toBe('succeeded');
  expect(job.result.master.report.qaChecks.filter((c: { passed: boolean }) => !c.passed)).toEqual([]);
  // Decode a corner away from captions. A white marker moves left during the push.
  const download = await page.request.get(job.result.master.downloadUrl);
  expect(download.ok()).toBeTruthy();
  const file = test.info().outputPath('motion.mp4');
  await writeFile(file, await download.body());
  try {
    await compareMaster(page, test.info(), file, [0.8, 5.1, 21.4, 12.2]);
    const pixels = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-threads',
      '2',
      '-i',
      file,
      '-vf',
      'fps=2,crop=300:2:0:140',
      '-an',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ]);
    const colours: string[] = [];
    const edges: number[] = [];
    for (let offset = 0; offset < pixels.length; offset += 1800) {
      const r = pixels[offset + 870]!,
        b = pixels[offset + 872]!;
      const colour = r > b + 60 ? 'red' : b > r + 60 ? 'blue' : null;
      if (colour && colour !== colours.at(-1)) colours.push(colour);
      if (colours.length === 1) {
        for (let x = 0; x < 240; x++) {
          const i = offset + x * 3;
          if (pixels[i]! > 220 && pixels[i + 1]! > 220 && pixels[i + 2]! > 220) {
            edges.push(x);
            break;
          }
        }
      }
    }
    expect(colours).toEqual(['red', 'blue', 'red', 'blue', 'red', 'blue']);
    expect(Math.max(...edges) - Math.min(...edges)).toBeGreaterThan(10);
  } finally {
    await unlink(file);
  }
  const recheck = await page.request.post('/api/topics/' + Number(topicCode) + '/master/requalify', {
    headers: { 'X-Studio-Request': '1', 'Idempotency-Key': 'recheck-' + Date.now() },
    data: {},
  });
  expect(recheck.status()).toBe(200);
  expect((await recheck.json()).report.passedAllHardChecks).toBeTruthy();
});
