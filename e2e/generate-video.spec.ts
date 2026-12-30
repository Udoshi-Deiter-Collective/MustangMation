import { expect, test } from '@playwright/test';
import { ensureStoryboardApproved, openStage, selectTopic013, signIn } from './support/studio';

// Real server, local FFmpeg and flite only: drawn graphics buy no picture.
test('one button makes the voiceover and then the master', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  await selectTopic013(page);
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');

  const panel = page.getByTestId('generate-video');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('radio', { name: /Presenter/ })).toBeDisabled();
  await panel.getByRole('radio', { name: /Slideshow/ }).check();
  await panel.getByRole('button', { name: 'Generate video' }).click();
  await expect(panel.getByTestId('generate-confirm')).toContainText('No picture is bought.');
  await page.screenshot({ path: test.info().outputPath('confirm.png') });

  const submitted = page.waitForResponse((res) => res.url().endsWith('/api/jobs/generate-video') && res.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Start' }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const { jobs } = (await response.json()) as { jobs: { id: string; kind: string }[] };
  const master = jobs.at(-1)!;
  expect(master.kind).toBe('render');

  await expect.poll(async () => {
    const res = await page.request.get(`/api/jobs/${master.id}`);
    const { job } = (await res.json()) as { job: { state: string; error: { message: string } | null } };
    return job.error?.message ?? job.state;
  }, { timeout: 240_000, intervals: [2_000] }).toBe('succeeded');
  await page.screenshot({ path: test.info().outputPath('done.png') });
});

test('a configured Presenter explains the upload and requires a portrait before spending', async ({ page }) => {
  await page.route('**/api/settings/summary', async route => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, videoProviders: { ...body.videoProviders, fal: true } } });
  });
  await signIn(page);
  await selectTopic013(page);
  await ensureStoryboardApproved(page);
  await openStage(page, 'Video Producer');
  const panel = page.getByTestId('generate-video');
  // The specs share one workspace: a saved Presenter choice would make later specs' renders refuse for want of a film.
  await page.route('**/api/workspace/batch', (route) => route.abort());
  await panel.getByRole('radio', { name: /Presenter/ }).check();
  await expect(panel.getByText(/uploaded to fal.ai/)).toBeVisible();
  await expect(panel.getByLabel(/Presenter picture/)).toBeVisible();
  await expect(panel.getByRole('button', {name: 'Generate video'})).toBeDisabled();
});
