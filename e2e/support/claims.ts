import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { SAMPLE_RUN_TOPIC_13 } from '../../src/data/sampleRun';
import type { PlatformTelemetryRow, TopicItem } from '../../src/types/pipeline';
import { openStage, signInFresh } from './studio';

const STUDIO_HEADERS = { 'X-Studio-Request': '1' } as const;

/**
 * Creates a topic of its own for a spec, holding a pristine copy of the Topic 013 sample run (no sources, no
 * acknowledgements, no approvals). A spec that signs claims off, acknowledges flags or edits sources on it leaves
 * Topic 013 untouched for later specs, and a retry (which re-runs beforeAll) starts again from a clean topic.
 * Returns the new topic code, e.g. "051".
 */
export async function createSampleCopyTopic(browser: Browser, title: string, telemetry?: PlatformTelemetryRow[]): Promise<string> {
  const { context, page } = await signInFresh(browser);
  try {
    const reserved = await page.request.post('/api/workspace/ids', {
      headers: { ...STUDIO_HEADERS, 'Idempotency-Key': randomUUID() },
      data: { kind: 'topic' },
    });
    expect(reserved.ok(), await reserved.text()).toBe(true);
    const { id } = (await reserved.json()) as { id: number };

    const snapshot = await page.request.get('/api/workspace', { headers: STUDIO_HEADERS });
    expect(snapshot.ok()).toBe(true);
    const { workspace } = (await snapshot.json()) as { workspace: { topics: TopicItem[] } };
    const template = workspace.topics.find((t) => t.id === SAMPLE_RUN_TOPIC_13.topicId);
    if (!template) throw new Error('The Topic 013 sample is missing from the e2e workspace.');
    const topicCode = String(id).padStart(3, '0');
    // In production, like Topic 013 once earlier specs have worked on it: a published topic hides the publish blockers.
    const topic: TopicItem = {
      ...template, id, topicCode, title: `${title} ${topicCode}`, priority: 1, status: 'producing', isSampleRun: false,
    };
    const run = {
      ...structuredClone(SAMPLE_RUN_TOPIC_13),
      topicId: id,
      stage5: { ...structuredClone(SAMPLE_RUN_TOPIC_13.stage5!), feedbackActions: [], ...(telemetry ? { telemetry } : {}) },
      updatedAt: new Date().toISOString(),
    };

    const batch = await page.request.post('/api/workspace/batch', {
      headers: { ...STUDIO_HEADERS, 'Idempotency-Key': randomUUID() },
      data: {
        writes: [
          { op: 'create', kind: 'topic', id, value: topic, placement: 'start' },
          { op: 'create', kind: 'run', id, value: run },
        ],
      },
    });
    expect(batch.ok(), await batch.text()).toBe(true);
    const { results } = (await batch.json()) as { results: { status: string }[] };
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied']);
    return topicCode;
  } finally {
    await context.close();
  }
}

/**
 * Removes a topic made by createSampleCopyTopic (topic and run; soft delete through the workspace API), so specs that
 * run later see the same workspace as before. Best effort: a leftover topic only adds an entry to the list.
 */
export async function removeSampleCopyTopic(browser: Browser, topicCode: string): Promise<void> {
  if (!topicCode) return;
  const id = Number(topicCode);
  const { context, page } = await signInFresh(browser);
  try {
    const snapshot = await page.request.get('/api/workspace', { headers: STUDIO_HEADERS });
    if (!snapshot.ok()) return;
    const { versions } = (await snapshot.json()) as { versions: { topic: Record<string, number>; run: Record<string, number> } };
    const writes = [
      ...(versions.run[id] !== undefined ? [{ op: 'delete', kind: 'run', id, baseVersion: versions.run[id] }] : []),
      ...(versions.topic[id] !== undefined ? [{ op: 'delete', kind: 'topic', id, baseVersion: versions.topic[id] }] : []),
    ];
    if (writes.length === 0) return;
    // The account remembers the last open topic server-side; point it back at the 013 sample first, or the next
    // sign-in would reopen a deleted topic.
    const prefs = await page.request.put('/api/account/preferences', {
      headers: STUDIO_HEADERS,
      data: { view: { activeTopicId: SAMPLE_RUN_TOPIC_13.topicId, activeStage: 1 } },
    });
    expect(prefs.ok(), await prefs.text()).toBe(true);
    const batch = await page.request.post('/api/workspace/batch', {
      headers: { ...STUDIO_HEADERS, 'Idempotency-Key': randomUUID() },
      data: { writes },
    });
    expect(batch.ok(), await batch.text()).toBe(true);
  } finally {
    await context.close();
  }
}

export async function selectTopic(page: Page, topicCode: string): Promise<void> {
  await openStage(page, 'The List');
  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: topicCode, exact: true }) }).first().click();
}

/** The Claims node of the Stage 4 approval chain. */
export function claimsNode(page: Page) {
  return page
    .locator('section[aria-labelledby="approval-chain-heading"] li')
    .filter({ has: page.getByText('Claims', { exact: true }) })
    .last();
}

/**
 * Idempotent: acknowledges every open claim flag with a fixture reason and signs claims off.
 * Never depends on link-check results (dead links never block sign-off).
 */
export async function ensureClaimsSignedOff(page: Page): Promise<void> {
  await openStage(page, 'Video Producer');
  const node = claimsNode(page);
  await expect(node).toBeVisible();
  // A stale node still carries "Approved by" meta text, so decide from the state badge wording.
  const text = await node.innerText();
  if (text.includes('Approved') && !/Needs re-sign-off|Not signed off/.test(text)) return;

  await node.getByRole('button', { name: 'Review claims' }).click();
  const sheet = page.getByTestId('claims-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('claims-signoff')).toBeVisible();
  await expect(sheet.getByText('Loading claims…')).toBeHidden();

  const flags = sheet.getByTestId('claims-flag');
  await expect(flags.first()).toBeVisible();
  // Each acknowledgement removes its own button, so re-query until none are left.
  for (let guard = 0; guard < 20; guard += 1) {
    const open = sheet.getByRole('button', { name: 'Acknowledge flag…' });
    if ((await open.count()) === 0) break;
    await open.first().click();
    await sheet.getByLabel('Why is this wording acceptable?').fill('E2E fixture wording accepted for test.');
    await sheet.getByRole('button', { name: 'Save acknowledgement' }).click();
    await expect(sheet.getByRole('button', { name: 'Save acknowledgement' })).toBeHidden();
  }

  const signoff = sheet.getByTestId('claims-signoff');
  await expect(signoff).toBeEnabled();
  await signoff.click();
  await expect(page.getByText('Claims signed off.').first()).toBeVisible();
  await expect(claimsNode(page)).toContainText('Approved');
}
