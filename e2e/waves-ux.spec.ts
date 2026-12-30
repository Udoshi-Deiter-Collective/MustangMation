import { expect, test } from '@playwright/test';
import { openAdminFromMenu, openStage, selectTopic013, signIn } from './support/studio';

test.describe('Production dashboard, pipeline and publishing tools', () => {
  test('Studio Home landing page, collapsible sidebar pipeline, consolidated user menu, and bottom next bars', async ({ page }) => {
    await signIn(page);

    // Top nav: no Prepare episode button, no standalone Admin/Sign out buttons — only Help, theme toggle, and User menu
    await expect(page.locator('header button[aria-label="Prepare episode"]')).toHaveCount(0);
    await expect(page.locator('header button[aria-label="Admin"]')).toHaveCount(0);
    await expect(page.locator('header button[aria-label="Sign out"]')).toHaveCount(0);
    await expect(page.locator('header button[aria-label="Open onboarding guide"]')).toBeVisible();
    await expect(page.locator('header button[aria-label^="Switch to "]')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Account: / })).toBeVisible();

    // The return link and the selected production dashboard are both reachable with the pipeline collapsed.
    await openStage(page, 'Studio Home');
    await expect(page.getByTestId('studio-home')).toBeVisible();
    await expect(page.getByTestId('home-todos')).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Pipeline stages' });
    await expect(nav.getByRole('button',{name:'Campaign workspace'})).toBeVisible();
    await expect(nav.getByRole('button',{name:/Studio Home/})).toHaveAttribute('aria-current','page');
    await expect(nav.getByTestId('sidebar-active-production-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(nav.getByTestId('sidebar-pipeline-stages')).toHaveCount(0);

    // Selecting a stage action from the landing page expands the pipeline under Active production
    await page.getByTestId('studio-home').getByRole('button', { name: /Topic queue/i }).click();
    await expect(page.locator('h1', { hasText: 'Topic Production Queue' })).toBeVisible();
    await expect(nav.getByTestId('sidebar-active-production-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(nav.getByTestId('sidebar-pipeline-stages')).toBeVisible();
    await expect(page.getByTestId('stage1-next-bar')).toBeVisible();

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

    // Stage 2: Hook Rubric Comparison swap & undo + bottom next bar
    await openStage(page, 'AI Script Writer');
    await expect(page.getByTestId('stage2-next-bar')).toBeVisible();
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

    // Stage 3: Scene-by-scene AI Critic diff review (Keep/Discard + Apply + Undo) + bottom next bar
    await openStage(page, 'AI Animator');
    await expect(page.locator('h1', { hasText: 'Storyboard' })).toBeVisible();
    await expect(page.getByTestId('stage3-next-bar')).toBeVisible();
    await page.route('**/api/pipeline/critic', async (route) => {
      const body = route.request().postDataJSON() as { scenes: Array<Record<string, unknown>> };
      const refined = body.scenes.map((scene, idx) =>
        idx === 0
          ? { ...scene, kineticText: 'DENSITY DROPS BY 8%' }
          : idx === 1
            ? { ...scene, kineticText: '100 mL -> 109 mL' }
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

    await page.getByTestId('stage-menu').click();
    await page.getByRole('menuitem', { name: 'Run critic again' }).click();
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

    // Stage 4 & Stage 5 bottom next bars + Stage 5 telemetry chart + scope cards + feedback diff
    await openStage(page, 'Video Producer');
    await expect(page.getByTestId('stage4-next-bar')).toBeVisible();

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByTestId('platform-cards')).toBeVisible();
    await expect(page.getByTestId('stage5-next-bar')).toBeVisible();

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

    // Admin: Provider Routing Meta + Audit Trail Timeline/Table toggle (opened via User dropdown)
    await openAdminFromMenu(page);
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
