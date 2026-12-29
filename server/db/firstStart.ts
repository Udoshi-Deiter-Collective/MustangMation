import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { stripView } from '../../src/utils/workspaceDiff';
import { migrateAdminSettingsFile } from '../adminSettingsStore';
import { getLogger } from '../logger';
import { newCorrelationId, runWithContext } from '../requestContext';
import {
  WORKSPACE_BACKUP_RE, createStarterWorkspace, getDataDir, getWorkspaceFilePath, readWorkspaceDocument, resolveConfinedPath,
} from '../storage';
import { StartupRefusal, toStorageError } from './errors';
import { FIRST_START_LOCK } from './locks';
import type { Sql } from './pool';
import { RecordWriteError, replaceWorkspaceData } from './replaceWorkspace';
import { PREIMPORT_BACKUP_RE } from './workspaceExport';
import { prepareWorkspaceDocument } from './workspaceImport';
import { isWorkspaceInitialized } from './workspaceRepository';

export type BootstrapOutcome = 'already-initialized' | 'seeded' | 'migrated';

const IMPORT_COMMAND = 'npm run db:import -- --replace-all --file';

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** Newest-first valid backups. Invalid or unreadable files are skipped, never chosen automatically (D-12). */
export function listValidBackups(dataDir: string, limit = 5): Array<{ filename: string; path: string; topics: number }> {
  let dir: string;
  let names: string[];
  try {
    dir = resolveConfinedPath(dataDir, 'backups');
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const candidates = names
    .filter((n) => WORKSPACE_BACKUP_RE.test(n) || PREIMPORT_BACKUP_RE.test(n))
    .map((filename) => {
      const filePath = resolveConfinedPath(dir, filename);
      try {
        const st = fs.lstatSync(filePath);
        return st.isFile() ? { filename, path: filePath, mtime: st.mtimeMs } : null;
      } catch {
        return null;
      }
    })
    .filter((c): c is { filename: string; path: string; mtime: number } => c !== null)
    .sort((a, b) => b.mtime - a.mtime || b.filename.localeCompare(a.filename));
  const valid: Array<{ filename: string; path: string; topics: number }> = [];
  for (const c of candidates) {
    if (valid.length >= limit) break;
    const doc = readWorkspaceDocument(c.path);
    if (doc.status !== 'ok') continue;
    const prepared = prepareWorkspaceDocument(doc.raw);
    if (prepared.ok) valid.push({ filename: c.filename, path: c.path, topics: prepared.counts.topics });
  }
  return valid;
}

function fileSha256(filePath: string): string | null {
  try {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

/** After initialization a workspace.json is never loaded: finish an interrupted rename or set it aside. */
async function handleLeftoverFile(sql: Sql, dataDir: string): Promise<void> {
  const file = getWorkspaceFilePath(dataDir);
  const sha = fileSha256(file);
  if (sha === null) return;
  const rows = await sql<{ value: { sha256?: string } }[]>`select value from studio.studio_meta where key = 'workspace_initialized'`;
  const migratedSha = rows[0]?.value?.sha256;
  const matches = migratedSha === sha;
  const target = resolveConfinedPath(dataDir, `workspace.${matches ? 'migrated' : 'superseded'}-${stamp()}.json`);
  try {
    fs.renameSync(file, target);
  } catch (err) {
    getLogger().warn({ code: (err as NodeJS.ErrnoException).code }, 'leftover workspace.json could not be renamed');
    return;
  }
  if (matches) getLogger().info('finished the interrupted workspace.json rename');
  else {
    getLogger().warn(
      'workspace.json was found but the database is already initialized; it was renamed to workspace.superseded-<timestamp>.json '
        + `and not loaded. To load it, run: ${IMPORT_COMMAND} <file>`,
    );
  }
}

/**
 * Boot-time storage bootstrap. Call after the schema check and before serving or running initAdminSettings():
 * admin settings migrate first, then the workspace is seeded, migrated from workspace.json, or left alone.
 */
export function bootstrapStorage(sql: Sql, opts: { dataDir?: string; initialWorkspace?: typeof createStarterWorkspace } = {}): Promise<{ outcome: BootstrapOutcome; renamedTo?: string }> {
  const correlationId = newCorrelationId();
  return runWithContext({ correlationId, user: null }, async () => {
    const dataDir = getDataDir(opts.dataDir);
    await migrateAdminSettingsFile(sql, dataDir);

    if (await isWorkspaceInitialized(sql)) {
      await handleLeftoverFile(sql, dataDir);
      return { outcome: 'already-initialized' as const };
    }

    const file = getWorkspaceFilePath(dataDir);
    const doc = readWorkspaceDocument(file);
    if (doc.status === 'unreadable') {
      const backups = listValidBackups(dataDir);
      const list = backups.length
        ? backups.map((b) => `backups/${b.filename} (${b.topics} topics)`).join(', ')
        : 'none found';
      throw new StartupRefusal(
        `workspace.json could not be read (${doc.reason}). The studio did not start and the file was not changed. `
          + `Restore a backup explicitly with: ${IMPORT_COMMAND} <DATA_DIR>/backups/<backup>. Newest valid backups: ${list}.`,
        { backups: backups.map((b) => b.filename), correlationId },
      );
    }

    let prepared: ReturnType<typeof prepareWorkspaceDocument> | null = null;
    if (doc.status === 'ok') {
      prepared = prepareWorkspaceDocument(doc.raw);
      if (!prepared.ok) {
        getLogger().error({ correlationId, problems: prepared.problems }, 'workspace migration refused: invalid document');
        throw new StartupRefusal(
          `workspace.json was not migrated because it is not valid: ${prepared.problems.join('; ')}. Nothing was changed; `
            + `fix the file or restore a backup with ${IMPORT_COMMAND} <backup>. Correlation id: ${correlationId}`,
          { problems: prepared.problems, correlationId },
        );
      }
    }

    let outcome: BootstrapOutcome;
    try {
      outcome = await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(${FIRST_START_LOCK})`;
        if (await isWorkspaceInitialized(tx)) return 'already-initialized' as const;
        const at = new Date().toISOString();
        if (doc.status === 'missing' || !prepared || !prepared.ok) {
          await replaceWorkspaceData(tx, stripView((opts.initialWorkspace ?? createStarterWorkspace)()));
          await tx`insert into studio.studio_meta (key, value) values ('workspace_initialized', ${tx.json({ source: 'seed', at })})`;
          return 'seeded' as const;
        }
        const counts = await replaceWorkspaceData(tx, prepared.data, { extras: prepared.extras, artifactSource: 'migrated' });
        const meta = { source: 'workspace.json', sha256: doc.sha256, bytes: doc.bytes, at, counts };
        await tx`insert into studio.studio_meta (key, value) values ('workspace_initialized', ${tx.json(meta)})`;
        return 'migrated' as const;
      });
    } catch (err) {
      if (err instanceof RecordWriteError) {
        getLogger().error({ correlationId, record: err.label }, 'workspace migration failed');
        throw new StartupRefusal(
          `workspace.json was not migrated: ${err.label} could not be stored. All changes were rolled back and the file was not changed. `
            + `Correlation id: ${correlationId}`,
          { label: err.label, correlationId },
        );
      }
      throw toStorageError(err);
    }

    if (outcome === 'migrated') {
      const target = resolveConfinedPath(dataDir, `workspace.migrated-${stamp()}.json`);
      try {
        fs.renameSync(file, target);
        getLogger().info({ correlationId }, 'workspace.json migrated to PostgreSQL and renamed');
        return { outcome, renamedTo: target };
      } catch (err) {
        // Not fatal: the next boot finds a matching leftover and finishes the rename.
        getLogger().warn({ correlationId, code: (err as NodeJS.ErrnoException).code }, 'workspace.json rename failed after migration');
      }
    }
    return { outcome };
  });
}
