import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { PipelineStage, PipelineWorkspaceState } from '../../src/types/pipeline';
import type { ViewState } from '../../src/types/storage';
import { WORKSPACE_BACKUP_RE, ensureDirSync, resolveConfinedPath } from '../storage';
import { toStorageError } from './errors';
import type { Sql } from './pool';
import { readSnapshot } from './workspaceRepository';

export const PREIMPORT_BACKUP_RE = /^workspace-preimport-(\d{4}-\d{2}-\d{2}T[0-9-]+Z)(?:-(\d+))?\.json$/;

const TOP_LEVEL_ORDER = [
  'topics', 'pillars', 'runs', 'activeTopicId', 'activeStage', 'learnedHooks', 'learnedTemplates', 'banList',
  'abHypotheses', 'monetization',
] as const;
const VALID_STAGES: readonly PipelineStage[] = [1, 2, 3, 4, 5, 'catalogue', 'playbook'];

export type ExportDocument = PipelineWorkspaceState & Record<string, unknown>;

/**
 * Builds the workspace document from the database. The database never stores view state, so the caller's view is
 * used when it names a live topic and a valid stage; otherwise the first live topic and stage 1.
 */
export async function exportWorkspace(sql: Sql, view: Partial<ViewState> = {}): Promise<ExportDocument> {
  const snapshot = await readSnapshot(sql);
  const data = snapshot.workspace;
  let extras: Record<string, unknown> = {};
  try {
    const rows = await sql<{ value: unknown }[]>`select value from studio.studio_meta where key = 'unknown_top_level_keys'`;
    const value = rows[0]?.value;
    if (value && typeof value === 'object' && !Array.isArray(value)) extras = value as Record<string, unknown>;
  } catch (err) {
    throw toStorageError(err);
  }
  const live = new Set(data.topics.map((t) => t.id));
  const activeTopicId = typeof view.activeTopicId === 'number' && live.has(view.activeTopicId)
    ? view.activeTopicId : (data.topics[0]?.id ?? 0);
  const activeStage = view.activeStage !== null && view.activeStage !== undefined && VALID_STAGES.includes(view.activeStage)
    ? view.activeStage : 1;
  const known = { ...data, activeTopicId, activeStage } as Record<string, unknown>;
  const document: Record<string, unknown> = { ...known };
  for (const [key, value] of Object.entries(extras)) if (!(key in known)) document[key] = value;
  return document as ExportDocument;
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
export async function writeWorkspaceBackup(
  sql: Sql, dataDir: string, kind: 'scheduled' | 'pre-import', opts: { now?: Date } = {},
): Promise<{ filename: string; path: string }> {
  const dir = resolveConfinedPath(dataDir, 'backups');
  ensureDirSync(dir);
  fs.chmodSync(dir, 0o700);
  const text = serializeWorkspaceExport(await exportWorkspace(sql));
  const now = opts.now ?? new Date();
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
