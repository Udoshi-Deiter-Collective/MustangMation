import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { SAMPLE_RUN_TOPIC_13 } from '../../src/data/sampleRun';
import type { ClaimFlag, PlatformTelemetryRow, TopicItem } from '../../src/types/pipeline';
import { openStage, signInFresh } from './studio';

const STUDIO_HEADERS = { 'X-Studio-Request': '1' } as const;

/**
 * Creates a topic of its own for a spec, holding a pristine copy of the Topic 013 sample run (no sources, no
 * approvals). A spec that edits sources or publishes it leaves
 * Topic 013 untouched for later specs, and a retry (which re-runs beforeAll) starts again from a clean topic.
 * Returns the new topic code, e.g. "051".
 */
export async function createSampleCopyTopic(browser: Browser, title: string, telemetry?: PlatformTelemetryRow[], claimFlags?: ClaimFlag[]): Promise<string> {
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
      ...(claimFlags ? { stage3: { ...structuredClone(SAMPLE_RUN_TOPIC_13.stage3!), claimFlags } } : {}),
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
