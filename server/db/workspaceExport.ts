import { LEGACY_WORKSPACE_ID, workspaceId } from './workspaceScope';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { PipelineStage, PipelineWorkspaceState } from '../../src/types/pipeline';
import type { ViewState } from '../../src/types/storage';
import { WORKSPACE_BACKUP_RE, ensureDirSync, getWorkspaceDataDir, resolveConfinedPath } from '../storage';
import { toStorageError } from './errors';
import type { Sql, TxSql } from './pool';
import { readSnapshotIn } from './workspaceRepository';

export const PREIMPORT_BACKUP_RE = /^workspace-preimport-(\d{4}-\d{2}-\d{2}T[0-9-]+Z)(?:-(\d+))?\.json$/;

const TOP_LEVEL_ORDER = [
  'topics', 'pillars', 'runs', 'activeTopicId', 'activeStage', 'learnedHooks', 'learnedTemplates', 'banList',
  'abHypotheses', 'monetization',
] as const;
const VALID_STAGES: readonly PipelineStage[] = ['home', 1, 2, 3, 4, 5, 'calendar', 'catalogue', 'analytics', 'playbook'];

export type ExportDocument = PipelineWorkspaceState & Record<string, unknown>;

/**
 * Builds the workspace document inside the caller's transaction (see readSnapshotIn for when that is consistent).
 * The database never stores view state, so the caller's view is used when it names a live topic and a valid stage;
 * otherwise the first live topic and stage 1.
 */
export async function exportWorkspaceIn(tx: TxSql, view: Partial<ViewState> = {}): Promise<ExportDocument> {
  const snapshot = await readSnapshotIn(tx);
  const data = snapshot.workspace;
  let extras: Record<string, unknown> = {};
  const rows = workspaceId() === LEGACY_WORKSPACE_ID
    ? await tx<{ value: unknown }[]>`select value from studio.studio_meta where key = 'unknown_top_level_keys'`
    : await tx<{ value: unknown }[]>`select extras as value from studio.account_workspaces where workspace_id = ${workspaceId()}`;
  const value = rows[0]?.value;
  if (value && typeof value === 'object' && !Array.isArray(value)) extras = value as Record<string, unknown>;
  const live = new Set(data.topics.map((t) => t.id));
  const activeTopicId = typeof view.activeTopicId === 'number' && live.has(view.activeTopicId)
    ? view.activeTopicId : (data.topics[0]?.id ?? 0);
  const activeStage = view.activeStage !== null && view.activeStage !== undefined && VALID_STAGES.includes(view.activeStage)
    ? view.activeStage : 1;
  const known = { ...data, activeTopicId, activeStage } as Record<string, unknown>;
  const document: Record<string, unknown> = { ...known };
  for (const [key, extra] of Object.entries(extras)) if (!(key in known)) document[key] = extra;
  return document as ExportDocument;
}

/** Builds the workspace document from one REPEATABLE READ snapshot (data and unknown keys agree). */
export async function exportWorkspace(sql: Sql, view: Partial<ViewState> = {}): Promise<ExportDocument> {
  try {
    return await sql.begin('isolation level repeatable read read only', (tx) => exportWorkspaceIn(tx, view));
  } catch (err) {
    throw toStorageError(err);
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** jsonb does not keep key order, so keys are sorted inside items to make the output deterministic. */
export function serializeWorkspaceExport(doc: Record<string, unknown>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of TOP_LEVEL_ORDER) if (key in doc && doc[key] !== undefined) ordered[key] = sortKeys(doc[key]);
  const rest = Object.keys(doc).filter((k) => !(TOP_LEVEL_ORDER as readonly string[]).includes(k) && doc[k] !== undefined).sort();
  for (const key of rest) ordered[key] = sortKeys(doc[key]);
  return JSON.stringify(ordered, null, 2) + '\n';
}

function nextScheduledName(dir: string, now: Date): string {
  const stampNow = now.toISOString().replace(/[:.]/g, '-');
  const existing = fs.readdirSync(dir).filter((n) => WORKSPACE_BACKUP_RE.test(n)).sort();
  const newest = existing.at(-1)?.match(WORKSPACE_BACKUP_RE);
  const stamp = newest && newest[1] >= stampNow ? newest[1] : stampNow;
  const sequence = newest && newest[1] === stamp ? Number(newest[2]) + 1 : 0;
  return `workspace-${stamp}-${String(sequence).padStart(4, '0')}.json`;
}

/**
 * Writes an Export-format backup atomically (temp file in the same directory, then an exclusive link/rename).
 * Never prunes: retention of scheduled files belongs to the scheduler.
 */
function writeBackupText(
  dataDir: string, kind: 'scheduled' | 'pre-import', text: string, now: Date,
): { filename: string; path: string } {
  const dir = resolveConfinedPath(getWorkspaceDataDir(dataDir), 'backups');
  ensureDirSync(dir);
  fs.chmodSync(dir, 0o700);
  const tempPath = resolveConfinedPath(dir, `.backup-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, text, { mode: 0o600, flag: 'wx' });
    for (let attempt = 0; attempt < 10000; attempt++) {
      let filename: string;
      if (kind === 'scheduled') {
        filename = nextScheduledName(dir, now);
      } else {
        const stamp = now.toISOString().replace(/[:.]/g, '-');
        filename = attempt === 0 ? `workspace-preimport-${stamp}.json` : `workspace-preimport-${stamp}-${attempt}.json`;
      }
      const target = resolveConfinedPath(dir, filename);
      try {
        fs.linkSync(tempPath, target);
        return { filename, path: target };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') continue;
        // Filesystems without hard links: fall back to rename after an existence check.
        if (fs.existsSync(target)) continue;
        fs.renameSync(tempPath, target);
        return { filename, path: target };
      }
    }
    throw new Error('Could not find a free backup file name.');
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

/** Backup from its own consistent snapshot (one pooled connection). */
export async function writeWorkspaceBackup(
  sql: Sql, dataDir: string, kind: 'scheduled' | 'pre-import', opts: { now?: Date } = {},
): Promise<{ filename: string; path: string }> {
  const text = serializeWorkspaceExport(await exportWorkspace(sql));
  return writeBackupText(dataDir, kind, text, opts.now ?? new Date());
}

/**
 * Backup read through the caller's transaction, so a caller that already holds a connection (and a lock) never needs
 * a second one from the pool, and the file shows exactly what that transaction sees.
 */
export async function writeWorkspaceBackupIn(
  tx: TxSql, dataDir: string, kind: 'scheduled' | 'pre-import', opts: { now?: Date } = {},
): Promise<{ filename: string; path: string }> {
  const text = serializeWorkspaceExport(await exportWorkspaceIn(tx));
  return writeBackupText(dataDir, kind, text, opts.now ?? new Date());
}
