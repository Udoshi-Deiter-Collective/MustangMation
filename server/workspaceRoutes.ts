import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { PipelineStage } from '../src/types/pipeline';
import { SECTION_NAMES, type ImportResponse, type ItemKind, type ItemWrite, type SectionName } from '../src/types/storage';
import { principalToActor, recordAudit, recordAuditBestEffort } from './auth/audit';
import { limiterClientKey } from './auth/clientKey';
import { getPrincipal } from './auth/context';
import { ConflictError, RejectedWriteError, conflictMessage } from './db/conflicts';
import { toStorageError } from './db/errors';
import { getSql } from './db/pool';
import { exportWorkspace, serializeWorkspaceExport } from './db/workspaceExport';
import { importWorkspaceDocument } from './db/workspaceImport';
import { applyWriteBatch, listChangesSince, readSnapshot, reserveId } from './db/workspaceRepository';
import { idempotent } from './idempotency';
import { hasPrototypeKey } from './requestLimits';
import { RUN_STAGE_KEYS, UNSAFE_FIELD_KEYS, isUnsafeFieldName } from '../src/utils/itemFields';
import { formatApiError } from './pipelineService';
import { getCorrelationId } from './requestContext';
import { getDataDir } from './storage';

const MAX_WRITES = 500;
const MAX_ID = 2 ** 31 - 1;
const ITEM_KINDS = ['topic', 'pillar', 'run', 'section'] as const;

const numericId = z.number().int().min(0).max(MAX_ID);
const itemId = z.union([numericId, z.enum(SECTION_NAMES)]);
/** A created item's keys become its field names, so they follow the same rule (top level and run stages). */
function unsafeValueKey(value: Record<string, unknown>): string | null {
  for (const [key, entry] of Object.entries(value)) {
    if (UNSAFE_FIELD_KEYS.has(key)) return key;
    if ((RUN_STAGE_KEYS as readonly string[]).includes(key) && entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const sub = Object.keys(entry).find((name) => UNSAFE_FIELD_KEYS.has(name));
      if (sub) return `${key}.${sub}`;
    }
  }
  return null;
}

// "__proto__", "constructor" and "prototype" would reach Object.prototype when merged (SEC-02-02).
const fieldName = z.string().min(1).max(300)
  .refine((field) => !isUnsafeFieldName(field), { error: (issue) => `The field name "${String(issue.input)}" is not allowed.` });
const fieldChange = z.strictObject({
  field: fieldName,
  base: z.unknown().optional(),
  next: z.unknown().optional(),
  after: z.union([z.string().max(300), z.null()]).optional(),
});
const fieldExpectation = z.strictObject({ field: fieldName, base: z.unknown().optional() });
const changes = z.array(fieldChange).max(500, 'An item write can contain at most 500 field changes.');
const expectations = z.array(fieldExpectation).max(50, 'An item write can contain at most 50 expectations.');
const baseVersion = z.number().int().min(0).max(MAX_ID);

const writeSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'), kind: z.enum(['topic', 'pillar', 'run']), id: numericId,
    value: z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
      const unsafe = unsafeValueKey(value);
      if (unsafe) ctx.addIssue({ code: 'custom', message: `The field name "${unsafe}" is not allowed.` });
    }),
    placement: z.enum(['start', 'end']).optional(),
  }),
  z.strictObject({
    op: z.literal('update'), kind: z.enum(ITEM_KINDS), id: itemId, baseVersion,
    changes, expect: expectations.optional(),
  }).superRefine((w, ctx) => {
    if ((w.kind === 'section') !== (typeof w.id === 'string')) {
      ctx.addIssue({ code: 'custom', path: ['id'], message: 'Section writes need a section name; other items need a numeric id.' });
    }
  }),
  z.strictObject({ op: z.literal('delete'), kind: z.enum(['topic', 'pillar', 'run']), id: numericId, baseVersion }),
]);

const batchSchema = z.strictObject({
  writes: z.array(writeSchema).max(MAX_WRITES, `A batch can contain at most ${MAX_WRITES} writes.`),
});
const patchSchema = z.strictObject({ baseVersion, changes, expect: expectations.optional() });
const idsSchema = z.strictObject({ kind: z.enum(['topic', 'pillar']) });

function invalid(error: z.ZodError): Error {
  const issues = error.issues.slice(0, 3).map((issue) => {
    const where = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return `${where}${issue.message}`;
  });
  return Object.assign(new Error(`The change request is not valid: ${issues.join('; ')}`), { statusCode: 400 });
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  // Zod silently drops an own "__proto__" key, so it is refused on the raw body before parsing (SEC-02-02).
  if (hasPrototypeKey(body)) {
    throw Object.assign(new Error('The change request is not valid: the field name "__proto__" is not allowed.'), { statusCode: 400 });
  }
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw invalid(parsed.error);
  return parsed.data;
}

function fail(res: Response, err: unknown): void {
  const { status, ...body } = formatApiError(toStorageError(err));
  res.status(status).json(body);
}

function parseStage(raw: unknown): PipelineStage | null {
  if (raw === 'home' || raw === 'calendar' || raw === 'catalogue' || raw === 'analytics' || raw === 'playbook') return raw;
  if (typeof raw === 'string' && /^[1-5]$/.test(raw)) return Number(raw) as PipelineStage;
  return null;
}

function patchTarget(req: Request): { kind: ItemKind; id: number | SectionName } {
  const { kind, id } = req.params;
  if (!(ITEM_KINDS as readonly string[]).includes(kind)) {
    throw Object.assign(new Error('Unknown item kind.'), { statusCode: 400 });
  }
  if (kind === 'section') {
    if (!(SECTION_NAMES as readonly string[]).includes(id)) {
      throw Object.assign(new Error('Unknown workspace section.'), { statusCode: 400 });
    }
    return { kind: 'section', id: id as SectionName };
  }
  if (!/^\d{1,9}$/.test(id)) throw Object.assign(new Error('The item id must be a number.'), { statusCode: 400 });
  return { kind: kind as ItemKind, id: Number(id) };
}

export function registerWorkspaceRoutes(app: Express, opts: { dataDir?: string } = {}): void {
  const dataDir = (): string => opts.dataDir ?? getDataDir();

  app.get('/api/workspace', async (_req, res) => {
    try {
      res.json(await readSnapshot(getSql()));
    } catch (err) {
      fail(res, err);
    }
  });

  // Older browser tabs still PUT the whole document; refusing it is what stops them overwriting per-item edits.
  app.put('/api/workspace', (_req, res) => {
    res.status(410).json({
      error: 'This studio version saves changes item by item. Reload the page to continue.',
      correlationId: getCorrelationId(),
    });
  });

  app.get('/api/workspace/changes', async (req, res) => {
    try {
      const since = typeof req.query.since === 'string' ? req.query.since : '';
      res.json(await listChangesSince(getSql(), since));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/workspace/batch', idempotent('workspace.batch'), async (req, res) => {
    try {
      const { writes } = parseBody(batchSchema, req.body);
      const result = await applyWriteBatch(getSql(), writes as ItemWrite[]);
      res.json({ ...result, correlationId: getCorrelationId() });
    } catch (err) {
      fail(res, err);
    }
  });

  app.patch('/api/workspace/items/:kind/:id', idempotent('workspace.patch'), async (req, res) => {
    try {
      const target = patchTarget(req);
      const body = parseBody(patchSchema, req.body);
      const write = { op: 'update', ...target, ...body } as ItemWrite;
      const [result] = (await applyWriteBatch(getSql(), [write])).results;
      if (result.status === 'conflict') {
        const refs = result.conflicts.map((c) => ({ kind: result.kind, id: result.id, field: c.field }));
        throw new ConflictError(conflictMessage(refs), { conflicts: refs });
      }
      if (result.status === 'rejected') {
        throw new RejectedWriteError(result.error, { kind: result.kind, id: result.id, problems: [result.error] });
      }
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/workspace/ids', idempotent('workspace.ids'), async (req, res) => {
    try {
      const { kind } = parseBody(idsSchema, req.body);
      res.json(await reserveId(getSql(), kind));
    } catch (err) {
      fail(res, err);
    }
  });

  app.get('/api/workspace/export', async (req, res) => {
    try {
      const rawTopic = req.query.activeTopicId;
      const activeTopicId = typeof rawTopic === 'string' && /^\d{1,9}$/.test(rawTopic) ? Number(rawTopic) : null;
      const doc = await exportWorkspace(getSql(), { activeTopicId, activeStage: parseStage(req.query.activeStage) });
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="mustangmation-workspace-${stamp}.json"`);
      res.send(serializeWorkspaceExport(doc));
      // Best effort and after the document is built: an audit outage never blocks a download.
      await recordAuditBestEffort({
        action: 'workspace.exported', outcome: 'success', actor: principalToActor(getPrincipal(res)), method: 'session',
        target: { type: 'workspace', label: 'Workspace' }, clientAddress: limiterClientKey(req.ip),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/workspace/import', idempotent('workspace.import', {
    // The snapshot can exceed the replay cap, so only the small part is stored and the snapshot is re-read on replay.
    compact: (body) => ({ preImportBackup: (body as { preImportBackup?: string }).preImportBackup ?? '' }),
    expand: async (stored) => ({ snapshot: await readSnapshot(getSql()), preImportBackup: (stored as { preImportBackup: string }).preImportBackup }),
  }), async (req, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { confirm?: unknown; workspace?: unknown };
      if (body.confirm !== 'replace-all') {
        res.status(428).json({
          error: "Import replaces every topic, pillar, run and section in your workspace. Send confirm: 'replace-all' to proceed.",
          correlationId: getCorrelationId(),
        });
        return;
      }
      const sql = getSql();
      const actor = principalToActor(getPrincipal(res));
      const clientAddress = limiterClientKey(req.ip);
      let imported;
      try {
        imported = await importWorkspaceDocument(sql, dataDir(), body.workspace, {
          source: 'import',
          // Counts only, never workspace content.
          onCommit: (tx, counts) => recordAudit(tx, {
            action: 'workspace.imported', outcome: 'success', actor, method: 'session', clientAddress,
            target: { type: 'workspace', label: 'Workspace' },
            details: { topics: counts.topics, pillars: counts.pillars, runs: counts.runs },
          }),
        });
      } catch (err) {
        await recordAuditBestEffort({
          action: 'workspace.imported', outcome: 'failure', actor, method: 'session', clientAddress,
          target: { type: 'workspace', label: 'Workspace' },
        });
        throw err;
      }
      const { preImportBackup } = imported;
      const response: ImportResponse = { snapshot: await readSnapshot(sql), preImportBackup: preImportBackup ?? '' };
      res.json(response);
    } catch (err) {
      fail(res, err);
    }
  });
}
