import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { SceneClipView, TopicProvenance } from '../src/types/provenance';
import { makeJob } from '../src/utils/jobFixture';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/claims';
import { openStage, signIn } from './support/studio';

let topicCode = '';
test.beforeAll(async ({ browser }) => { topicCode = await createSampleCopyTopic(browser, 'Video generation e2e'); });
test.afterAll(async ({ browser }) => { await removeSampleCopyTopic(browser, topicCode); });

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
  await expect(picker.locator('option', { hasText: 'Ink wash' })).toHaveCount(1);
  await picker.selectOption({ label: 'Ink wash' });
  await expect(picker.locator('option:checked')).toHaveText('Ink wash');

  // Export Manifest reflects the chosen style from Section 2D.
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

test('video is bought only after the cost is accepted, one clip per scene', async ({ page }) => {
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
    await route.fulfill({ json: { ...body, visuals: { mode: clips.length ? 'clips' : 'studio', clips, blockedReason } } });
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
