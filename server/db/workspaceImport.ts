import type { ViewState, WorkspaceData } from '../../src/types/storage';
import { stripView } from '../../src/utils/workspaceDiff';
import { getLogger } from '../logger';
import { adoptImportedApprovals } from '../provenance/adoption';
import { getCorrelationId } from '../requestContext';
import { normalizeWorkspaceDocument } from '../storage';
import { toStorageError } from './errors';
import { LEGACY_WORKSPACE_ID, workspaceId } from './workspaceScope';
import { FIRST_START_LOCK } from './locks';
import { type Sql, type TxSql, withWriterLock } from './pool';
import { RecordWriteError, replaceWorkspaceData, type ReplaceCounts } from './replaceWorkspace';
import { writeWorkspaceBackupIn } from './workspaceExport';
import { isWorkspaceInitialized } from './workspaceRepository';

export interface PreparedWorkspace {
  data: WorkspaceData;
  view: ViewState;
  extras: Record<string, unknown>;
  counts: { topics: number; pillars: number; runs: number };
}

export function prepareWorkspaceDocument(raw: unknown):
  | ({ ok: true } & PreparedWorkspace)
  | { ok: false; problems: string[] } {
  const normalized = normalizeWorkspaceDocument(raw);
  if (!normalized.ok) return normalized;
  const { workspace, extras } = normalized;
  return {
    ok: true,
    data: stripView(workspace),
    view: { activeTopicId: workspace.activeTopicId ?? null, activeStage: workspace.activeStage ?? null },
    extras,
    counts: { topics: workspace.topics.length, pillars: workspace.pillars.length, runs: Object.keys(workspace.runs).length },
  };
}

export async function importWorkspaceDocument(
  sql: Sql, dataDir: string, raw: unknown, opts: { source: 'import' | 'cli'; onCommit?: (tx: TxSql, counts: ReplaceCounts) => Promise<void> },
): Promise<{ counts: ReplaceCounts; preImportBackup: string | null; view: ViewState }> {
  const prepared = prepareWorkspaceDocument(raw);
  if (!prepared.ok) {
    throw Object.assign(new Error('The workspace file is not valid: ' + prepared.problems.join('; ')), { statusCode: 400 });
  }
  let preImportBackup: string | null = null;
  try {
    const counts = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${FIRST_START_LOCK})`;
      // The safety snapshot is read under the same writer lock as the replace (D-17): no write can commit between
      // the two, so whatever the import replaces is in the snapshot. If the import then rolls back, the extra
      // backup file is harmless.
      await withWriterLock(tx);
      if (await isWorkspaceInitialized(tx)) {
        try {
          preImportBackup = (await writeWorkspaceBackupIn(tx, dataDir, 'pre-import')).filename;
        } catch (err) {
          getLogger().error({ correlationId: getCorrelationId(), err: err instanceof Error ? err.message : 'unknown' }, 'pre-import snapshot failed');
          throw Object.assign(new Error('The pre-import safety snapshot could not be written, so nothing was imported.'), { statusCode: 503 });
        }
      }
      const result = await replaceWorkspaceData(tx, prepared.data, { extras: prepared.extras, artifactSource: 'imported' });
      // The file's approvals were never in this ledger; carry them over in the same transaction (P2 CR-01).
      await adoptImportedApprovals(tx, prepared.data, { source: opts.source });
      const meta = { source: opts.source, at: new Date().toISOString() };
      if (workspaceId() === LEGACY_WORKSPACE_ID) {
        await tx`insert into studio.studio_meta (key, value) values ('workspace_initialized', ${tx.json(meta)})
          on conflict (key) do update set value = excluded.value, updated_at = now()`;
      }
      // Runs inside the transaction so an audit row that cannot be written rolls the import back.
      await opts.onCommit?.(tx, result);
      return result;
    });
    getLogger().info({ correlationId: getCorrelationId(), source: opts.source, counts }, 'workspace imported');
    return { counts, preImportBackup, view: prepared.view };
  } catch (err) {
    if (err instanceof RecordWriteError) {
      throw Object.assign(new Error(`The workspace was not imported: ${err.label} could not be stored. Nothing was changed.`), { statusCode: 400 });
    }
    throw toStorageError(err);
  }
}
