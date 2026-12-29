import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import { databaseUrlFor, TEST_DB_NAME_RE } from '../server/db/testDb';
import { LEGACY_WORKSPACE_ID } from '../server/db/workspaceScope';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { CUT_PAPER_SHADOWBOX_STYLE } from '../src/data/visualStyles';
import type { AdminSettings } from '../src/types/admin';
import type { SceneClipView, TopicProvenance, VideoTakeView } from '../src/types/provenance';
import { makeJob } from '../src/utils/jobFixture';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { formatUsd } from '../src/utils/videoClips';
import {
  NO_VIDEO_PROVIDERS, VIDEO_MODELS, VIDEO_PROVIDERS, defaultVideoModel, estimateVideoCostUsd, videoModelName, videoSeconds, videoShots,
  type VideoModelId, type VideoProviderReadiness,
} from '../src/utils/wholeVideo';
import { expectNoSeriousViolations } from './support/axe';
import { openAdminFromMenu, openStage, signIn } from './support/studio';

async function openFilmSettings(page:Page) {
  await openStage(page,'Video Producer');
  const film = page.getByTestId('film-takes');
  await expect(film).toBeVisible();
  if (!await film.evaluate((el:HTMLDetailsElement) => el.open)) await film.locator('summary').first().click();
  await expect(film.getByTestId('whole-video')).toBeVisible();
}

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

/** The storyboard every topic here holds, in the default style. */
const SAMPLE_CONTENT = {
  style: CUT_PAPER_SHADOWBOX_STYLE.prompt, characters: SAMPLE_RUN_TOPIC_13.stage3!.characters ?? '', ...videoShots(SAMPLE_RUN_TOPIC_13.stage3!.scenes),
};

/** What the confirmation says about the cost, from the catalogue. */
function costSentence(model: VideoModelId): string {
  const provider = VIDEO_PROVIDERS[VIDEO_MODELS[model].provider];
  const usd = estimateVideoCostUsd(model, videoSeconds(model, SAMPLE_CONTENT.totalSec)!);
  return usd === null
    ? `with ${videoModelName(model)}. It uses credits from the ${provider.account} account signed in on the studio server`
    : `with ${videoModelName(model)} and costs about ${formatUsd(usd)}, charged to your ${provider.account} account.`;
}

/** Writes what an earlier version of the studio left behind, straight into this run's scratch database. */
async function withScratchDb<T>(work: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const name = process.env.E2E_DATABASE_NAME ?? '';
  if (!TEST_DB_NAME_RE.test(name)) throw new Error('This test writes to the scratch database only.');
  const sql = postgres(databaseUrlFor(name), { max: 1, onnotice: () => {} });
  try {
    return await work(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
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
  await page.getByTestId('stage-menu').click();
  await page.getByTestId('stage2-export-manifest').click();
  await expect(page.getByTestId('stage2-manifest-style-badge')).toContainText('Style: Ink wash');
  await expect(page.getByTestId('stage2-manifest-textarea')).toHaveValue(/Video Style: Ink wash/);
  await expect(page.getByTestId('stage2-manifest-textarea')).toHaveValue(/Loose ink wash on rice paper/);
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Section 3D shows a read-only summary with a jump back to Stage 2D.
  await openStage(page, 'AI Animator');
  const summary3d = page.getByTestId('stage3-video-style');
  await expect(summary3d).toContainText('Ink wash');
  await expect(summary3d).toContainText('Loose ink wash on rice paper');
  await summary3d.getByRole('button', { name: 'Change theme in Script' }).click();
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
  await openFilmSettings(page);
  const panel = page.getByTestId('whole-video');
  await expect(panel).toContainText('Approve the storyboard to generate its video.');
  await expect(panel.getByRole('button', { name: 'Generate picture only' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /scene clip|this scene/i })).toHaveCount(0);
  await page.getByTestId('stage4-next-bar').getByRole('button', {name:'Approve storyboard'}).click();
  await expect(panel.getByRole('button', { name: 'Generate picture only' })).toBeEnabled();
  await expect(panel.getByLabel('Video model')).toHaveValue('muse_video_2');
  await panel.getByRole('button', { name: 'Generate picture only' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('one 30-second video with Muse Video 2 on Runway and costs about $2.40, charged to your Runway account');
  await panel.getByLabel('Video model').selectOption('pixverse_v7');
  await expect(page.getByTestId('video-confirm')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Generate picture only' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('PixVerse V7 on Runway and costs about $4.27');
  expect(submitted).toHaveLength(0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('confirm.png') });
  await panel.getByRole('button', { name: /^Generate for about/ }).click();
  await expect(page.getByTestId('video-job-panel')).toBeVisible();
  expect(submitted.map(({ kind, model, prompt, force }) => ({ kind, model, prompt, force }))).toEqual([{ kind: 'video', model: 'pixverse_v7', prompt: undefined, force: undefined }]);
  await expect(panel.getByRole('button', { name: 'Generate picture only' })).toHaveCount(0);

  const take = (version: number, over: Partial<VideoTakeView>): VideoTakeView => ({
    versionId: 900 + version, version, downloadUrl: `/api/media/download/${topicCode}/video-${version}.mp4`, model: 'muse_video_2', createdAt: new Date().toISOString(), selected: false, state: 'current', ...over,
  });
  takes = [take(3, { selected: true, state: 'stale', model: 'pixverse_v7' }), take(2, {}), take(1, { state: 'stale' })];
  blockedReason = 'The scenes, style or characters changed after the video was made.';
  await page.reload();
  await openFilmSettings(page);
  await expect(panel.getByTestId('whole-video-player')).toHaveCount(1);
  await expect(page.locator('main video')).toHaveCount(1);
  await expect(panel).toContainText('Take 3 · PixVerse V7 on Runway');
  await expect(panel).toContainText('Generate again to match them.');
  await page.screenshot({ path: test.info().outputPath('takes.png'), fullPage: true });
  await page.setViewportSize({ width: 1200, height: 800 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await panel.screenshot({ path: test.info().outputPath('laptop.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.getByTestId('take-2').getByRole('button', { name: 'Use this take' }).click();
  await expect(panel).toContainText('Stage 4 uses this video.');
  expect(selected).toEqual(['902']);
  // The chosen model already has a video of this storyboard, so buying again is named as another take.
  await expect(panel.getByRole('button', { name: 'Make another take' })).toBeEnabled();

  // Scene clips made earlier are never offered as the picture.
  clips = [{ sceneNumber: 1, versionId: 800, downloadUrl: null, provider: 'omni', state: 'current' }];
  await page.reload();
  await openStage(page, 'Video Producer');
  const source = page.getByTestId('visual-source');
  await expect(source).toContainText('uses your generated video as its picture, and adds the voiceover');
  await expect(source.getByRole('button')).toHaveText(['Use drawn graphics instead']);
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
  await page.getByRole('button', { name: 'Approve & review generation' }).click();
  await expect(page.locator('h1', { hasText: '9:16 Master Assembly' })).toBeVisible();
  await openFilmSettings(page);
  const panel = page.getByTestId('whole-video');
  const model = panel.getByLabel('Video model');
  await expect(panel.getByTestId('video-blocked')).toContainText('No video provider is connected yet.');
  await expect(panel.getByRole('button', { name: 'Generate picture only' })).toBeDisabled();

  // Omni is the default only when nothing else is connected.
  connected = { omni: true };
  await page.reload();
  await openFilmSettings(page);
  await expect(model).toHaveValue('google_omni');
  await panel.getByRole('button', { name: 'Generate picture only' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText(costSentence('google_omni'));

  connected = { omni: true, openart: true };
  const preferred = defaultVideoModel(SAMPLE_CONTENT, { ...NO_VIDEO_PROVIDERS, ...connected });
  expect(VIDEO_MODELS[preferred].provider).toBe('openart');
  await page.reload();
  await openFilmSettings(page);
  await expect(model.locator('optgroup')).toHaveCount(2);
  await expect(model).toHaveValue(preferred);
  await expect(panel.getByTestId('video-providers-missing')).toContainText('Not connected: Runway, Higgsfield and fal.ai.');
  await panel.getByRole('button', { name: 'Generate picture only' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText(costSentence(preferred));
  await model.selectOption('openart_pixverse_v7');
  await panel.getByRole('button', { name: 'Generate picture only' }).click();
  await expect(page.getByTestId('video-confirm')).toContainText('It uses credits from the OpenArt account signed in on the studio server');
  await expect(panel.getByRole('button', { name: 'Generate with plan credits' })).toBeEnabled();
  await panel.screenshot({ path: test.info().outputPath('providers.png') });
  await page.setViewportSize({ width: 1200, height: 800 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await panel.screenshot({ path: test.info().outputPath('providers-laptop.png') });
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

test('posting a scene clip is refused', async ({ page }) => {
  await signIn(page);
  const res = await page.request.post(`/api/media/scene-clips/${topicCode}/1`, { headers: { 'X-Studio-Request': '1' }, data: {} });
  expect(res.status()).toBe(400);
  expect(((await res.json()) as { error: string }).error).toBe(
    'Scene clips are no longer generated. The studio makes the whole video in one pass: use Generate video on the storyboard.',
  );
});

test('a saved Omni setting shows one-pass', async ({ page }) => {
  test.skip(Boolean(process.env.E2E_BASE_URL), 'needs this run\'s own scratch database');
  // The voice id shows when the server has read the seeded row, since the setting itself always reads as one-pass.
  const marker = `e2eVoice${Date.now()}`;
  const before = await withScratchDb(async (sql) => {
    await sql`insert into studio.admin_settings (id, value) values (1, '{}'::jsonb) on conflict (id) do nothing`;
    const [row] = await sql<{ value: postgres.JSONValue }[]>`select value from studio.admin_settings where id = 1`;
    await sql`update studio.admin_settings set version = version + 1,
      value = value || ${sql.json({ elevenLabsVoiceId: marker })} || jsonb_build_object('routing', coalesce(value -> 'routing', '{}'::jsonb) || '{"sceneClips":"omni"}'::jsonb)
      where id = 1`;
    return row.value;
  });
  try {
    await signIn(page);
    await expect.poll(async () => ((await (await page.request.get('/api/admin/settings')).json()) as AdminSettings).elevenLabsVoiceId, { timeout: 20_000 }).toBe(marker);
    const [stored] = await withScratchDb((sql) => sql<{ route: string }[]>`select value -> 'routing' ->> 'sceneClips' as route from studio.admin_settings where id = 1`);
    expect(stored.route).toBe('omni');

    await openAdminFromMenu(page);
    await page.locator('aside[aria-label="Admin categories"]').getByRole('button', { name: /Overview & Routing/ }).click();
    const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Production provider routing' }) });
    await expect(form.locator('#route-sceneClips')).toHaveValue('one-pass');
    await expect(form.locator('#route-script')).toBeVisible();
    await expect(form.locator('#route-sceneClips option')).toHaveCount(6);
    await page.getByTestId('route-meta-sceneClips').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('admin-one-pass.png') });

    await page.goto('/production');
    await selectTopic(page, topicCode);
    await openFilmSettings(page);
    await expect(page.getByTestId('whole-video')).toBeVisible();
    await expect(page.getByRole('button', { name: /scene clip|this scene/i })).toHaveCount(0);
    await expect(page.getByTestId('earlier-scene-clips')).toHaveCount(0);
  } finally {
    await withScratchDb((sql) => sql`update studio.admin_settings set value = ${sql.json(before)}, version = version + 1 where id = 1`);
  }
});

test('earlier scene clips stay downloadable', async ({ page }) => {
  test.skip(Boolean(process.env.E2E_BASE_URL), 'needs this run\'s own scratch database and files');
  // Scene 9 is not in the storyboard any more; its clip must still be listed.
  const seeded = [
    { scene: 1, version: 1, provider: 'runway', status: 'superseded' },
    { scene: 1, version: 2, provider: 'omni', status: 'active' },
    { scene: 9, version: 1, provider: 'veo', status: 'active' },
  ].map((clip) => ({ ...clip, filename: `VID_${topicCode}_scene_${clip.scene}_v${clip.version}.mp4` }));
  await withScratchDb(async (sql) => {
    const [topic] = await sql<{ workspace_id: string }[]>`select workspace_id from studio.topics where topic_code = ${topicCode} and deleted_at is null and value ->> 'title' like 'Video generation e2e%'`;
    const dataDir = process.env.E2E_DATA_DIR!;
    const root = topic.workspace_id === LEGACY_WORKSPACE_ID ? dataDir : path.join(dataDir, 'workspaces', topic.workspace_id);
    const dir = path.join(root, 'renders', `topic_${topicCode}`);
    mkdirSync(dir, { recursive: true });
    for (const { scene, version, provider, status, filename } of seeded) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=90x160:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, filename)]);
      await sql`insert into studio.artifact_versions (workspace_id, topic_code, kind, scene_number, version, filename, status, provider, created_by_label, created_at, superseded_at)
        values (${topic.workspace_id}, ${topicCode}, 'clip', ${scene}, ${version}, ${filename}, ${status}, ${provider}, 'E2E Admin', '2026-12-23T12:00:00Z', ${status === 'superseded' ? sql`now()` : null})`;
    }
  });

  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'Video Producer');
  const list = page.getByTestId('earlier-scene-clips');
  await list.getByText('Earlier scene clips (3)').click();
  await expect(list).toContainText('Scene clips are no longer generated or used in new videos.');
  await expect(list.getByRole('listitem')).toHaveText([/^Scene 1 · Google Omni · Dec 23, 2026/, /^Scene 1 · Runway · Dec 23, 2026Replaced · v1/, /^Scene 9 · Veo · Dec 23, 2026/]);
  await expect(list.getByRole('button')).toHaveCount(0);
  for (const name of ['Download scene 1 clip', 'Download scene 1 clip, version 1', 'Download scene 9 clip']) {
    const href = await list.getByRole('link', { name, exact: true }).getAttribute('href');
    const res = await page.request.get(href!);
    expect(res.status(), name).toBe(200);
    expect((await res.body()).length, name).toBeGreaterThan(0);
  }
  await expectNoSeriousViolations(page, test.info(), { label: 'earlier scene clips', mode: 'gate', include: '[data-testid="earlier-scene-clips"]' });
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('earlier-clips.png') });
  await page.setViewportSize({ width: 1200, height: 800 });
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await list.screenshot({ path: test.info().outputPath('earlier-clips-laptop.png') });
});
