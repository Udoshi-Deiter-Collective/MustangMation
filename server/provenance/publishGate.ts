/**
 * Server-side publish gate (P3 CR-02, D-13, PROV-02): a master reaches a platform only when it is the topic's active
 * master and, for studio renders, current with the storyboard, narration and captions. The Stage 5 and Catalogue
 * buttons are gated too, but they are only a convenience; this check is what holds for every caller.
 *
 * Uploaded masters (external runs) carry no input provenance (IN-07), so for them "current" means the file is the
 * topic's active master, or the run's recorded upload when no version row exists.
 */
import type { ProductionRun } from '../../src/types/pipeline';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { readItem } from '../db/workspaceRepository';
import { assertSafeFilename, assertSafeTopicCode } from '../storage';
import { activeVersion } from './artifacts';
import { computeProvenance } from './chain';

export const MASTER_NOT_CURRENT_CODE = 'MASTER_NOT_CURRENT';

function refuse(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 409, code: MASTER_NOT_CURRENT_CODE });
}

async function topicIdFor(sql: Sql, topicCode: string, topicId: number | undefined): Promise<number | null> {
  if (topicId !== undefined) {
    const topic = await readItem(sql, 'topic', topicId);
    const code = (topic?.value as { topicCode?: unknown } | null)?.topicCode;
    // A topic id from another topic must not vouch for this topic's file.
    return topic && !topic.deleted && code === topicCode ? topicId : null;
  }
  // The caller's account library only: another account's Topic 013 must never vouch for this one's master.
  const rows = await sql<{ id: number }[]>`select id from studio.topics
    where workspace_id = ${workspaceId()} and value->>'topicCode' = ${topicCode} and deleted_at is null order by id limit 1`;
  return rows[0]?.id ?? null;
}

function isExternalRun(run: ProductionRun): boolean {
  return run.origin === 'external' || run.stage4?.masterRender?.source === 'external-upload';
}

/** Throws 409 MASTER_NOT_CURRENT unless `filename` is the topic's current master. Never calls a provider. */
export async function assertMasterPublishable(
  sql: Sql, input: { topicCode: string; filename: string; topicId?: number; dataDir?: string },
): Promise<void> {
  const code = assertSafeTopicCode(input.topicCode);
  const filename = assertSafeFilename(input.filename);
  const topicId = await topicIdFor(sql, code, input.topicId);
  if (topicId === null) throw refuse('This master does not belong to a topic in the studio, so it cannot be published.');
  const stored = await readItem(sql, 'run', topicId);
  const run = stored && !stored.deleted ? (stored.value as ProductionRun | null) : null;
  if (!run) throw refuse('This topic has no production run, so its master cannot be published.');

  const active = await activeVersion(sql, code, 'master');
  if (isExternalRun(run)) {
    const current = active ? active.filename : run.stage4?.masterRender?.filename;
    if (current !== filename) throw refuse('Publish the topic\'s current master: this file has been replaced.');
    return;
  }
  if (!active || active.filename !== filename) {
    throw refuse('Publish the topic\'s current master: this file is not the active master. Render a current master first.');
  }
  const provenance = await computeProvenance(sql, topicId, { dataDir: input.dataDir });
  if (provenance?.masterCurrent !== true || active.details.passedAllHardChecks === false) {
    throw refuse('Render a master MP4 from the current storyboard, narration and captions before publishing.');
  }
}
