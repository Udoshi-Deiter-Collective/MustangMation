import { expect, test, type TestInfo } from '@playwright/test';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import type { ClaimFlag } from '../src/types/pipeline';
import { claimFlagKey } from '../src/utils/claimLint';
import { expectNoSeriousViolations } from './support/axe';
import { createSampleCopyTopic, removeSampleCopyTopic, selectTopic } from './support/sampleTopic';
import { openStoryboardPanel, ensureStoryboardApproved, openStage, signIn } from './support/studio';

// The claims check is optional: it is recorded, and no publish step waits for it.
test.describe.configure({ mode: 'serial' });

const scene = SAMPLE_RUN_TOPIC_13.stage3!.scenes[1];
const QUOTE = scene.voiceover.slice(0, 24).trim();
const location = { kind: 'scene' as const, ref: `scene:${scene.sceneNumber}:voiceover` };
const FLAG: ClaimFlag = {
  key: claimFlagKey('critic', location, QUOTE), source: 'critic', location, quote: QUOTE, issue: 'States an estimate as certain.',
};

let topicCode = '';
test.beforeAll(async ({ browser }) => { topicCode = await createSampleCopyTopic(browser, 'Claims check', undefined, [FLAG]); });
test.afterAll(async ({ browser }) => { await removeSampleCopyTopic(browser, topicCode); });

test('claim warnings can be skipped or reviewed, and never block publishing', async ({ page }, testInfo: TestInfo) => {
  test.setTimeout(180_000);
  await signIn(page);
  await selectTopic(page, topicCode);
  await openStage(page, 'AI Animator');
  const panel = page.getByTestId('claims-check');
  await expect(panel).toContainText('1 claim warning from the AI critic. You can publish either way.');

  // An unanswered check does not stand between the editor and the storyboard approval.
  await ensureStoryboardApproved(page);

  await openStage(page, 'Publisher & Monitor');
  await expect(page.getByTestId('stage5-next-bar').getByTestId('stage-status')).not.toContainText(/claim/i);
  await panel.getByRole('button', { name: 'Review' }).click();
  await expect(panel).toContainText(QUOTE);
  await expectNoSeriousViolations(page, testInfo, { label: 'claims check open' });
  await panel.getByTestId('skip-claims').click();
  await expect(panel).toContainText(/Skipped by .+ · /);
  await expect(panel.getByRole('heading')).toBeFocused();
  await expect(panel.getByTestId('skip-claims')).toHaveCount(0);

  // Changing the flagged line brings the warning back; the review is then recorded.
  await openStage(page, 'AI Animator');
  await expect(panel).toContainText('Skipped by');
  await openStoryboardPanel(page,scene.sceneNumber);
  const narration=page.getByRole('textbox',{name:'Narration',exact:true});
  await narration.fill(`${await narration.inputValue()} Really.`);
  await expect(panel.getByTestId('skip-claims')).toBeVisible({ timeout: 20_000 });
  await panel.getByRole('button', { name: 'Review' }).click();
  await panel.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(panel).toContainText(/Reviewed by .+ · /);
});
