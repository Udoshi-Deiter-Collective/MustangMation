import { expect, test, type Locator, type Page } from '@playwright/test';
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
  // Zod tests once, at sign-in, whether it may compile code; the policy refuses and Zod carries on without. That is the
  // whole app's, not the preview's, so only that exact report is dropped: anything else at sign-in still fails.
  await expect(page.getByRole('navigation', { name: 'Pipeline stages' })).toBeVisible();
  expect(violations.filter((text) => !/eval/.test(text))).toEqual([]);
  violations.length = 0;
  await selectTopic(page, topicCode);
  await openStage(page, stage);
  await expect(page.locator('h1').first()).toContainText(`#${topicCode}`);
  return { violations };
}

const position = async (page: Page): Promise<number> => Number(await playerOf(page).getByLabel('Preview position').inputValue());

/** The live monitor has one narration element, independent of the voiceover file controls. */
const narration = (page: Page) => page.evaluate(() => {
  const audio = [...document.querySelectorAll('audio')].find((el) => !el.controls && el.src.includes('/api/media/download/'));
  return audio ? { time: audio.currentTime, paused: audio.paused, rate: audio.playbackRate, pitch: audio.preservesPitch } : null;
});

test('planned preview before narration', async ({ page }) => {
  const { violations } = await open(page, 'AI Animator');
  await expect(panelOf(page)).toContainText('No voiceover yet. These are the storyboard\'s planned timings.');
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 30.0 s (planned)');
  await playerOf(page).getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(1);
  await playerOf(page).getByRole('button', { name: 'Pause' }).click();
  expect(violations).toEqual([]);
});

test('narration preview', async ({ page }) => {
  test.setTimeout(240_000);
  const { violations } = await open(page, 'AI Animator');
  const audioStatuses: number[] = [];
  page.on('response', (response) => {
    const isMedia = response.request().resourceType() === 'media';
    if (isMedia && response.url().includes(`/api/media/download/${topicCode}/`)) audioStatuses.push(response.status());
  });
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  await page.getByRole('button', { name: /^Generate voiceover$/ }).click();
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)', { timeout: 180_000 });

  await openStage(page, 'AI Animator');
  await expect(page.getByTestId('preview-length')).toHaveText('Length: 27.0 s (from the voiceover)');
  await expect(panelOf(page)).not.toContainText('No voiceover yet');
  await playerOf(page).getByRole('button', { name: 'Play' }).click();
  // On a busy host the first playback has taken more than 7 s to start.
  await expect(playerOf(page).getByText(/clear plastic cup|Freeze it overnight/).first()).toBeVisible({ timeout: 30_000 });
  expect(audioStatuses.length).toBeGreaterThan(0);
  expect(audioStatuses.every((status) => status === 200 || status === 206)).toBe(true);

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

  const take = playerOf(page).locator('audio');
  await playerOf(page).getByRole('button', { name: 'Mute', exact: true }).click();
  await expect(take).toHaveJSProperty('muted', true);
  await playerOf(page).getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect(take).toHaveJSProperty('muted', false);

  // Scrubbing moves the sound too.
  await playerOf(page).getByLabel('Preview position').fill('20');
  await expect(playerOf(page).getByText(/more space\. Same|mass, more space/).first()).toBeVisible();
  await expect.poll(async () => Math.abs(((await narration(page))?.time ?? 0) - soundAt(20))).toBeLessThan(0.1);
  if (SHOTS) await panelOf(page).screenshot({ path: `${SHOTS}/preview-stage3.png` });
  expect(violations).toEqual([]);
});

test('guides', async ({ page }) => {
  await open(page, 'AI Animator');
  await expect(playerOf(page).getByLabel('Preview position')).toBeVisible();
  const guides = panelOf(page).getByLabel('Show safe zone and caption band');
  await playerOf(page).getByLabel('Preview position').fill('9.6');
  const canvas = playerOf(page).getByTestId('preview-canvas');
  await expect(canvas).toHaveAttribute('data-frame', '288');
  await expect(playerOf(page).getByText('Safe zone')).toHaveCount(0);
  await guides.check();
  await expect(canvas).toHaveAttribute('data-frame', '288');
  await expect(playerOf(page).getByText('Safe zone')).toBeVisible();
  await expect(playerOf(page).getByText('Caption band')).toBeVisible();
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
  for (const [width,height] of [[1440,900],[1024,768]]) {
    await page.setViewportSize({width,height});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
    await expect(playerOf(page).getByTestId('preview-canvas')).toBeVisible();
    await page.evaluate(()=>window.scrollTo(0,0));
    const control = playerOf(page).getByRole('button',{name:'Play',exact:true});
    const dock = page.getByTestId('stage4-next-bar');
    await expect.poll(async()=>{
      const box=await control.boundingBox(), bar=await dock.boundingBox();
      return box && bar && box.y+box.height<=bar.y;
    },{message:`Transport unobscured above actions at ${width}×${height}`}).toBe(true);
    if (SHOTS) await page.screenshot({path:SHOTS+'/monitor-'+width+'.png'});
  }
  if (SHOTS) await panelOf(page).screenshot({ path: `${SHOTS}/preview-stage4.png` });
  expect(violations).toEqual([]);
});
