/**
 * Versioned artifact store (D-16, PROV-01).
 *
 * Every master, voiceover, scene clip, film and presenter image is a numbered version with a file name of its own, so a new take never
 * overwrites the previous file. The number and file name are reserved before work starts; the version becomes
 * active (superseding the previous one in the same transaction) or failed/cancelled when work ends. The database
 * (artifact_versions_active_key) guarantees at most one active version per topic, kind and scene.
 *
 * Every query is confined to the current account workspace (workspaceId()): topic codes repeat across accounts, so
 * numbering, "current" and file names are per workspace, and a version id of another account reads as missing.
 */
import fs from 'node:fs/promises';
import type { ArtifactKind, ArtifactVersionStatus, ArtifactVersionView } from '../../src/types/provenance';
import { json } from '../db/runRows';
import { isUniqueViolation, toStorageError } from '../db/errors';
import type { Sql, TxSql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { assertSafeFilename, assertSafeTopicCode, resolveArtifactFilePath } from '../storage';

type Db = Sql | TxSql;

export interface ArtifactVersionRecord {
  id: number;
  workspaceId: string;
  topicCode: string;
  kind: ArtifactKind;
  sceneNumber: number | null;
  version: number;
  filename: string;
  status: ArtifactVersionStatus;
  legacy: boolean;
  fingerprint: string | null;
  storyboardRevision: string | null;
  voiceoverRevision: string | null;
  captionRevision: string | null;
  visualRevision: string | null;
  inputRevision: string | null;
  jobId: string | null;
  provider: string | null;
  model: string | null;
  createdBy: string | null;
  createdByLabel: string;
  details: Record<string, unknown>;
  createdAt: Date;
  supersededAt: Date | null;
  publishedAt: Date | null;
  purgedAt: Date | null;
}

interface Row {
  id: string | number;
  workspace_id: string;
  topic_code: string;
  kind: ArtifactKind;
  scene_number: number | null;
  version: number;
  filename: string;
  status: ArtifactVersionStatus;
  legacy: boolean;
  fingerprint: string | null;
  storyboard_revision: string | null;
  voiceover_revision: string | null;
  caption_revision: string | null;
  visual_revision: string | null;
  input_revision: string | null;
  job_id: string | null;
  provider: string | null;
  model: string | null;
  created_by: string | null;
  created_by_label: string;
  details: Record<string, unknown>;
  created_at: Date;
  superseded_at: Date | null;
  published_at: Date | null;
  purged_at: Date | null;
}

export function toRecord(r: Row): ArtifactVersionRecord {
  return {
    id: Number(r.id), workspaceId: r.workspace_id, topicCode: r.topic_code, kind: r.kind, sceneNumber: r.scene_number, version: r.version,
    filename: r.filename, status: r.status, legacy: r.legacy, fingerprint: r.fingerprint,
    storyboardRevision: r.storyboard_revision, voiceoverRevision: r.voiceover_revision, captionRevision: r.caption_revision,
    visualRevision: r.visual_revision, inputRevision: r.input_revision, jobId: r.job_id, provider: r.provider, model: r.model,
    createdBy: r.created_by, createdByLabel: r.created_by_label, details: r.details ?? {}, createdAt: r.created_at,
    supersededAt: r.superseded_at, publishedAt: r.published_at, purgedAt: r.purged_at,
  };
}

const MAX_RESERVE_ATTEMPTS = 5;

export const PRESENTER_IMAGE_EXTS = ['png', 'jpg', 'webp'] as const;
export type PresenterImageExt = (typeof PRESENTER_IMAGE_EXTS)[number];

export function versionFilename(
  kind: ArtifactKind,
  topicCode: string,
  version: number,
  opts: { sceneNumber?: number; taskId?: string; failed?: boolean; ext?: PresenterImageExt } = {},
): string {
  const code = assertSafeTopicCode(topicCode);
  let name: string;
  if (kind === 'master') {
    name = `VID_${code}_1080x1920_30fps_master_v${version}${opts.failed ? '_failed' : ''}.mp4`;
  } else if (kind === 'voiceover') {
    name = `VID_${code}_voiceover_v${version}.wav`;
  } else if (kind === 'video') {
    name = `VID_${code}_video_v${version}.mp4`;
  } else if (kind === 'presenter_image') {
    if (!opts.ext || !PRESENTER_IMAGE_EXTS.includes(opts.ext)) throw new Error('A presenter image needs a file type.');
    name = `VID_${code}_presenter_v${version}.${opts.ext}`;
  } else {
    if (!Number.isInteger(opts.sceneNumber) || (opts.sceneNumber as number) < 1) throw new Error('A scene clip needs a scene number.');
    const suffix = opts.taskId ? `_${opts.taskId}` : `_v${version}`;
    name = `VID_${code}_scene_${opts.sceneNumber}${suffix}.mp4`;
  }
  return assertSafeFilename(name);
}

export interface ReserveInput {
  topicCode: string;
  kind: ArtifactKind;
  sceneNumber: number | null;
  fingerprint: string | null;
  revisions: { storyboard?: string | null; voiceover?: string | null; captions?: string | null; visuals?: string | null; input?: string | null };
  jobId: string | null;
  provider: string | null;
  model: string | null;
  createdBy: string | null;
  createdByLabel: string;
  taskId?: string;
  /** File type of a presenter image; the other kinds have one type each. */
  ext?: PresenterImageExt;
  legacy?: boolean;
  filename?: string;
}

function hasSavepoint(db: Db): db is TxSql {
  return typeof (db as TxSql).savepoint === 'function';
}

export async function reserveVersion(sql: Db, input: ReserveInput): Promise<ArtifactVersionRecord> {
  const topicCode = assertSafeTopicCode(input.topicCode);
  const scene = input.kind === 'clip' ? input.sceneNumber : null;
  const explicit = input.filename !== undefined ? assertSafeFilename(input.filename) : null;
  let lastErr: unknown;
  const scope = workspaceId();
  for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
    const run = async (db: Db): Promise<ArtifactVersionRecord> => {
      const [{ next }] = await db<{ next: number }[]>`select coalesce(max(version), 0) + 1 as next from studio.artifact_versions
        where workspace_id = ${scope} and topic_code = ${topicCode} and kind = ${input.kind} and coalesce(scene_number, 0) = ${scene ?? 0}`;
      const filename = explicit ?? versionFilename(input.kind, topicCode, next, { sceneNumber: scene ?? undefined, taskId: input.taskId, ext: input.ext });
      const rows = await db<Row[]>`insert into studio.artifact_versions
        (workspace_id, topic_code, kind, scene_number, version, filename, status, legacy, fingerprint, storyboard_revision, voiceover_revision,
         caption_revision, visual_revision, input_revision, job_id, provider, model, created_by, created_by_label)
        values (${scope}, ${topicCode}, ${input.kind}, ${scene}, ${next}, ${filename}, 'pending', ${input.legacy ?? false}, ${input.fingerprint},
          ${input.revisions.storyboard ?? null}, ${input.revisions.voiceover ?? null}, ${input.revisions.captions ?? null},
          ${input.revisions.visuals ?? null}, ${input.revisions.input ?? null}, ${input.jobId}, ${input.provider}, ${input.model},
          ${input.createdBy}, ${input.createdByLabel})
        returning *`;
      return toRecord(rows[0]);
    };
    try {
      return hasSavepoint(sql) ? await sql.savepoint((sp) => run(sp)) : await run(sql);
    } catch (err) {
      if (!isUniqueViolation(err)) throw toStorageError(err);
      // Two files can never share a name: an explicit file name that collides is the caller's problem, not a race.
      if ((err as { constraint_name?: string }).constraint_name === 'artifact_versions_file_key' && explicit) {
        throw Object.assign(new Error('That file name is already used by another version.'), { statusCode: 409 });
      }
      lastErr = err;
    }
  }
  throw toStorageError(lastErr);
}

export async function completeVersion(
  sql: Db, id: number,
  patch: { details?: Record<string, unknown>; filename?: string; provider?: string | null; model?: string | null },
): Promise<ArtifactVersionRecord> {
  const filename = patch.filename !== undefined ? assertSafeFilename(patch.filename) : null;
  try {
    const rows = await sql<Row[]>`update studio.artifact_versions set
        filename = coalesce(${filename}, filename),
        details = details || ${json(sql, patch.details ?? {})},
        provider = case when ${patch.provider !== undefined} then ${patch.provider ?? null} else provider end,
        model = case when ${patch.model !== undefined} then ${patch.model ?? null} else model end
      where id = ${id} and workspace_id = ${workspaceId()} returning *`;
    if (!rows[0]) throw Object.assign(new Error('That version no longer exists.'), { statusCode: 404 });
    return toRecord(rows[0]);
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function activateVersionIn(
  tx: TxSql, id: number,
): Promise<{ activated: ArtifactVersionRecord; superseded: ArtifactVersionRecord | null }> {
  const target = (await tx<Row[]>`select * from studio.artifact_versions where id = ${id} and workspace_id = ${workspaceId()} for update`)[0];
  if (!target) throw Object.assign(new Error('That version no longer exists.'), { statusCode: 404 });
  if (target.status === 'active') return { activated: toRecord(target), superseded: null };
  if (target.status !== 'pending' && target.status !== 'superseded') {
    throw Object.assign(new Error('This version can no longer be activated.'), { statusCode: 409 });
  }
  const sup = await tx<Row[]>`update studio.artifact_versions set status = 'superseded', superseded_at = now()
    where workspace_id = ${target.workspace_id} and topic_code = ${target.topic_code} and kind = ${target.kind} and coalesce(scene_number, 0) = ${target.scene_number ?? 0}
      and status = 'active' and id <> ${id} returning *`;
  const [activated] = await tx<Row[]>`update studio.artifact_versions set status = 'active', superseded_at = null where id = ${id} returning *`;
  return { activated: toRecord(activated), superseded: sup[0] ? toRecord(sup[0]) : null };
}

export async function activateVersion(
  sql: Sql, id: number,
): Promise<{ activated: ArtifactVersionRecord; superseded: ArtifactVersionRecord | null }> {
  try {
    return await sql.begin((tx) => activateVersionIn(tx, id));
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function failVersion(
  sql: Db, id: number, patch: { filename?: string; details?: Record<string, unknown> },
): Promise<ArtifactVersionRecord> {
  const filename = patch.filename !== undefined ? assertSafeFilename(patch.filename) : null;
  try {
    const rows = await sql<Row[]>`update studio.artifact_versions set status = 'failed',
        filename = coalesce(${filename}, filename), details = details || ${json(sql, patch.details ?? {})}
      where id = ${id} and workspace_id = ${workspaceId()} and status in ('pending', 'failed') returning *`;
    if (!rows[0]) throw Object.assign(new Error('This version can no longer be marked failed.'), { statusCode: 409 });
    return toRecord(rows[0]);
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function cancelVersion(sql: Sql, id: number, dataDir?: string): Promise<void> {
  let row: Row | undefined;
  try {
    [row] = await sql<Row[]>`update studio.artifact_versions set status = 'cancelled'
      where id = ${id} and workspace_id = ${workspaceId()} and status = 'pending' returning *`;
  } catch (err) {
    throw toStorageError(err);
  }
  if (!row) return;
  await fs.rm(resolveArtifactFilePath(row.topic_code, row.filename, dataDir), { force: true });
}

export async function getVersion(sql: Db, id: number): Promise<ArtifactVersionRecord | null> {
  try {
    const rows = await sql<Row[]>`select * from studio.artifact_versions where id = ${id} and workspace_id = ${workspaceId()}`;
    return rows[0] ? toRecord(rows[0]) : null;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function activeVersion(
  sql: Db, topicCode: string, kind: ArtifactKind, sceneNumber: number | null = null,
): Promise<ArtifactVersionRecord | null> {
  const code = assertSafeTopicCode(topicCode);
  try {
    const rows = await sql<Row[]>`select * from studio.artifact_versions
      where workspace_id = ${workspaceId()} and topic_code = ${code} and kind = ${kind} and coalesce(scene_number, 0) = ${sceneNumber ?? 0}
        and status = 'active'`;
    return rows[0] ? toRecord(rows[0]) : null;
  } catch (err) {
    throw toStorageError(err);
  }
}

/**
 * The clip each scene uses. A silent Runway or Veo preview made later never takes the place of a paid Omni clip, which
 * is the one the video is assembled from.
 */
export async function listActiveClips(sql: Sql, topicCode: string): Promise<ArtifactVersionRecord[]> {
  const code = assertSafeTopicCode(topicCode);
  try {
    const rows = await sql<Row[]>`select distinct on (scene_number) * from studio.artifact_versions
      where workspace_id = ${workspaceId()} and topic_code = ${code} and kind = 'clip'
        and (status = 'active' or (status = 'superseded' and provider = 'omni' and purged_at is null))
      order by scene_number, coalesce(provider = 'omni', false) desc, (status = 'active') desc, superseded_at desc nulls last, id desc`;
    return rows.map(toRecord);
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function listVersions(
  sql: Sql, topicCode: string, opts: { kind?: ArtifactKind; sceneNumber?: number; limit?: number } = {},
): Promise<ArtifactVersionRecord[]> {
  const code = assertSafeTopicCode(topicCode);
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
  try {
    const rows = await sql<Row[]>`select * from studio.artifact_versions
      where workspace_id = ${workspaceId()} and topic_code = ${code}
        and (${opts.kind ?? null}::text is null or kind = ${opts.kind ?? null})
        and (${opts.sceneNumber ?? null}::int is null or scene_number = ${opts.sceneNumber ?? null})
      order by created_at desc, id desc limit ${limit}`;
    return rows.map(toRecord);
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function markMasterPublished(sql: Sql, topicCode: string, filename: string): Promise<boolean> {
  const code = assertSafeTopicCode(topicCode);
  const name = assertSafeFilename(filename);
  try {
    const rows = await sql<{ id: number }[]>`update studio.artifact_versions set published_at = coalesce(published_at, now())
      where workspace_id = ${workspaceId()} and topic_code = ${code} and kind = 'master' and filename = ${name} returning id`;
    return rows.length > 0;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function recordImportedMasterVersion(
  sql: Sql, topicCode: string, filename: string,
  opts: { source: 'external-upload' | 'browser-transcode'; passed: boolean; createdBy: string | null; createdByLabel: string; details?: Record<string, unknown> },
): Promise<ArtifactVersionRecord> {
  const reserved = await reserveVersion(sql, {
    topicCode, kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null,
    provider: opts.source, model: null, createdBy: opts.createdBy, createdByLabel: opts.createdByLabel, filename,
  });
  const details = { ...opts.details, passedAllHardChecks: opts.passed, source: opts.source };
  if (!opts.passed) return failVersion(sql, reserved.id, { details });
  await completeVersion(sql, reserved.id, { details });
  return (await activateVersion(sql, reserved.id)).activated;
}

/**
 * Settles a master version reserved before an imported file was written (P2 WR-01). The file was renamed straight
 * into the reserved name (or the reserved failed name), so no other row's file can have been overwritten.
 */
export async function settleImportedMasterVersion(
  sql: Sql, reserved: ArtifactVersionRecord,
  opts: { source: 'external-upload' | 'browser-transcode'; passed: boolean; filename: string; details?: Record<string, unknown> },
): Promise<ArtifactVersionRecord> {
  const details = { ...opts.details, passedAllHardChecks: opts.passed, source: opts.source };
  const filename = assertSafeFilename(opts.filename);
  if (!opts.passed) return failVersion(sql, reserved.id, { filename, details });
  if (filename !== reserved.filename) {
    throw Object.assign(new Error('The master was not written under its reserved version name.'), { statusCode: 500 });
  }
  await completeVersion(sql, reserved.id, { details });
  return (await activateVersion(sql, reserved.id)).activated;
}

/** Server-owned: the source recorded when the version was written, never the run's client-writable fields. */
export function isUploadedVersion(version: Pick<ArtifactVersionRecord, 'details' | 'provider'>): boolean {
  return (version.details.source ?? version.provider) === 'external-upload';
}

export function toVersionView(r: ArtifactVersionRecord): ArtifactVersionView {
  const passed = r.details.passedAllHardChecks;
  return {
    id: r.id, kind: r.kind, sceneNumber: r.sceneNumber, version: r.version, filename: r.filename,
    downloadUrl: r.status === 'purged' ? null : `/api/media/download/${r.topicCode}/${r.filename}`,
    status: r.status, legacy: r.legacy, published: r.publishedAt !== null,
    passedQa: typeof passed === 'boolean' ? passed : null,
    createdAt: r.createdAt.toISOString(), createdBy: r.createdByLabel, jobId: r.jobId, fingerprint: r.fingerprint,
    storyboardRevision: r.storyboardRevision, voiceoverRevision: r.voiceoverRevision, captionRevision: r.captionRevision,
    visualRevision: r.visualRevision, provider: r.provider, model: r.model,
    supersededAt: r.supersededAt ? r.supersededAt.toISOString() : null,
    purgedAt: r.purgedAt ? r.purgedAt.toISOString() : null,
    deletedBy: typeof r.details.deletedBy === 'string' ? r.details.deletedBy : null,
  };
}
