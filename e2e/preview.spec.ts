import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { scanAccessibility } from './support/axe';
import { expectFocusVisible, pressUntilFocused } from './support/keyboard';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { ensureStoryboardApproved, openStage, signIn } from './support/studio';

// The free preview, in a real browser under the production security headers. Local FFmpeg and flite only.
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.PREVIEW_SHOTS_DIR;
let topicCode = '';

test.beforeAll(async ({ browser }) => {
  topicCode = await createSampleCopyTopic(browser, 'Preview');
});
test.afterAll(async ({ browser }) => {
  await removeSampleCopyTopic(browser, topicCode);
});

const panelOf = (page: Page): Locator => page.getByTestId('video-preview');
const playerOf = (page: Page): Locator => panelOf(page).getByRole('group', { name: 'Video preview' });

/** Collects policy violations from before the first navigation, and proves the production policy is really sent. */
async function open(page: Page, stage: 'AI Animator' | 'Video Producer'): Promise<{ violations: string[] }> {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) violations.push(message.text());
  });
  await page.exposeFunction('reportViolation', (text: string) => { violations.push(text); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportViolation: (text: string) => void }).reportViolation;
      report(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`);
    });
  });
  const documents: string[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() === 'document') documents.push(response.headers()['content-security-policy'] ?? '');
  });
  await signIn(page);
  expect(documents.length).toBeGreaterThan(0);
  for (const policy of documents) {
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain('worker-src');
  }
  await checkStartup(page, violations);
  await selectTopic(page, topicCode);
  await openStage(page, stage);
  await expect(page.locator('h1').first()).toContainText(`#${topicCode}`);
  return { violations };
}

async function checkStartup(page: Page, violations: string[]) {
  // Zod probes eval at startup on each full navigation. All other policy violations must fail the test.
  await expect(page.getByRole('navigation', { name: 'Pipeline stages' })).toBeVisible();
  expect(violations.filter((text) => !/eval/.test(text))).toEqual([]);
  violations.length = 0;
}

const position = async (page: Page): Promise<number> => Number(await playerOf(page).getByLabel('Preview position').inputValue());

/** The live monitor has one narration element, independent of the voiceover file controls. */
const narration = (page: Page) => page.evaluate(() => {
  const audio = [...document.querySelectorAll('audio')].find((el) => !el.controls && el.src.includes('/api/media/download/'));
  return audio ? { time: audio.currentTime, paused: audio.paused, rate: audio.playbackRate, pitch: audio.preservesPitch } : null;
});

test('planned preview before narration', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const { violations } = await open(page, 'AI Animator');
  await expect(panelOf(page)).toContainText('No voiceover yet. Using storyboard timing.');
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 30.0 s (planned)');
  await checkInlineControls(page, 'planned');
  await playerOf(page).getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(1);
  const elapsed = await position(page);
  await playerOf(page).getByRole('button', { name: 'Expand preview' }).click();
  const dialog = page.getByRole('dialog', { name: 'Expanded preview' });
  await expect(dialog.getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
  await expect.poll(async () => Number(await dialog.getByLabel('Preview frame').inputValue()))
    .toBeGreaterThan((elapsed + 0.5) * 30);
  await expect(dialog.getByRole('button', { name: 'Mute' })).toHaveCount(0);
  await expect(dialog.getByText('Required wording from the brief')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Pause', exact: true }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${test.info().project.name}/expanded-planned.png` });
  expect(await scanAccessibility(page, { label: 'Expanded storyboard', include: 'dialog[open]' })).toEqual([]);
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(elapsed + 0.5);
  await playerOf(page).getByRole('button', { name: 'Pause' }).click();
  expect(violations).toEqual([]);
});

// A working monitor alone can hide a broken recording player. Exercise both audio elements independently.
async function checkRecording(page: Page, source: RegExp) {
  const recording = page.getByLabel('Voiceover recording', { exact: true });
  await expect(recording).toBeVisible();
  await expect(recording).toHaveAttribute('src', source);
  await expect.poll(() => recording.evaluate((el: HTMLAudioElement) =>
    el.error ? 'media error ' + el.error.code : el.readyState >= 1 ? 'ready' : 'loading',
  ), { timeout: 30_000 }).toBe('ready');
  await recording.evaluate((el: HTMLAudioElement) => el.play());
  await expect.poll(() => recording.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0.25);
  await recording.evaluate((el: HTMLAudioElement) => el.pause());
  await expect(recording).toHaveJSProperty('error', null);
  await expect(playerOf(page).locator('audio')).toHaveJSProperty('paused', true);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'WAV', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.wav$/);
  const bytes = await readFile(await file.path());
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 12)).toBe('WAVE');
  expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
  return createHash('sha256').update(bytes).digest('hex');
}

test('narration preview', async ({ page }) => {
  test.setTimeout(240_000);
  const { violations } = await open(page, 'AI Animator');
  const audioResponses: Response[] = [];
  page.on('response', (response) => {
    if (response.request().method() === 'GET' && response.url().includes(`/api/media/download/${topicCode}/`)) {
      audioResponses.push(response);
    }
  });
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  await page.getByRole('button', { name: /^Generate voiceover$/ }).click();
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)', { timeout: 180_000 });

  const wav = await checkRecording(page, /^blob:/);

  await openStage(page, 'AI Animator');
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)');
  await expect(panelOf(page)).not.toContainText('No voiceover yet');
  await checkInlineControls(page, 'narrated');
  const control = (name: string) => playerOf(page).getByRole('button', { name, exact: true });
  const take = playerOf(page).locator('audio');
  // Restore the actual level, even when it differs from the browser default.
  const originalLevel = 0.5;
  await take.evaluate((audio: HTMLAudioElement, level) => { audio.volume = level; }, originalLevel);
  // Linux WebKit reports the mixer's rounded level (e.g. 0.50000119 for 0.5).
  // Muted playback still requires exactly zero.
  const expectOriginalLevel = () =>
    expect.poll(() => take.evaluate((audio: HTMLAudioElement) => audio.volume)).toBeCloseTo(originalLevel, 4);
  await control('Mute').click();
  await control('Play').click();
  // On a busy host the first playback has taken more than 7 s to start.
  await expect(playerOf(page).getByText(/clear plastic cup|Freeze it overnight/).first()).toBeVisible({ timeout: 30_000 });
  await expect(take).toHaveJSProperty('paused', false);
  await expect(take).toHaveJSProperty('muted', true);
  await expect(take).toHaveJSProperty('volume', 0);
  await control('Unmute').click();
  await expect(take).toHaveJSProperty('muted', false);
  await expectOriginalLevel();
  const source = await take.evaluate((audio: HTMLAudioElement) => audio.currentSrc);
  const playback: Response[] = [];
  for (const response of audioResponses) {
    if (response.url() !== source) continue;
    const request = response.request();
    // WebKit labels native audio 'other'. Exclude its placeholder and any waveform fetch.
    if (request.resourceType() === 'media' || (await request.headerValue('sec-fetch-dest')) === 'audio') {
      playback.push(response);
    }
  }
  expect(playback.length).toBeGreaterThan(0);
  for (const response of playback) {
    expect([200, 206]).toContain(response.status());
    expect(response.headers()['content-type']).toMatch(/^audio\//i);
  }

  // Sound and captions share one clock: the 24.1 s take is slowed to fill 27 s, so it lags the video by its speed.
  await expect.poll(() => position(page), { timeout: 20_000 }).toBeGreaterThan(6);
  const before = await narration(page);
  expect(before).not.toBeNull();
  expect(before!.paused).toBe(false);
  expect(before!.pitch).toBe(true);
  expect(before!.rate).toBeGreaterThan(0.86);
  expect(before!.rate).toBeLessThan(0.93);
  // The captions leave out the silence at the start of the take, so the sound has to skip it.
  const timing = await page.request.get(`/api/media/timeline/${topicCode}`, { headers: { 'X-Studio-Request': '1' } });
  const { voiceover } = (await timing.json()) as { voiceover: { leadTrimSec: number } };
  expect(voiceover.leadTrimSec).toBeGreaterThan(0.05);
  const soundAt = (sec: number) => voiceover.leadTrimSec + sec * before!.rate;
  expect(Math.abs(before!.time - soundAt(await position(page)))).toBeLessThan(0.5);
  await playerOf(page).getByRole('button', { name: 'Pause' }).click();

  // Change our mind twice before resuming. An earlier unmute must not win.
  await control('Mute').click();
  await expect(take).toHaveJSProperty('muted', true);
  await control('Unmute').click();
  // A change while paused has to reach the media element when sound actually resumes.
  for (const muted of [true, false]) {
    await control(muted ? 'Mute' : 'Unmute').click();
    await expect(take).toHaveJSProperty('paused', true);
    await expect(control(muted ? 'Unmute' : 'Mute')).toBeVisible();
    const start = await position(page);
    await control('Play').click();
    await expect.poll(() => position(page)).toBeGreaterThan(start + 0.5);
    await expect(take).toHaveJSProperty('muted', muted);
    if (muted) await expect(take).toHaveJSProperty('volume', 0);
    else await expectOriginalLevel();
    await control('Pause').click();
    await expectOriginalLevel();
  }

  // Scrubbing moves the sound too.
  await playerOf(page).getByLabel('Preview position').fill('20');
  await expect(playerOf(page).getByText(/more space\. Same|mass, more space/).first()).toBeVisible();
  await expect.poll(async () => Math.abs(((await narration(page))?.time ?? 0) - soundAt(20))).toBeLessThan(0.1);
  if (SHOTS) await panelOf(page).screenshot({ path: `${SHOTS}/${test.info().project.name}/preview-stage3.png` });

  expect(violations).toEqual([]);

  // After a reload, a failed cache read must leave the authenticated file usable.
  let blocked = 0;
  await page.route('**/api/media/download/' + topicCode + '/*.wav?*', (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    blocked++;
    return route.fulfill({ status: 503, json: { error: 'Local copy unavailable' } });
  });
  await page.reload();
  await checkStartup(page, violations);
  await selectTopic(page, topicCode);
  await openStage(page, 'Video Producer');
  expect(await checkRecording(page, /^\/api\/media\/download\//)).toBe(wav);
  expect(blocked).toBeGreaterThan(0);
  expect(violations).toEqual([]);
});

test('guides', async ({ page }) => {
  await open(page, 'AI Animator');
  await expect(playerOf(page).getByLabel('Preview position')).toBeVisible();
  const guides = panelOf(page).getByLabel('Show safe zone and caption band');
  await playerOf(page).getByLabel('Preview position').fill('9.6');
  const canvas = playerOf(page).getByTestId('preview-canvas');
  await expect(canvas).toHaveAttribute('data-frame', '288');
  await playerOf(page).locator('summary').filter({ hasText: /^Inspect frame/ }).click();
  const save = async (name: string, suffix = '') => {
    const requested = page.waitForEvent('download');
    await playerOf(page).getByRole('button', { name, exact: true }).click();
    const download = await requested;
    expect(download.suggestedFilename()).toBe(`verio-preview-frame-0288${suffix}.png`);
    const pixels = execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-i', await download.path(), '-frames:v', '1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ], { maxBuffer: 8_000_000 });
    expect(pixels.byteLength).toBe(1080 * 1920 * 3);
    return pixels;
  };
  const original = await save('Save frame');
  await expect(playerOf(page).getByText('Safe zone')).toHaveCount(0);
  await guides.check();
  await expect(canvas).toHaveAttribute('data-frame', '288');
  await expect(playerOf(page).getByText('Safe zone')).toBeVisible();
  await expect(playerOf(page).getByText('Caption band')).toBeVisible();
  expect((await save('Save clean frame')).equals(original)).toBe(true);
  const marked = await save('Save with guides', '-guides');
  // The dashed safe-zone outline starts at x 90, y 270. Its first stroke covers this pixel.
  const start = (271 * 1080 + 93) * 3;
  expect(marked.subarray(start, start + 3).equals(original.subarray(start, start + 3))).toBe(false);
  await expect(guides).toBeChecked();
  await expect(canvas).toHaveAttribute('data-frame', '288');
  await guides.uncheck();
  await expect(playerOf(page).getByText('Safe zone')).toHaveCount(0);
  await expect(playerOf(page).getByText('Caption band')).toHaveCount(0);
});

test('keyboard', async ({ page }) => {
  await open(page, 'AI Animator');
  const slider = playerOf(page).getByLabel('Preview position');
  await expect(slider).toBeVisible();
  // The preview must not take the focus when it appears.
  expect(await playerOf(page).evaluate((el) => el.contains(document.activeElement))).toBe(false);

  const guides = panelOf(page).getByLabel('Show safe zone and caption band');
  await panelOf(page).scrollIntoViewIfNeeded();
  await pressUntilFocused(page, guides, { max: 200 });
  await page.keyboard.press('Space');
  await expect(guides).toBeChecked();

  await pressUntilFocused(page, slider, { max: 3 });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => position(page)).toBeGreaterThan(0);

  const play = playerOf(page).getByRole('button', { name: /^(Play|Pause)$/ });
  await pressUntilFocused(page, play, { max: 3 });
  const start = await position(page);
  await page.keyboard.press('Space');
  await expect(play).toHaveText('Pause');
  await expect.poll(() => position(page)).toBeGreaterThan(start + 0.5);
  await expectFocusVisible(page, 'play button while playing');
  await page.keyboard.press('Space');
  await expect(play).toHaveText('Play');
});

test('axe', async ({ page }) => {
  await open(page, 'AI Animator');
  for (const stage of ['AI Animator', 'Video Producer'] as const) {
    await openStage(page, stage);
    await expect(playerOf(page).getByLabel('Preview position')).toBeVisible();
    await panelOf(page).getByLabel('Show safe zone and caption band').check();
    expect(await scanAccessibility(page, { label: `${stage} preview`, include: '[data-testid="video-preview"]' })).toEqual([]);
  }
});

test('Stage 4 shows the preview and the narration length', async ({ page }) => {
  const { violations } = await open(page, 'Video Producer');
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)');
  const source = page.getByRole('group', {name:'Preview monitor source'});
  await expect(source.getByRole('button',{name:'Preview',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTestId('video-preview-canvas')).toHaveCount(0);
  await source.getByRole('button',{name:'Storyboard tools'}).click();
  await expect(playerOf(page)).toHaveCount(0);
  await expect(page.getByLabel('Scrub video timeline')).toHaveAttribute('max', '27');
  await expect(page.getByRole('button',{name:'Safe Zone',exact:true})).toBeVisible();
  await source.getByRole('button',{name:'Preview',exact:true}).click();
  await playerOf(page).getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => position(page), { timeout: 20_000 }).toBeGreaterThan(5);
  await playerOf(page).getByRole('button', { name: 'Pause' }).click();
  await checkInlineControls(page, 'producer');
  const shots = SHOTS && `${SHOTS}/${test.info().project.name}`;
  if (shots) await panelOf(page).screenshot({ path: `${shots}/preview-stage4.png` });
  await expandedPreview(page, shots);
  expect(violations).toEqual([]);
});

async function checkInlineControls(page: Page, view: 'planned' | 'narrated' | 'producer') {
  const controls: [string, Locator][] = [
    ['Play', playerOf(page).getByRole('button', { name: 'Play', exact: true })],
    ['Expand', playerOf(page).getByRole('button', { name: 'Expand preview' })],
    ['Inspect frame', playerOf(page).locator('summary').filter({ hasText: /^Inspect frame/ })],
  ];
  if (view !== 'planned') controls.push(['Mute', playerOf(page).getByRole('button', { name: 'Mute', exact: true })]);
  const dock = page.getByTestId(view === 'producer' ? 'stage4-next-bar' : 'stage3-next-bar');
  const shots = SHOTS && `${SHOTS}/${test.info().project.name}`;
  const original = page.viewportSize();
  for (const [width, height] of [[1600, 1100], [1440, 900], [1280, 800], [1280, 720], [1024, 768], [1024, 720]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    }), { message: `No horizontal scroll at ${width}×${height}` }).toBeLessThanOrEqual(1);
    await expect(playerOf(page).getByTestId('preview-canvas')).toBeVisible();
    await panelOf(page).evaluate((panel) => {
      window.scrollTo(0, 0);
      panel.parentElement?.scrollTo(0, 0);
    });
    // A native scrollbar can take a 1024px window below the CSS large-screen breakpoint.
    if (view !== 'producer') {
      const heading = page.locator('#storyboard-panels-heading');
      await expect(heading).toBeInViewport();
      const preview = (await panelOf(page).boundingBox())!;
      expect((await heading.boundingBox())!.x).toBeGreaterThanOrEqual(preview.x + preview.width);
    }
    // A trial click would auto-scroll, masking a button hidden behind the fixed dock.
    for (const [label, control] of controls) {
      await expect.poll(async () => {
        const bar = await dock.boundingBox();
        if (!bar) return false;
        return control.evaluate((button, dockTop) => {
          const { x, y, width, height, bottom } = button.getBoundingClientRect();
          return bottom <= dockTop && button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }, bar.y);
      }, { message: `${view} · ${label} receives clicks above actions at ${width}×${height}` }).toBe(true);
    }
    if (shots) await page.screenshot({ path: `${shots}/${view}-${width}x${height}.png` });
  }
  // Leave Video Producer at the smallest size for the expanded-view checks.
  if (view !== 'producer' && original) await page.setViewportSize(original);
}

async function expandedPreview(page: Page, shots?: string) {
  const player = playerOf(page);
  const expand = player.getByRole('button', { name: 'Expand preview' });
  const compact = player.getByTestId('preview-canvas');
  const dialog = page.getByRole('dialog', { name: 'Expanded preview' });
  const large = dialog.locator('canvas');
  const frame = dialog.getByLabel('Preview frame');
  const action = (name: string) => dialog.getByRole('button', { name, exact: true });
  const guides = 'Show safe zone and caption band';
  await player.getByLabel('Preview position').fill('6.2');
  await expect(compact).toHaveAttribute('data-frame', '186');
  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(action('Play')).toBeFocused();
  await expect(large).toHaveAttribute('data-frame', '186');
  const width = (c: Locator) => c.evaluate((el) => el.getBoundingClientRect().width);
  expect(await width(large)).toBeGreaterThan(1.75 * await width(compact));
  expect(await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  expect(await large.evaluate((canvas: HTMLCanvasElement) => {
    const small = document.querySelector<HTMLCanvasElement>('[data-testid="preview-canvas"]')!;
    return canvas.toDataURL() === small.toDataURL();
  })).toBe(true);
  if (shots) await page.screenshot({ path: `${shots}/expanded-preview.png` });
  expect(await scanAccessibility(page, { label: 'Expanded preview', include: 'dialog[open]' })).toEqual([]);
  await action('Mute').click();
  await dialog.getByLabel(guides).check();
  await expect(action('Save clean frame')).toBeVisible();
  await expect(action('Save with guides')).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/expanded-with-guides.png` });
  await frame.press('ArrowRight');
  await expect(large).toHaveAttribute('data-frame', '187');
  await action('Previous frame').click();
  await expect(large).toHaveAttribute('data-frame', '186');
  await dialog.getByLabel('Jump to scene').selectOption({ index: 2 });
  await expect(dialog.getByLabel('Jump to scene')).toHaveValue('3');
  await action('Play').click();
  const playingFrom = Number(await frame.inputValue());
  await expect.poll(async () => Number(await frame.inputValue())).toBeGreaterThan(playingFrom + 5);
  await action('Pause').click();
  const end = await frame.inputValue();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(expand).toBeFocused();
  await expect(compact).toHaveAttribute('data-frame', end);
  await expect(player.getByRole('button', { name: 'Unmute' })).toBeVisible();
  await expect(panelOf(page).getByLabel(guides)).toBeChecked();
  await expect(player.locator('audio')).toHaveCount(1);
}
