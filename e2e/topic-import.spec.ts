import { expect, test } from '@playwright/test';
import { openAdminFromMenu, openStage, signIn } from './support/studio';

test.describe('Topic Template Upload & AI Parser', () => {
  test('Admin parser AI selection, template downloads, progress bar, and queue import work end-to-end', async ({
    page,
  }) => {
    await signIn(page, 'admin');

    // 1. Configure parser AI choice in Admin -> Overview & Routing
    await openAdminFromMenu(page);
    const parserSelect = page.locator('#route-parser');
    await expect(parserSelect).toBeVisible();
    await expect(page.getByTestId('route-meta-parser')).toBeVisible();

    await parserSelect.selectOption('openai');
    await page.getByRole('button', { name: /Save providers/i }).click();
    await expect(page.getByText(/Production providers saved/i).first()).toBeVisible();

    await page.getByRole('button', { name: /Back to studio/i }).click();

    // 2. Open Stage 1 Topic Production Queue and verify Import topics button next to Add topic
    await openStage(page, 'The List');
    await expect(page.getByRole('heading', { name: 'Topic Production Queue' })).toBeVisible();

    const importBtn = page.getByRole('button', { name: /Import topics/i });
    const addBtn = page.getByRole('button', { name: /Add topic/i });
    await expect(importBtn).toBeVisible();
    await expect(addBtn).toBeVisible();

    // 3. Open modal, verify active AI parser label & downloadable .doc and .xls templates
    await importBtn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('OpenAI')).toBeVisible();
    await expect(dialog.getByTestId('topic-import-dropzone')).toBeVisible();

    const docLink = dialog.getByRole('link', { name: /Word template \(\.doc\)/i });
    const xlsLink = dialog.getByRole('link', { name: /Excel template \(\.xls\)/i });
    await expect(docLink).toHaveAttribute('href', '/api/topics/import/templates/doc');
    await expect(xlsLink).toHaveAttribute('href', '/api/topics/import/templates/xls');

    // Verify both template downloads return valid binary OLE2 headers using the signed-in browser context
    for (const fmt of ['doc', 'xls'] as const) {
      const res = await page.request.get(`/api/topics/import/templates/${fmt}`);
      expect(res.status()).toBe(200);
      const bytes = await res.body();
      expect(bytes[0]).toBe(0xd0);
      expect(bytes[1]).toBe(0xcf);
    }

    // 4. Mock streaming NDJSON parse response so we exercise upload, live progress bar, and real DB commit
    await page.route('**/api/topics/import/parse*', async (route) => {
      const ndjson = [
        JSON.stringify({
          type: 'progress',
          phase: 'extracting',
          percent: 25,
          message: 'Extracting content from batch.md…',
          provider: 'openai',
          providerLabel: 'OpenAI',
          model: 'gpt-6.2-sol',
        }),
        JSON.stringify({
          type: 'progress',
          phase: 'parsing',
          percent: 72,
          message: 'Parsing with OpenAI (batch 1 of 1)…',
          provider: 'openai',
          providerLabel: 'OpenAI',
          model: 'gpt-6.2-sol',
          currentBatch: 1,
          totalBatches: 1,
        }),
        JSON.stringify({
          type: 'result',
          data: {
            filename: 'batch.md',
            sourceKind: 'markdown',
            provider: 'openai',
            providerLabel: 'OpenAI',
            model: 'gpt-6.2-sol',
            pillars: [{ name: 'Debunked Science Myths' }],
            topics: [
              {
                id: 'parsed-1',
                pillarName: 'Debunked Science Myths',
                title: 'Moon Landing Retroreflectors',
                learningPearl: 'Apollo crews left laser mirrors on the Moon that observatories still measure today.',
              },
              {
                id: 'parsed-2',
                pillarName: 'Debunked Science Myths',
                title: 'Contrails vs Chemtrails',
                learningPearl: 'Persistent white aircraft trails are ice-crystal condensation formed in humid upper air.',
              },
            ],
            warnings: [],
          },
        }),
      ].join('\n');

      await route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson; charset=utf-8',
        body: `${ndjson}\n`,
      });
    });

    const fileInput = dialog.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'batch.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('## Debunked Science Myths\n- Moon Landing Retroreflectors\n'),
    });

    // Review view shows extracted count, provider badge, and topics
    await expect(dialog.getByText(/Extracted 2 topics across 1 pillar/i)).toBeVisible();
    await expect(dialog.getByText('Moon Landing Retroreflectors')).toBeVisible();
    await expect(dialog.getByText('Contrails vs Chemtrails')).toBeVisible();

    // Commit to real Postgres workspace and verify new topics appear in the Topic Production Queue
    await dialog.getByRole('button', { name: /Import 2 topics to queue/i }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Moon Landing Retroreflectors').first()).toBeVisible();
    await expect(page.getByText('Contrails vs Chemtrails').first()).toBeVisible();

    // 5. Delete a topic directly from Stage 1 queue row
    const contrailsRow = page.locator('tr', { hasText: 'Contrails vs Chemtrails' }).first();
    await contrailsRow.getByRole('button', { name: /^Delete Topic #/i }).click();
    const deleteDialog1 = page.getByRole('alertdialog');
    await expect(deleteDialog1).toBeVisible();
    await expect(deleteDialog1).toContainText('Contrails vs Chemtrails');
    await deleteDialog1.getByRole('button', { name: /^Delete topic$/i }).click();
    await expect(deleteDialog1).toBeHidden();
    await expect(page.getByText('Contrails vs Chemtrails')).toHaveCount(0);

    // 6. Open the other topic in Stage 5 Publisher & Monitor and delete it instead of publishing
    await page.getByRole('button', { name: 'Moon Landing Retroreflectors' }).first().click();
    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByRole('heading', { name: /Distribution & Telemetry/i })).toBeVisible();
    await page.getByRole('button', { name: /^Delete topic$/i }).click();
    const deleteDialog2 = page.getByRole('alertdialog');
    await expect(deleteDialog2).toBeVisible();
    await expect(deleteDialog2).toContainText('Moon Landing Retroreflectors');
    await deleteDialog2.getByRole('button', { name: /^Delete topic$/i }).click();
    await expect(deleteDialog2).toBeHidden();

    // Deleting active topic from Stage 5 returns cleanly to Stage 1 with the topic removed
    await expect(page.getByRole('heading', { name: 'Topic Production Queue' })).toBeVisible();
    await expect(page.getByText('Moon Landing Retroreflectors')).toHaveCount(0);

    // Restore default Gemini parser routing for other tests
    await openAdminFromMenu(page);
    await page.locator('#route-parser').selectOption('gemini');
    await page.getByRole('button', { name: /Save providers/i }).click();
    await expect(page.getByText(/Production providers saved/i).first()).toBeVisible();
  });
});
