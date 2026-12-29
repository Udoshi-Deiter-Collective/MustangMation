import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expectNoSeriousViolations } from './support/axe';
import { guideCamera } from './support/verioCapture';
import { parseSrt } from '../src/campaign/captions';

test('import, time and undo a caption track without changing the audio', async ({ page }, info) => {
  const camera = guideCamera(page, info);
  if (camera.capture) await camera.prepare();
  else await page.setViewportSize({ width: 1024, height: 768 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('dialog', { name: 'Caption timing' });
  const upload = (source: string) =>
    panel
      .locator('input[type=file]')
      .setInputFiles({ name: 'delivery.srt', mimeType: 'text/plain', buffer: Buffer.from(source) });
  await page.goto('/');
  await page.getByTitle('Use Fragrance launch template').click();
  await page.getByLabel('Creative type').selectOption('video');
  await button('Audio').click();
  const transcript = page.getByLabel('Narration or transcript');
  const original = await transcript.inputValue();
  await button('Edit timing or import SRT').click();
  const text = panel.getByLabel('Caption text');
  const before = await text.inputValue();
  const valid =
    '1\r\n00:00:00,250 --> 00:00:01,500\r\nA new beginning.\r\n\r\n2\r\n00:00:02,200 --> 00:00:03,000\r\nTake it with you.';
  await upload(valid.replace('02,200', '01,400'));
  await expect(panel.getByRole('alert')).toContainText('overlaps');
  await expect(text).toHaveValue(before);
  await upload(valid);
  await expect(text).toHaveValue('A new beginning.');
  await panel.getByRole('slider', { name: 'Preview position' }).fill('0.8');
  await button('Split').click();
  await expect(panel.getByRole('heading', { name: 'Caption 2 of 3' })).toBeVisible();
  const start = panel.getByRole('spinbutton', { name: 'Start (seconds)' });
  await expect(start).toHaveValue('0.8');
  await panel.getByRole('group', { name: 'Caption list' }).getByRole('button').first().click();
  await button('Merge next').click();
  await expect(text).toHaveValue('A new beginning.');
  await panel.getByRole('group', { name: 'Caption list' }).getByRole('button').nth(1).click();
  await start.fill('1.3');
  await expect(button('Apply captions')).toBeDisabled();
  await expect(panel.getByRole('alert')).toContainText('overlaps');
  await panel.getByRole('slider', { name: 'Preview position' }).fill('1.75');
  await button('Set start here').click();
  await expect(start).toHaveValue('1.75');
  await panel.getByLabel('Show captions in video').check();
  await text.fill('Take summer with you.');
  await expect(button('Apply captions')).toBeEnabled();
  await expect(panel.locator('.vc-loading')).toHaveCount(0);
  await expectNoSeriousViolations(page, info, { label: 'caption timing' });
  await page.screenshot({ path: info.outputPath('caption-editor.png') });
  await camera.take('21-caption-timing');
  await button('Apply captions').click();
  await expect(transcript).toHaveValue('A new beginning. Take summer with you.');
  await expect(page.getByLabel('Burn in timed captions')).toBeChecked();
  await expect(page.getByText(/2 custom captions/)).toBeVisible();
  const received = page.waitForEvent('download');
  await button('Download SRT').click();
  const path = info.outputPath('delivery.srt');
  await (await received).saveAs(path);
  expect(parseSrt(await readFile(path, 'utf8'), 15)).toEqual([
    { start: 0.25, end: 1.5, text: 'A new beginning.' },
    { start: 1.75, end: 3, text: 'Take summer with you.' },
  ]);
  await button('Undo').click();
  await expect(transcript).toHaveValue(original);
  await expect(page.getByText(/custom captions/)).toHaveCount(0);
  await button('Redo').click();
  await expect(page.getByText(/2 custom captions/)).toBeVisible();
  await transcript.fill('A new language.');
  await expect(page.getByText(/custom captions/)).toHaveCount(0);
  await button('Undo').click();
  await button('Edit timing or import SRT').click();
  await expect(text).toHaveValue('A new beginning.');
  await text.fill('Do not apply.');
  await page.keyboard.press('Escape');
  await button('Discard changes').click();
  await expect(transcript).toHaveValue('A new beginning. Take summer with you.');
});
