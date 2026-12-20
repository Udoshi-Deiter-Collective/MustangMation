import { expect, test } from '@playwright/test';
import { openStage, selectTopic013, signIn } from './support/studio';

test.describe('Emberline UX upgrades (Waves 1–4)', () => {
  test('Studio Home landing page, Stage 1 DataTable keyboard selection, Stage 2 hook rubric swap/undo, and Stage 3 Critic diff review', async ({ page }) => {
    await signIn(page);

    // Studio Home: top sidebar link + live KPI & To-Do summary
    await openStage(page, 'Studio Home');
    await expect(page.getByTestId('studio-home')).toBeVisible();
    await expect(page.getByTestId('home-todos')).toBeVisible();

    await selectTopic013(page);

    // Stage 1: Responsive DataTable keyboard row selection
    await openStage(page, 'The List');
    await expect(page.locator('h1', { hasText: 'Topic Production Queue' })).toBeVisible();
    const firstRow = page.locator('.andro-data-table tbody tr[tabindex="0"]').first();
    await expect(firstRow).toBeVisible();
    await firstRow.focus();
    await page.keyboard.press('Enter');
    await expect(firstRow).toHaveAttribute('aria-current', 'true');

    // Return to Topic 013 for Stage 2 & Stage 3 interactive checks
    await selectTopic013(page);

    // Stage 2: Hook Rubric Comparison swap & undo
    await openStage(page, 'AI Script Writer');
    const hookComp = page.getByTestId('hook-comparison');
    await expect(hookComp).toBeVisible();
    const usePickBtn = hookComp.getByRole('button', { name: /^Use Hook [ABC]$/ });
    if (await usePickBtn.isVisible()) {
      await usePickBtn.click();
      const undoSwapBtn = hookComp.getByRole('button', { name: 'Undo swap' });
      await expect(undoSwapBtn).toBeVisible();
      await undoSwapBtn.click();
      await expect(undoSwapBtn).toBeHidden();
    }

    // Stage 3: Scene-by-scene AI Critic diff review (Keep/Discard + Apply + Undo)
    await openStage(page, 'AI Animator');
    await expect(page.locator('h1', { hasText: 'Storyboard & Critic Gate' })).toBeVisible();
    await page.route('**/api/pipeline/critic', async (route) => {
      const body = route.request().postDataJSON() as { scenes: Array<Record<string, unknown>> };
      const refined = body.scenes.map((scene, idx) =>
        idx === 0
          ? { ...scene, kineticText: '0% APR? STORES PAY 6%' }
          : idx === 1
            ? { ...scene, kineticText: '$100 CART -> $6 FEE' }
            : scene,
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          refinedScenes: refined,
          criticFlags: [
            {
              id: 'e2e-cf-1',
              sceneNumber: Number(body.scenes[0]?.sceneNumber ?? 1),
              category: 'Safe Zone',
              issue: 'Opening caption too long',
              refinement: 'Trimmed to 5 words',
              resolved: false,
            },
          ],
          claimFlags: [],
        }),
      });
    });

    await page.getByRole('button', { name: /Run AI Critic & refine/i }).click();
    const diffReview = page.getByTestId('critic-diff-review');
    await expect(diffReview).toBeVisible();

    // Discard the second scene so only 1 of 2 changes applies
    await diffReview.getByRole('button', { name: /^Discard$/ }).nth(1).click();
    await diffReview.getByRole('button', { name: /Apply 1 change/i }).click();

    const receipt = page.getByTestId('critic-diff-receipt');
    await expect(receipt).toBeVisible();
    await receipt.getByRole('button', { name: /^Undo$/ }).click();
    await expect(receipt).toBeHidden();
  });

  test('Stage 5 telemetry chart + scope cards + feedback diff, Playbook memory undo, and Admin audit rail', async ({ page }) => {
    await signIn(page);
    await selectTopic013(page);

    // Stage 5: Platform Scope Cards, Telemetry Chart toggle, and Reviewable Feedback Diff
    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('platform-scope-cards')).toBeVisible();

    const chart = page.getByTestId('stage5-telemetry-chart');
    await expect(chart).toBeVisible();
    const metricToggle = chart.getByRole('group', { name: 'Telemetry chart metric' });
    await metricToggle.getByRole('button', { name: '48h Views' }).click();
    await expect(metricToggle.getByRole('button', { name: '48h Views' })).toHaveAttribute('aria-pressed', 'true');
    await metricToggle.getByRole('button', { name: 'Retention %' }).click();

    const feedbackDiff = page.getByTestId('stage5-feedback-diff');
    await expect(feedbackDiff).toBeVisible();
    await expect(feedbackDiff).toContainText('Proposed workspace mutation');

    // Playbook: Learned Memory Manager tab switch + Forget + Undo
    await openStage(page, 'Playbook & QA Rules');
    const memory = page.getByTestId('playbook-memory-panel');
    await expect(memory).toBeVisible();
    await memory.getByRole('button', { name: /^Visuals \(/ }).click();
    await expect(memory.getByRole('button', { name: /^Visuals \(/ })).toHaveAttribute('aria-pressed', 'true');
    await memory.getByRole('button', { name: /^Hooks \(/ }).click();

    const forgetBtn = memory.locator('button[aria-label^="Forget hook"]').first();
    if (await forgetBtn.isVisible()) {
      await forgetBtn.click();
      await expect(memory.getByTestId('memory-undo-banner')).toBeVisible();
      await memory.getByRole('button', { name: /Undo remove/i }).click();
      await expect(memory.getByTestId('memory-undo-banner')).toBeHidden();
    }

    // Admin: Provider Routing Meta + Audit Trail Timeline/Table toggle
    await page.locator('header').getByRole('button', { name: /^Admin$/ }).click();
    await expect(page.getByTestId('route-meta-script')).toBeVisible();
    await page.locator('aside[aria-label="Admin categories"]').getByRole('button', { name: /Users & access/i }).click();
    await page.getByRole('tab', { name: 'Audit trail' }).click();
    await expect(page.getByRole('heading', { name: 'Who did what, and when' })).toBeVisible();

    await page.getByRole('button', { name: /^Timeline$/ }).click();
    await expect(page.getByTestId('audit-timeline-rail')).toBeVisible();
    await page.getByRole('button', { name: /^Table$/ }).click();
    await expect(page.getByTestId('audit-timeline-rail')).toBeHidden();
  });
});
