import fs from 'node:fs';
import type { AuditMethod } from '../src/types/auth';
import { recordAudit, type AuditActor } from './auth/audit';
import { toStorageError } from './db/errors';
import { RETENTION_LOCK } from './db/locks';
import type { Sql, TxSql } from './db/pool';
import { LEGACY_WORKSPACE_ID, workspaceId } from './db/workspaceScope';
import { deleteFinishedJobsBefore } from './jobs/repository';
import { jobConfig, type JobConfig } from './jobs/config';
import { getLogger, logSwallowedError } from './logger';
import { hasLivePublishClaim } from './provenance/publishClaim';
import { getCorrelationId, newCorrelationId, runWithContext } from './requestContext';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  getWorkspaceDataDir,
  resolveArtifactFilePath,
  resolveConfinedPath,
} from './storage';

export interface RetentionReport {
  versions: number;
  filesDeleted: number;
  bytesFreed: number;
  jobs: number;
  tempEntries: number;
  skipped?: 'locked' | 'recent' | 'disabled';
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 10 * 60 * 1000;
const MARKER_KEY = 'retention_last_run';
const TOPIC_DIR_RE = /^topic_[A-Za-z0-9_-]{1,24}$/;

interface Candidate { workspace_id: string; topic_code: string; filename: string }

/** Retention has no request: each workspace's rows and files are handled inside that workspace's context. */
function inWorkspace<T>(id: string, fn: () => T): T {
  return runWithContext({ correlationId: getCorrelationId() ?? newCorrelationId(), user: 'Retention policy', workspaceId: id }, fn);
}

/** The original library, every account library, and any workspace that still has versions or jobs to age out. */
async function retentionWorkspaces(tx: TxSql): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    select ${LEGACY_WORKSPACE_ID}::uuid as id
    union select workspace_id from studio.account_workspaces
    union select distinct workspace_id from studio.artifact_versions where purged_at is null
    union select distinct workspace_id from studio.jobs where finished_at is not null
    order by 1`;
  return rows.map((r) => r.id);
}

/** Removes stale `.render-*` dirs and `*.tmp` files in one directory. Symlinks are never followed or removed. */
function sweepTempIn(dir: string, cutoffMs: number, allowRenderDirs: boolean): number {
  let removed = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const isRenderDir = allowRenderDirs && entry.isDirectory() && entry.name.startsWith('.render-');
    const isTempFile = entry.isFile() && entry.name.endsWith('.tmp');
    if (!isRenderDir && !isTempFile) continue;
    try {
      const full = resolveConfinedPath(dir, entry.name);
      if (fs.lstatSync(full).mtimeMs >= cutoffMs) continue;
      fs.rmSync(full, { recursive: isRenderDir, force: true });
      removed += 1;
    } catch (err) {
      logSwallowedError(err, 'retention temp sweep skipped an entry');
    }
  }
  return removed;
}

/** The current workspace's render tree only; a workspace that never rendered has no directory and nothing is created. */
function sweepTempFiles(dataDir: string, cutoffMs: number): number {
  const root = resolveConfinedPath(getWorkspaceDataDir(dataDir), 'renders');
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !TOPIC_DIR_RE.test(entry.name)) continue;
    const topicDir = resolveConfinedPath(root, entry.name);
    removed += sweepTempIn(topicDir, cutoffMs, true);
    const clips = resolveConfinedPath(topicDir, '.clips');
    if (fs.existsSync(clips) && fs.lstatSync(clips).isDirectory()) removed += sweepTempIn(clips, cutoffMs, false);
  }
  return removed;
}

export async function runRetentionPurge(
  sql: Sql,
  opts: { dataDir?: string; config?: JobConfig['retention']; now?: Date; force?: boolean } = {},
): Promise<RetentionReport> {
  const config = opts.config ?? jobConfig().retention;
  const now = opts.now ?? new Date();
  const report: RetentionReport = { versions: 0, filesDeleted: 0, bytesFreed: 0, jobs: 0, tempEntries: 0 };
  if (config.intervalHours === 0 && !opts.force) return { ...report, skipped: 'disabled' };

  const failedCutoff = new Date(now.getTime() - config.failedDays * DAY_MS);
  const supersededCutoff = new Date(now.getTime() - config.supersededDays * DAY_MS);
  const jobCutoff = new Date(now.getTime() - config.jobDays * DAY_MS);
  const marker = new Date(now.getTime() - config.intervalHours * HOUR_MS);

  const planned = await sql.begin(async (tx) => {
    const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${RETENTION_LOCK}) as locked`;
    if (!locked) return 'locked' as const;
    if (!opts.force) {
      const [meta] = await tx<{ value: { at?: string } }[]>`select value from studio.studio_meta where key = ${MARKER_KEY}`;
      const last = meta?.value?.at ? Date.parse(meta.value.at) : NaN;
      if (Number.isFinite(last) && last > marker.getTime()) return 'recent' as const;
    }

    // One workspace at a time: its versions, its jobs and its temp files. A workspace's files are only ever resolved
    // inside its own data directory, so no purge can reach another account's renders.
    const candidates: Candidate[] = [];
    let jobs = 0;
    let tempEntries = 0;
    for (const ws of await retentionWorkspaces(tx)) {
      // Active and published versions are never selected. A pending version is only orphaned when no live job owns it.
      const rows = await tx<(Candidate & { id: string })[]>`
        select id, workspace_id, topic_code, filename from studio.artifact_versions av
        where workspace_id = ${ws} and purged_at is null and published_at is null and (
          (status in ('failed', 'cancelled') and created_at < ${failedCutoff})
          or (status = 'pending' and created_at < ${failedCutoff} and not exists (
            select 1 from studio.jobs j where j.workspace_id = av.workspace_id and j.id = av.job_id and j.state in ('queued', 'running')))
          or (status = 'superseded' and superseded_at < ${supersededCutoff})
        )
        for update skip locked`;
      if (rows.length > 0) {
        await tx`update studio.artifact_versions set status = 'purged', purged_at = ${now}
          where workspace_id = ${ws} and id = any(${rows.map((c) => c.id)}::bigint[]) and published_at is null and status <> 'active'`;
      }
      candidates.push(...rows.map(({ workspace_id, topic_code, filename }) => ({ workspace_id, topic_code, filename })));
      jobs += await deleteFinishedJobsBefore(tx as unknown as Sql, jobCutoff, ws);
      const dataDir = opts.dataDir;
      if (dataDir) tempEntries += inWorkspace(ws, () => sweepTempFiles(dataDir, failedCutoff.getTime()));
    }

    await tx`insert into studio.studio_meta (key, value) values (${MARKER_KEY}, ${tx.json({ at: now.toISOString() })})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;

    const counts = { versions: candidates.length, filesDeleted: candidates.length, jobs, tempEntries };
    if (counts.versions + counts.jobs + counts.tempEntries > 0) {
      await recordAudit(tx, {
        action: 'retention.purged',
        outcome: 'success',
        actor: { kind: 'anonymous', label: 'Retention policy' },
        details: { ...counts, bytesFreed: 0 },
      });
    }
    return { candidates, jobs, tempEntries };
  });

  if (planned === 'locked' || planned === 'recent') return { ...report, skipped: planned === 'locked' ? 'locked' : 'recent' };

  report.versions = planned.candidates.length;
  report.jobs = planned.jobs;
  report.tempEntries = planned.tempEntries;

  // Files go only after the commit: a crash leaves at most an orphan file, never a live row pointing at a deleted file.
  const dataDir = opts.dataDir;
  if (dataDir) {
    for (const c of planned.candidates) {
      try {
        const file = inWorkspace(c.workspace_id, () =>
          resolveArtifactFilePath(assertSafeTopicCode(c.topic_code), assertSafeFilename(c.filename), dataDir));
        let size = 0;
        try {
          const st = fs.lstatSync(file);
          if (!st.isFile()) continue;
          size = st.size;
        } catch {
          continue; // already missing
        }
        fs.rmSync(file, { force: true });
        report.filesDeleted += 1;
        report.bytesFreed += size;
      } catch (err) {
        logSwallowedError(err, 'retention could not delete an artifact file');
      }
    }
  }
  if (report.versions + report.jobs + report.tempEntries > 0) getLogger().info({ ...report }, 'retention purge finished');
  return report;
}

export function startRetentionScheduler(sql: Sql, dataDir: string, config: JobConfig['retention'] = jobConfig().retention): () => void {
  if (config.intervalHours === 0) {
    getLogger().info('retention purge is disabled');
    return () => {};
  }
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    runRetentionPurge(sql, { dataDir, config })
      .catch((err: unknown) => logSwallowedError(err, 'retention purge failed'))
      .finally(() => { running = false; });
  };
  const first = setTimeout(tick, FIRST_RUN_DELAY_MS);
  const timer = setInterval(tick, HOUR_MS);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/**
 * Admin "delete topic artifacts" (P2 WR-10): the version rows are marked purged, and audited, in the same
 * transaction that decides the delete may happen, BEFORE any file is removed, so no active or approvable row ever
 * points at a deleted file. Rows are kept (soft mark), never deleted. A topic with a published master, or with a job
 * still queued or running, is refused: published masters are never purged (D-17), and a live job would write into
 * the directory being removed.
 */
export async function markTopicArtifactsDeleted(
  sql: Sql, topicCode: string, audit: { actor: AuditActor; method: AuditMethod | null; correlationId: string | null },
): Promise<{ versions: number }> {
  const code = assertSafeTopicCode(topicCode);
  // The caller's account library only: deleting this account's Topic 013 files leaves every other account's alone.
  const scope = workspaceId();
  try {
    return await sql.begin(async (tx) => {
      const rows = await tx<{ id: string; published_at: Date | null; details: Record<string, unknown> }[]>`select id, published_at, details from studio.artifact_versions
        where workspace_id = ${scope} and topic_code = ${code} and status <> 'purged' order by id for update`;
      if (rows.some((r) => r.published_at !== null)) {
        throw Object.assign(new Error('This topic has a published master, so its files cannot be deleted.'), {
          statusCode: 409, code: 'ARTIFACTS_PUBLISHED',
        });
      }
      if (rows.some((r) => hasLivePublishClaim(r.details))) {
        throw Object.assign(new Error('This topic is being published right now. Try again when it finishes.'), {
          statusCode: 409, code: 'VERSION_PUBLISHING',
        });
      }
      const [{ live }] = await tx<{ live: number }[]>`select count(*)::int as live from studio.jobs
        where workspace_id = ${scope} and topic_code = ${code} and state in ('queued', 'running')`;
      if (live > 0) {
        throw Object.assign(new Error('A job for this topic is still queued or running. Cancel it or let it finish, then delete the files.'), {
          statusCode: 409, code: 'JOBS_ACTIVE',
        });
      }
      if (rows.length > 0) {
        await tx`update studio.artifact_versions set status = 'purged', purged_at = now()
          where workspace_id = ${scope} and id = any(${rows.map((r) => r.id)}::bigint[])`;
      }
      await recordAudit(tx, {
        action: 'retention.purged', outcome: 'success', actor: audit.actor, method: audit.method, correlationId: audit.correlationId,
        target: { type: 'topic', label: code },
        details: { reason: 'admin_delete', versions: rows.length },
      });
      return { versions: rows.length };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}
