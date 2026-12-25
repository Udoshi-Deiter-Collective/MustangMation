import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

// Named to run last: it leaves topic 013 with an uploaded master, which other specs do not expect.

/** A 30 s 1080x1920 clip with speech from the first frame, made locally. */
function speechClip(): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), 'mm-e2e-clip-'));
  try {
    const file = path.join(dir, 'clip.mp4');
    const line = 'The frost on your window has a story to tell, and here is the tiny detail that reveals how it formed. ';
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=30',
      '-f', 'lavfi', '-i', `flite=text='${line.repeat(8).replace(/[,.]/g, '')}':voice=slt`, '-t', '30',
      '-af', 'acompressor=threshold=0.05:ratio=8:makeup=6,loudnorm=I=-14:TP=-1:LRA=11', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', '7M', '-minrate', '7M', '-maxrate', '7M', '-bufsize', '7M', '-x264-params', 'nal-hrd=cbr:filler=1',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', file]);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an uploaded master the topic lost can be restored from Stage 4, then deleted', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  // The sample ships marked published, but an earlier spec that makes a voiceover on it marks it producing.
  const marked = await page.request.patch('/api/workspace/items/topic/13', {
    headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `published-${Date.now()}` },
    data: { baseVersion: 1, changes: [{ field: 'status', base: 'producing', next: 'published' }] },
  });
  expect(marked.status(), await marked.text()).toBe(200);
  await page.reload();
  await selectTopic013(page);
  await openStage(page, 'AI Animator');
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  // Changing the emblem drops a studio master from the run; the API-only upload then stores a file the run never records.
  await page.getByText('Include MustangMation corner emblem').click();
  await page.waitForTimeout(1500);
  const res = await page.request.post('/api/media/upload?topicCode=013&filename=clip.mp4&format=rapid-30s', {
    headers: { 'X-Studio-Request': '1', 'Content-Type': 'video/mp4', 'Idempotency-Key': `upload-${Date.now()}` },
    data: speechClip(),
  });
  expect(res.status(), await res.text()).toBe(200);
  // Only a passing upload becomes the active master; fail here, not later, if the clip ever misses a check.
  const uploaded = (await res.json()) as { masterRender: { report: { passedAllHardChecks: boolean; qaChecks: unknown[] } } };
  expect(uploaded.masterRender.report.passedAllHardChecks, JSON.stringify(uploaded.masterRender.report.qaChecks)).toBe(true);

  await page.reload();
  await selectTopic013(page);
  await openStage(page, 'Video Producer');
  const alert = page.getByTestId('restore-upload-alert');
  await expect(alert).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rebuild this video from the script' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('before.png'), fullPage: true });
  await page.getByTestId('stage4-next-bar').getByRole('button', { name: 'Restore uploaded video' }).click();
  await expect(alert).toBeHidden({ timeout: 60_000 });
  await expect(page.getByTestId('file-checks')).toHaveCount(1);
  await expect(page.getByTestId('voiceover-skipped-note')).toContainText('has its own audio');
  await expect(page.getByTestId('publish-blocked-reason')).toHaveCount(0);

  // The emblem never applies to an upload, so toggling it must not lose the master again.
  await page.getByText('Include MustangMation corner emblem').click();
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('file-checks')).toHaveCount(1);
  await expect(alert).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('after.png'), fullPage: true });

  // 4C: downloads and deletes live on each version; the separate disk list is gone.
  await expect(page.getByText('Saved Disk Renders')).toHaveCount(0);
  const toggle = page.getByRole('button', { name: /^Versions \(/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const row = page.getByRole('row').filter({ hasText: 'Current' });
  await expect(row.getByRole('link', { name: 'Download' })).toBeVisible();
  const remove = row.getByRole('button', { name: /^Delete version/ });
  // The sample topic ships marked published, so its current version is protected until it is not.
  await expect(row).toContainText("Published versions can't be deleted.");
  await expect(remove).toHaveCount(0);
  const reopened = await page.request.patch('/api/workspace/items/topic/13', {
    headers: { 'X-Studio-Request': '1', 'Idempotency-Key': `reopen-${Date.now()}` },
    data: { baseVersion: 1, changes: [{ field: 'status', base: 'published', next: 'producing' }] },
  });
  expect(reopened.status(), await reopened.text()).toBe(200);
  await page.reload();
  await selectTopic013(page);
  await openStage(page, 'Video Producer');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await remove.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('versions.png') });
  await remove.click();
  await row.getByRole('button', { name: 'Undo delete' }).first().click();
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(page.getByRole('row').filter({ hasText: 'deleted by E2E Admin' })).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByRole('row').filter({ hasText: 'Current' })).toHaveCount(0);
  await expect(page.getByTestId('file-checks')).toHaveCount(0);
  await expect(alert).toBeHidden();
  await expect(page.locator('video[src*="_external_"]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('deleted.png') });
});
