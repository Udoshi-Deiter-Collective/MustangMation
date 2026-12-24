import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { SceneClipView, TopicProvenance, VideoTakeView } from '../src/types/provenance';
import { makeJob } from '../src/utils/jobFixture';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { NO_VIDEO_PROVIDERS, type VideoProviderReadiness } from '../src/utils/wholeVideo';
import { openAdminFromMenu, openStage, pickFromStageMenu, signIn } from './support/studio';

let topicCode = '';
test.beforeEach(async ({ browser }) => { topicCode = await createSampleCopyTopic(browser, 'Video generation e2e'); });
test.afterEach(async ({ browser }) => { await removeSampleCopyTopic(browser, topicCode); });

/** The test server holds no keys, so the connected providers are reported here. */
async function connectProviders(page: Page, connected: () => Partial<VideoProviderReadiness>): Promise<void> {
  await page.route('**/api/settings/summary', async (route) => {
    const body = (await (await route.fetch()).json()) as Record<string, unknown>;
    await route.fulfill({ json: { ...body, videoProviders: { ...NO_VIDEO_PROVIDERS, ...connected() } } });
  });
}

test('a style can be chosen in Stage 2D, exported in the manifest, shown in Stage 3D, and managed', async ({ page }) => {
  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Script Writer');
  const picker = page.getByLabel('Video style', { exact: true });
  await expect(picker).toHaveValue('cut-paper-shadowbox');
  await page.getByRole('button', { name: 'Manage styles' }).click();
  const manager = page.getByTestId('style-manager');
  await manager.getByRole('button', { name: 'Make 1990s hand-painted anime the default' }).click();
  await expect(picker.locator('option', { hasText: '1990s hand-painted anime (default)' })).toHaveCount(1);
  // Nothing was chosen for this video, so it follows the default.
  await expect(picker).toHaveValue('anime-90s');
  await expect(page.getByText('Regenerate it to use')).toHaveCount(0);

  await manager.getByRole('button', { name: 'Add a style' }).click();
  await manager.getByLabel('Style name').fill('Ink wash');
  await manager.getByLabel('How it should look').fill('Loose ink wash on rice paper');
  await manager.getByRole('button', { name: 'Save style' }).click();
  // A built-in style also has "Ink Wash" in its name.
  await expect(picker.locator('option', { hasText: /^Ink wash$/ })).toHaveCount(1);
  await picker.selectOption({ label: 'Ink wash' });
  await expect(picker.locator('option:checked')).toHaveText('Ink wash');

  // Export Manifest reflects the chosen style from Section 2D.
  await pickFromStageMenu(page, 'Export manifest');
  await expect(page.getByTestId('stage2-manifest-style-badge')).toContainText('Style: Ink wash');
  await expect(page.getByTestId('stage2-manifest-textarea')).toHaveValue(/Video Style: Ink wash/);
  await expect(page.getByTestId('stage2-manifest-textarea')).toHaveValue(/Loose ink wash on rice paper/);
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Section 3D shows a read-only summary with a jump back to Stage 2D.
  await openStage(page, 'AI Animator');
  const summary3d = page.getByTestId('stage3-video-style');
  await expect(summary3d).toContainText('Ink wash');
  await expect(summary3d).toContainText('Loose ink wash on rice paper');
  await summary3d.getByRole('button', { name: 'Change in Stage 2D' }).click();
  await expect(page.getByTestId('stage2-video-style')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('styles.png'), fullPage: true });

  await page.getByRole('button', { name: 'Manage styles' }).click();
  await manager.getByRole('button', { name: 'Delete Ink wash' }).click();
  await manager.getByRole('button', { name: 'Delete style' }).click();
  await expect(picker.locator('option:checked')).toHaveText('Ink wash (deleted)');
  await picker.selectOption('anime-90s');
  await manager.getByRole('button', { name: 'Make Backlit Cut-Paper Shadowbox the default' }).click();
  await expect(picker.locator('option', { hasText: 'Backlit Cut-Paper Shadowbox (default)' })).toHaveCount(1);
  await expect(picker).toHaveValue('anime-90s');
});

test('the whole video is one purchase, made only after the cost is accepted', async ({ page }) => {
  const submitted: { kind: string; model?: string; prompt?: string; force?: boolean }[] = [];
  const selected: string[] = [];
  let takes: VideoTakeView[] = [];
  let clips: SceneClipView[] = [];
  let blockedReason: string | null = null;
  await connectProviders(page, () => ({ runway: true }));
  // Runway is never contacted: the submission is answered here and the finished video is reported by the provenance reply.
  const withTakes = (body: TopicProvenance): TopicProvenance => ({
    ...body, visuals: { mode: takes.length ? 'video' : 'studio', clips, videoTakes: takes, blockedReason },
  });
  let provenance: TopicProvenance | null = null;
  await page.route('**/api/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as { topicId: number; kind: string };
    submitted.push(body);
    const job = makeJob({
      id: randomUUID(), kind: 'video', topicId: body.topicId, topicCode, sceneNumber: null, steps: ['queued', 'submitted', 'processing', 'downloading'],
      provider: 'runway', paid: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    return route.fulfill({ status: 202, json: { job, deduplicated: null, chained: null } });
  });
  await page.route('**/api/topics/*/provenance', async (route) => {
    provenance = (await (await route.fetch()).json()) as TopicProvenance;
    await route.fulfill({ json: withTakes(provenance) });
  });
  await page.route('**/api/topics/*/video-takes/*/select', async (route) => {
    const id = route.request().url().split('/').at(-2)!;
    selected.push(id);
    takes = takes.map((t) => ({ ...t, selected: String(t.versionId) === id }));
    await route.fulfill({ json: { provenance: withTakes(provenance!) } });
  });

  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Animator');
  const panel = page.getByTestId('whole-video');
  await expect(panel).toContainText('Approve the storyboard to generate its video.');
  await expect(panel.getByRole('button', { name: 'Generate video' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /scene clip|this scene/i })).toHaveCount(0);
  await page.getByRole('button', { name: /Approve storyboard/i }).first().click();
  await expect(panel.getByRole('button', { name: 'Generate video' })).toBeEnabled();
  await expect(panel.getByLabel('Video model')).toHaveValue('muse_video_2');
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('one 30-second video with Muse Video 2 on Runway and costs about $2.40, charged to your Runway account');
  await panel.getByLabel('Video model').selectOption('pixverse_v7');
  await expect(page.getByTestId('video-confirm')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('PixVerse V7 on Runway and costs about $4.27');
  expect(submitted).toHaveLength(0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('confirm.png') });
  await panel.getByRole('button', { name: /^Generate for about/ }).click();
  await expect(page.getByTestId('video-job-panel')).toBeVisible();
  expect(submitted.map(({ kind, model, prompt, force }) => ({ kind, model, prompt, force }))).toEqual([{ kind: 'video', model: 'pixverse_v7', prompt: undefined, force: undefined }]);
  await expect(panel.getByRole('button', { name: 'Generate video' })).toHaveCount(0);

  const take = (version: number, over: Partial<VideoTakeView>): VideoTakeView => ({
    versionId: 900 + version, version, downloadUrl: `/api/media/download/${topicCode}/video-${version}.mp4`, model: 'muse_video_2', createdAt: new Date().toISOString(), selected: false, state: 'current', ...over,
  });
  takes = [take(3, { selected: true, state: 'stale', model: 'pixverse_v7' }), take(2, {}), take(1, { state: 'stale' })];
  blockedReason = 'The scenes, style or characters changed after the video was made.';
  await page.reload();
  await openStage(page, 'AI Animator');
  await expect(panel.getByTestId('whole-video-player')).toHaveCount(1);
  await expect(page.locator('main video')).toHaveCount(1);
  await expect(panel).toContainText('Take 3 · PixVerse V7 on Runway');
  await expect(panel).toContainText('Generate again to match them.');
  await page.screenshot({ path: test.info().outputPath('takes.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await panel.screenshot({ path: test.info().outputPath('phone.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.getByTestId('take-2').getByRole('button', { name: 'Use this take' }).click();
  await expect(panel).toContainText('Stage 4 uses this video.');
  expect(selected).toEqual(['902']);
  // The chosen model already has a video of this storyboard, so buying again is named as another take.
  await expect(panel.getByRole('button', { name: 'Make another take' })).toBeEnabled();

  // Scene clips made earlier stay available: Stage 4 offers them as another picture.
  clips = [{ sceneNumber: 1, versionId: 800, downloadUrl: null, provider: 'omni', state: 'current' }];
  await page.reload();
  await openStage(page, 'Video Producer');
  const source = page.getByTestId('visual-source');
  await expect(source).toContainText('uses your generated video as its picture, and adds the voiceover');
  await expect(source.getByRole('button')).toHaveText(['Use the scene clips', 'Use drawn graphics instead']);
  await source.screenshot({ path: test.info().outputPath('stage4-source.png') });
  await expect(page.getByText(blockedReason).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('stage4-whole.png') });
});

test('the model list follows the connected providers, and says how each one charges', async ({ page }) => {
  let connected: Partial<VideoProviderReadiness> = {};
  await connectProviders(page, () => connected);
  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Animator');
  // With nothing to generate a video with, approving goes straight on to Stage 4.
  await page.getByRole('button', { name: 'Approve & continue' }).click();
  await expect(page.locator('h1', { hasText: '9:16 Master Assembly' })).toBeVisible();
  await openStage(page, 'AI Animator');
  const panel = page.getByTestId('whole-video');
  const model = panel.getByLabel('Video model');
  await expect(panel.getByTestId('video-blocked')).toContainText('No video provider is connected yet.');
  await expect(panel.getByRole('button', { name: 'Generate video' })).toBeDisabled();

  connected = { omni: true, openart: true };
  await page.reload();
  await openStage(page, 'AI Animator');
  await expect(model.locator('optgroup')).toHaveCount(2);
  await expect(model).toHaveValue('google_omni');
  await expect(panel.getByTestId('video-providers-missing')).toContainText('Not connected: Runway, Higgsfield and fal.ai.');
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('with Google Omni 1.2 and costs about $2.09, charged to your Google Gemini API account.');
  await model.selectOption('openart_pixverse_v7');
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('It uses credits from the OpenArt account signed in on the studio server');
  await expect(panel.getByRole('button', { name: 'Generate with plan credits' })).toBeEnabled();
  await panel.screenshot({ path: test.info().outputPath('providers.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await panel.screenshot({ path: test.info().outputPath('providers-phone.png') });
});

test('Admin offers every video provider, and OpenArt explains its sign-in instead of asking for a key', async ({ page }) => {
  await signIn(page);
  await openAdminFromMenu(page);
  await page.getByRole('button', { name: /AI & Media/ }).first().click();
  for (const name of [/^Runway/, /^Higgsfield/, /^fal\.ai/, /^OpenArt/]) await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('OpenArt has no API keys.')).toBeVisible();
  await page.getByRole('heading', { name: /^OpenArt/ }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('admin-providers.png') });
});

test('with Google Omni chosen in Admin, video is still bought one clip per scene', async ({ page }) => {
  await page.route('**/api/settings/summary', async (route) => {
    const body = (await (await route.fetch()).json()) as { routing: Record<string, string> };
    await route.fulfill({ json: { ...body, routing: { ...body.routing, sceneClips: 'omni' } } });
  });
  const submitted: { sceneNumber: number; prompt?: string }[] = [];
  let clips: SceneClipView[] = [];
  let blockedReason: string | null = null;
  // Google is never contacted: submissions are answered here and the finished clips are reported by the provenance reply.
  await page.route('**/api/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as { topicId: number; sceneNumber: number };
    submitted.push(body);
    const job = makeJob({
      id: randomUUID(), kind: 'scene_clip', topicId: body.topicId, topicCode, sceneNumber: body.sceneNumber, steps: ['queued', 'processing'],
      provider: 'omni', paid: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    return route.fulfill({ status: 202, json: { job, deduplicated: null, chained: null } });
  });
  await page.route('**/api/topics/*/provenance', async (route) => {
    const body = (await (await route.fetch()).json()) as TopicProvenance;
    await route.fulfill({ json: { ...body, visuals: { mode: clips.length ? 'clips' : 'studio', clips, videoTakes: [], blockedReason } } });
  });

  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Animator');
  const panel = page.getByTestId('video-generation');
  await expect(panel).toContainText('Approve the storyboard to generate its video.');
  await expect(panel.getByRole('button', { name: 'Generate video' })).toBeDisabled();
  await page.getByRole('button', { name: /Approve storyboard/i }).first().click();
  await expect(panel.getByRole('button', { name: 'Generate video' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText(/costs about \$\d+\.\d\d, charged to your Google account/);
  expect(submitted).toHaveLength(0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('confirm.png') });
  await panel.getByRole('button', { name: /^Generate for about/ }).click();
  await expect(panel).toContainText(/, \d+ being made/);
  // The confirmation closes once every scene has been submitted.
  await expect(page.getByTestId('video-confirm')).toHaveCount(0);
  await expect(page.getByText('Approved for Stage 4 production').first()).toBeVisible();
  const sceneNumbers = submitted.map((s) => s.sceneNumber);
  expect(new Set(sceneNumbers).size).toBe(sceneNumbers.length);
  expect(submitted.every((s) => s.prompt === undefined)).toBe(true);
  await expect(panel.getByRole('button', { name: 'Generate video' })).toHaveCount(0);

  clips = sceneNumbers.map((sceneNumber, i) => ({
    sceneNumber, versionId: 900 + i, downloadUrl: `/api/media/download/${topicCode}/clip-${sceneNumber}.mp4`, provider: 'omni', state: i === 1 ? 'stale' : 'current',
  }));
  blockedReason = `Scene ${sceneNumbers[1]} changed after the video was made.`;
  await page.reload();
  await openStage(page, 'AI Animator');
  await expect(page.locator('[data-testid^="scene-video-"]')).toHaveCount(sceneNumbers.length);
  // The clips have their own row; the storyboard keeps its drawings.
  await expect(panel.locator('video')).toHaveCount(sceneNumbers.length);
  await expect(page.locator('main video')).toHaveCount(sceneNumbers.length);
  await expect(page.locator('main canvas')).toHaveCount(sceneNumbers.length);
  await expect(page.getByText('Out of date', { exact: true })).toHaveCount(1);
  await expect(panel).toContainText('1 scene out of date');
  await page.screenshot({ path: test.info().outputPath('storyboard.png'), fullPage: true });
  await openStage(page, 'Video Producer');
  await expect(page.getByTestId('visual-source')).toContainText('joins your generated clips');
  await expect(page.getByText('The generated video has its own narration, so no voiceover is needed.')).toBeVisible();
  await expect(page.getByText(blockedReason).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('stage4.png') });
});
