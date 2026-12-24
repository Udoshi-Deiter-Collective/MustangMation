/**
 * Editor "delete this version" for masters (Stage 4C). The row is kept and marked purged, as retention does, so the
 * history still shows what was made; only the file goes. Clearing the run's record of the file, the purge and the
 * audit event commit together, and the file is removed after the commit: a crash can leave an orphan file, never a
 * run or an active version pointing at a missing one.
 */
import fs from 'node:fs';
import type { AuditMethod } from '../../src/types/auth';
import type { ProductionRun, TopicItem } from '../../src/types/pipeline';
import { diffItem, fieldsOf } from '../../src/utils/itemFields';
import { dropMasterRender } from '../../src/utils/productionRun';
import { postedVersionUnknown, wasCurrentWhenPublished } from '../../src/utils/publishedVersion';
import { recordAudit, type AuditActor } from '../auth/audit';
import { toStorageError } from '../db/errors';
import type { Sql, TxSql } from '../db/pool';
import { json } from '../db/runRows';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { workspaceId } from '../db/workspaceScope';
import { logSwallowedError } from '../logger';
import { assertSafeFilename, assertSafeTopicCode, resolveArtifactFilePath } from '../storage';
import { getVersion, toVersionView, type ArtifactVersionRecord } from './artifacts';
import { hasLivePublishClaim } from './publishClaim';

export interface DeleteVersionInput {
  topicId: number;
  versionId: number;
  actor: AuditActor;
  method: AuditMethod | null;
  correlationId: string | null;
  dataDir?: string;
}

const refuse = (statusCode: number, message: string, code: string): Error => Object.assign(new Error(message), { statusCode, code });
const RUN_CHANGED = 'The topic changed while you were deleting this version. Try again.';
const missing = (): Error => refuse(404, 'That version does not exist.', 'VERSION_NOT_FOUND');

function actorLabel(actor: AuditActor): string {
  if (actor.kind === 'user') return actor.displayName;
  return actor.kind === 'anonymous' ? actor.label ?? 'Unknown' : 'Service';
}

function removeFile(version: ArtifactVersionRecord, dataDir?: string): void {
  try {
    const file = resolveArtifactFilePath(assertSafeTopicCode(version.topicCode), assertSafeFilename(version.filename), dataDir);
    fs.rmSync(file, { force: true });
  } catch (err) {
    logSwallowedError(err, 'a deleted version left its file behind');
  }
}

/** Marks the version purged. Its state is re-read under a lock: a publish or activation may have landed since. */
async function purgeIn(tx: TxSql, version: ArtifactVersionRecord, input: DeleteVersionInput): Promise<void> {
  await tx`select id from studio.artifact_versions where id = ${version.id} and workspace_id = ${workspaceId()} for update`;
  const row = await getVersion(tx, version.id);
  if (!row) throw missing();
  if (row.status === 'purged') return;
  const run = (await readItem(tx, 'run', input.topicId))?.value as ProductionRun | null | undefined;
  // Read after the lock: a QA restore may have put this file back on the run since the caller looked.
  if (run?.stage4?.masterRender?.filename === row.filename) throw refuse(409, RUN_CHANGED, 'RUN_CHANGED');
  const slots = await tx<{ at: Date }[]>`select actual_published_at as at from studio.publication_schedules
    where workspace_id = ${workspaceId()} and topic_id = ${input.topicId} and actual_published_at is not null and deleted_at is null`;
  if (row.publishedAt !== null || wasCurrentWhenPublished(toVersionView(row), run, slots.map((s) => s.at.getTime()))) {
    throw refuse(409, 'This version was published, so it cannot be deleted.', 'VERSION_PUBLISHED');
  }
  if (hasLivePublishClaim(row.details)) throw refuse(409, 'This version is being published right now. Try again when it finishes.', 'VERSION_PUBLISHING');
  if (row.status === 'pending') throw refuse(409, 'This version is still being made. Cancel the job or let it finish first.', 'VERSION_IN_PROGRESS');
  if (row.status === 'active') {
    const topic = (await readItem(tx, 'topic', input.topicId))?.value as TopicItem | null | undefined;
    if (postedVersionUnknown(topic?.status === 'published', run)) {
      throw refuse(409, 'This topic is marked published, so its current version cannot be deleted.', 'VERSION_PUBLISHED');
    }
  }
  await tx`update studio.artifact_versions set status = 'purged', purged_at = now(),
      details = details || ${json(tx, { deletedBy: actorLabel(input.actor) })}
    where id = ${version.id} and workspace_id = ${workspaceId()}`;
  await recordAudit(tx, {
    action: 'retention.purged', outcome: 'success', actor: input.actor, method: input.method, correlationId: input.correlationId,
    target: { type: 'topic', id: String(input.topicId), label: version.topicCode },
    details: { reason: 'editor_delete', versionId: version.id, version: version.version, wasCurrent: row.status === 'active' },
  });
}

export async function deleteMasterVersion(sql: Sql, input: DeleteVersionInput): Promise<void> {
  const topic = await readItem(sql, 'topic', input.topicId);
  const topicCode = (topic?.value as { topicCode?: string } | null | undefined)?.topicCode;
  const version = await getVersion(sql, input.versionId);
  if (!topic || topic.deleted || !version || version.kind !== 'master' || version.topicCode !== topicCode) throw missing();

  const stored = await readItem(sql, 'run', input.topicId);
  const run = stored && !stored.deleted ? (stored.value as ProductionRun | null) : null;
  if (stored && run?.stage4?.masterRender?.filename === version.filename) {
    const next: ProductionRun = { ...run, stage4: dropMasterRender(run.stage4), updatedAt: new Date().toISOString() };
    const result = await applyWriteBatch(sql, [{
      op: 'update', kind: 'run', id: input.topicId, baseVersion: stored.version,
      changes: diffItem('run', input.topicId, run, next),
      expect: [{ field: 'stage4.masterRender', base: fieldsOf('run', input.topicId, run).get('stage4.masterRender') }],
    }], { atomic: true, onCommit: (tx) => purgeIn(tx, version, input) });
    const { status } = result.results[0];
    if (status === 'conflict' || status === 'rejected') {
      throw refuse(409, RUN_CHANGED, 'RUN_CHANGED');
    }
  } else {
    await sql.begin((tx) => purgeIn(tx, version, input)).catch((err: unknown) => { throw toStorageError(err); });
  }
  removeFile(version, input.dataDir);
}
