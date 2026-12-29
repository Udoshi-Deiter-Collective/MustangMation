import { expect, test } from '@playwright/test';
import { signIn } from './support/studio';
import { guideCamera } from './support/verioCapture';
import { expectNoSeriousViolations } from './support/axe';
import { assembleEdit, kitDownload, voiceAndCues } from './support/openreel';

test('OpenReel editing kit • clips, WAV and corrected SRT return through 11 checks and fresh channel drafts', async ({
  page,
}, info) => {
  test.setTimeout(320000);
  const camera = guideCamera(page, info);
  await camera.prepare();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const blocked: string[] = [];
  await page.route(/\/api\/(jobs|pipeline\/|campaigns\/(?:finish|generate)|publish\/)/, (route) => {
    if (route.request().method() === 'GET') return route.continue();
    blocked.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  const { wav, srt } = await voiceAndCues(info);
  await signIn(page, 'editor', { campaigns: true });
  await page.getByLabel('Campaign brief').fill('Take the long way. Plan your weekend on the coast.');
  await page.getByLabel('Creative type').selectOption('video');
  const files = ['coast', 'house', 'lounge'].map((id) => 'public/campaign/' + id + '.webp');
  const direct = page.locator('input[type=file][aria-label="Attach media"]');
  if (await direct.count()) await direct.setInputFiles(files);
  else {
    await button('Attach media').click();
    await page.locator('input[type=file][aria-label="Upload photos or clips"]').setInputFiles(files);
  }
  await expect(button('Remove lounge.webp')).toBeVisible({ timeout: 20000 });
  await button('Create ad').click();
  await page.getByLabel('Campaign name').fill('Maré · Postcards from the coast');
  await page.getByLabel('Canvas size').selectOption('story');
  await page.getByLabel('Brand name').fill('Maré');
  await page.getByRole('textbox', { name: 'Headline', exact: true }).fill('Take the long way.');
  await page.getByRole('textbox', { name: 'Supporting text' }).fill('Spend a weekend by the sea.');
  await page.getByLabel('Call to action').fill('Plan your stay');
  await button('Design').click();
  await page.getByLabel('Required disclosure').fill('Dates subject to availability.');
  await button('Review').click();
  await page.getByLabel('Private notes').fill('notes-private');
  await button('Motion').click();
  await page.getByRole('slider', { name: 'Full duration' }).fill('30');
  await button('Audio').click();
  await page.locator('input[type=file][aria-label="Upload voiceover"]').setInputFiles(wav);
  await expect(page.getByRole('slider', { name: 'Voiceover volume' })).toBeVisible({ timeout: 20000 });
  // The main canvas also loads its own narration after upload.
  await expect(page.getByRole('region', { name: 'Canvas' }).locator('.vc-loading')).toHaveCount(0);
  // Observe the actual narration element allocated for the timing monitor.
  // It lives outside the DOM. Preserve native playback and seek behavior.
  const monitor = await page.evaluateHandle(() => {
    const create = document.createElement;
    let current: HTMLAudioElement | undefined;
    document.createElement = new Proxy(create, {
      apply(target, receiver, args) {
        const el = Reflect.apply(target, receiver, args);
        if (el instanceof HTMLAudioElement) {
          // A document save can refresh the underlying preview at the same time.
          // Track the element actually seeking in response to each user action.
          el.addEventListener('seeking', () => {
            current = el;
          });
        }
        return el;
      },
    });
    return {
      restore() {
        document.createElement = create;
      },
      time() {
        return current?.currentTime;
      },
    };
  });
  await button('Edit timing or import SRT').click();
  await page
    .getByRole('dialog', { name: 'Caption timing' })
    .locator('input[type=file]')
    .setInputFiles({
      name: 'coast.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(srt),
    });
  await expect(page.getByLabel('Caption text')).toHaveValue(/^This weekend/);
  const timing = page.getByRole('dialog', { name: 'Caption timing' });
  await expect(timing.getByTestId('caption-wave')).toHaveAttribute('d', /^M/);
  await monitor.evaluate((m) => m.restore());
  const position = timing.getByRole('slider', { name: 'Preview position' });
  const spokenTime = () => monitor.evaluate((m) => m.time());
  await timing.getByRole('group', { name: 'Caption list' }).getByRole('button').nth(1).click();
  await expect.poll(spokenTime).toBeCloseTo(5, 3);
  await position.press('ArrowRight');
  await expect.poll(spokenTime).toBeCloseTo(151 / 30, 3);
  await position.press('ArrowLeft');
  await expect.poll(spokenTime).toBeCloseTo(5, 3);
  await timing.getByRole('button', { name: 'Previous frame' }).click();
  await expect.poll(spokenTime).toBeCloseTo(149 / 30, 3);
  await timing.getByRole('button', { name: 'Next frame' }).click();
  await expect.poll(spokenTime).toBeCloseTo(5, 3);
  await position.fill('6.28');
  await expect.poll(spokenTime).toBeCloseTo(6.28, 3);
  await monitor.dispose();
  await camera.take('21-caption-timing');
  await button('Apply captions').click();
  await expect(button('Version history · Saved')).toBeVisible({ timeout: 15000 });
  await button('Export').click();
  await button('Editing kit').click();
  const panel = page.getByRole('dialog', { name: 'Editing kit', exact: true });
  await expect(panel).toContainText('3 silent clips');
  await expect(panel).toContainText('6 timed captions');
  await expect(panel).toContainText('WAV · narration');
  await expect(panel.getByLabel('Placement')).toHaveValue('story');
  await expect(panel.locator('.vc-kit-cuts canvas')).toHaveCount(3);
  await expect(panel.locator('.vc-loading')).toHaveCount(0);
  const titles = panel.getByRole('checkbox', { name: /Include transparent titles/ });
  await expect(titles).not.toBeChecked();
  await titles.check();
  await expect(panel).toContainText('Layered design');
  await expectNoSeriousViolations(page, info, { label: 'OpenReel editing kit' });
  await camera.take('22-editing-kit');
  await page.screenshot({ path: info.outputPath('editing-kit.png') });
  await button('Download editing kit').click();
  await button('Cancel export').click();
  await expect(button('Download editing kit')).toBeEnabled();
  await titles.uncheck();
  const kit = await kitDownload(page, panel, info);
  expect(kit.manifest).toMatchObject({
    title: 'Maré · Postcards from the coast',
    requiredWording: 'Dates subject to availability.',
    sequence: { width: 1080, height: 1920, fps: 30, frames: 900 },
    audio: [{ track: 'narration' }],
    captions: { count: 6, timing: 'edited cues' },
  });
  expect(kit.manifest.clips).toHaveLength(3);
  expect(kit.manifest.clips.some((c) => c.titleLayer)).toBe(false);
  expect(await kit.read('captions.srt')).toBe(srt);
  const finished = await assembleEdit(kit);
  const upload = page.getByRole('dialog', { name: 'Upload a finished video' });
  await button('Upload finished edit').click();
  await expect(upload.getByLabel('Video title')).toHaveValue(kit.manifest.title);
  await expect(upload.getByLabel('Description (optional)')).toHaveValue(kit.manifest.publicCopy);
  await button('Remove kit copy').click();
  await expect(upload.getByLabel('Video title')).toHaveValue('');
  await expect(upload.getByLabel('Description (optional)')).toHaveValue('');
  await upload.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Back to campaigns' }).click();
  await page
    .getByRole('navigation', { name: 'Creative tools' })
    .getByRole('button', { name: 'Publish', exact: true })
    .click();
  await button('Upload video').click();
  const pick = upload.getByLabel('Choose external video file');
  await pick.setInputFiles({ name: 'editing-kit.zip', mimeType: 'application/zip', buffer: Buffer.from('ignored') });
  await expect(upload.getByRole('alert')).toContainText(/finished video/);
  await pick.setInputFiles(finished);
  await upload.getByText(/Bringing back an edit/).click();
  const manifest = upload.getByLabel('Editing manifest', { exact: true });
  await manifest.setInputFiles({
    name: 'manifest.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"topicId":1,"approved":true}'),
  });
  await expect(upload.getByRole('alert')).toContainText('original manifest');
  await expect(upload.getByLabel('Video title')).toHaveValue('coast edit');
  await manifest.setInputFiles({
    name: 'manifest.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...kit.manifest,
        topicId: 1,
        approved: true,
        destinations: ['youtube'],
        qaChecks: [{ passed: true }],
      }),
    ),
  });
  await button('Use this title and copy').click();
  await expect(upload.getByLabel('Video title')).toHaveValue(kit.manifest.title);
  await expect(upload.getByLabel('Description (optional)')).toHaveValue(kit.manifest.publicCopy);
  await upload.getByLabel('Edited with (optional)').fill('OpenReel');
  await expect(upload.getByRole('checkbox', { name: /TikTok/ })).toHaveCount(0);
  await expectNoSeriousViolations(page, info, { label: 'external edited video return' });
  await page.screenshot({ path: info.outputPath('return-edit.png') });
  await camera.take('23-return-edit');
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(button('Upload & check edit')).toBeInViewport({ ratio: 1 });
  await expect(button('Remove kit copy')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => upload.evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath('return-compact.png') });
  await page.setViewportSize(viewport);
  const response = page.waitForResponse(
    (r) => r.url().includes('/api/media/upload?') && r.request().method() === 'POST',
    { timeout: 110000 },
  );
  await button('Upload & check edit').click();
  const uploaded = await response;
  expect(uploaded.status()).toBe(200);
  // Chromium may evict the response body of a large upload. Check the
  // version that actually survived the workspace save, on the server.
  const saved = async () => {
    const state = await page.request.get('/api/workspace', { headers: { 'X-Studio-Request': '1' } });
    const { workspace } = await state.json();
    const topic = workspace.topics.find((t: { title: string }) => t.title === kit.manifest.title);
    return topic && workspace.runs[topic.id]?.stage4?.masterRender;
  };
  await expect.poll(saved, { timeout: 20000 }).toMatchObject({ originalFilename: 'coast-edit.mp4' });
  const masterRender = await saved();
  expect(masterRender).toMatchObject({ source: 'external-upload', externalSourceTool: 'OpenReel' });
  expect(masterRender.report.campaign).toBeUndefined();
  expect(masterRender.report.qaChecks).toHaveLength(11);
  expect(masterRender.report.passedAllHardChecks, JSON.stringify(masterRender.report.qaChecks)).toBe(true);
  expect(masterRender.report.qaChecks.filter((c: { status: string }) => c.status === 'pass')).toHaveLength(8);
  await expect(page.getByTestId('file-check')).toHaveCount(11);
  await expect(page.getByTestId('qa-manual-review')).toContainText('Safe zones');
  await expect(page.locator('[data-testid="file-check"][data-status=not_assessed]')).toHaveCount(3);
  await expect(page.locator('[data-testid="file-check"][data-passed=true]')).toHaveCount(8);
  await expect(page.getByText('8 passed · 3 not assessed', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Maré · Postcards/ })).toBeVisible();
  await expect(page.getByTestId('proceed-to-publish-button')).toBeEnabled({ timeout: 25000 });
  await page.getByTestId('proceed-to-publish-button').click();
  for (const id of ['youtube', 'tiktok', 'instagram', 'facebook']) {
    const card = page.getByTestId('platform-card-' + id);
    await expect(card).toContainText('Plan your stay');
    await expect(card).toContainText('Dates subject to availability.');
    await expect(card).toContainText('Not connected');
  }
  await button('Edit channel copy').click();
  await page.getByRole('textbox', { name: 'TikTok caption', exact: true }).fill('Take the long way.');
  await button('Restore required wording').click();
  await expect(page.getByRole('textbox', { name: 'TikTok caption', exact: true })).toHaveValue(
    'Take the long way.\nDates subject to availability.',
  );
  expect(blocked).toEqual([]);
});
