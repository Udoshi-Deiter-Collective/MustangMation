import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { PipelineWorkspaceState } from '../src/types/pipeline';
import type {
  CommitTopicImportResponse,
  TopicParseStreamEvent,
  TopicTemplateFormat,
} from '../src/types/topicImport';
import {
  addPillar,
  addTopic,
  MAX_PEARL_LENGTH,
  MAX_PILLARS,
  MAX_TITLE_LENGTH,
  MAX_TOPICS,
  normalizeTopicPriorities,
  restorePillar,
} from '../src/utils/taxonomy';
import { getSql, type Sql } from './db/pool';
import { toStorageError } from './db/errors';
import { commitWorkspaceEdit, readSnapshot, reserveIds } from './db/workspaceRepository';
import { idempotent } from './idempotency';
import { formatApiError } from './pipelineService';
import { hasPrototypeKey } from './requestLimits';
import {
  assertAllowedTopicUploadExtension,
  MAX_TOPIC_UPLOAD_BYTES,
} from './topicImportExtractor';
import { parseTopicDocument } from './topicImportParser';

const TEMPLATE_FILES: Record<
  TopicTemplateFormat,
  { filename: string; contentType: string }
> = {
  doc: {
    filename: 'mustangmation-topics-template.doc',
    contentType: 'application/msword',
  },
  xls: {
    filename: 'mustangmation-topics-template.xls',
    contentType: 'application/vnd.ms-excel',
  },
  md: {
    filename: 'mustangmation-topics-template.md',
    contentType: 'text/markdown; charset=utf-8',
  },
};

const MAX_COMMIT_ITEMS = 500;
const CONSUMED_BODY_MESSAGE =
  'The upload body was already read by the server. Send the file as a raw binary body, not JSON.';

const commitItemSchema = z.strictObject({
  pillarName: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  learningPearl: z.string().trim().min(1).max(MAX_PEARL_LENGTH),
});

const commitBodySchema = z.strictObject({
  placement: z.enum(['top', 'bottom']).default('top'),
  items: z.array(commitItemSchema).min(1).max(MAX_COMMIT_ITEMS),
});

function isBodyConsumed(req: Request): boolean {
  return req.readableEnded || (req as Request & { _body?: boolean })._body === true;
}

function sanitizeDisplayFilename(raw: string): string {
  const base = path.basename(raw.trim().replace(/[\r\n\0]/g, ''));
  return base.slice(0, 180) || 'topics';
}

function readRawUploadBuffer(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    if (isBodyConsumed(req)) {
      fail(Object.assign(new Error(CONSUMED_BODY_MESSAGE), { statusCode: 400 }));
      return;
    }

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        const maxMb = Math.round(maxBytes / (1024 * 1024));
        fail(
          Object.assign(new Error(`File exceeds the ${maxMb} MB upload limit.`), {
            statusCode: 413,
          }),
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks, total));
      }
    });

    req.on('aborted', () => {
      fail(Object.assign(new Error('Upload was cancelled.'), { statusCode: 499 }));
    });

    req.on('error', (err) => fail(err));
  });
}

function writeNdjsonEvent(res: Response, event: TopicParseStreamEvent): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`${JSON.stringify(event)}\n`);
  const flushable = res as Response & { flush?: () => void };
  flushable.flush?.();
}

export interface TopicImportRouteDeps {
  sql?: () => Sql;
  parseTopicDocument?: typeof parseTopicDocument;
  templatesDir?: string;
}

export function registerTopicImportRoutes(app: Express, deps: TopicImportRouteDeps = {}): void {
  const getDb = deps.sql ?? getSql;
  const parseDoc = deps.parseTopicDocument ?? parseTopicDocument;
  const templatesDir =
    deps.templatesDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'templates');

  // GET /api/topics/import/templates/:format — download empty .doc, .xls, or .md template
  app.get('/api/topics/import/templates/:format', (req, res) => {
    const rawFormat = String(req.params.format ?? '').toLowerCase();
    if (rawFormat !== 'doc' && rawFormat !== 'xls' && rawFormat !== 'md') {
      res.status(404).json({ error: 'Template format not found. Use doc, xls, or md.' });
      return;
    }
    const spec = TEMPLATE_FILES[rawFormat];
    const filePath = path.join(templatesDir, spec.filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Template file is not installed on this server.' });
      return;
    }
    res.setHeader('Content-Type', spec.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${spec.filename}"`);
    res.sendFile(filePath);
  });

  // POST /api/topics/import/parse?filename=... — raw binary upload with streaming NDJSON AI parse progress
  app.post('/api/topics/import/parse', async (req, res) => {
    const rawFilename = typeof req.query.filename === 'string' ? req.query.filename : '';
    const filename = sanitizeDisplayFilename(rawFilename);
    try {
      assertAllowedTopicUploadExtension(filename);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
      return;
    }

    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_TOPIC_UPLOAD_BYTES) {
      const maxMb = Math.round(MAX_TOPIC_UPLOAD_BYTES / (1024 * 1024));
      res.status(413).json({ error: `File exceeds the ${maxMb} MB upload limit.` });
      return;
    }

    let buffer: Buffer;
    try {
      buffer = await readRawUploadBuffer(req, MAX_TOPIC_UPLOAD_BYTES);
    } catch (err) {
      if (!res.headersSent) {
        const { status, ...body } = formatApiError(err);
        res.status(status).json(body);
      }
      return;
    }

    if (buffer.length === 0) {
      res.status(400).json({ error: 'Uploaded file is empty.' });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    // Switch to streaming NDJSON progress updates as soon as the upload finishes.
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    try {
      const snapshot = await readSnapshot(getDb());
      const result = await parseDoc({
        buffer,
        filename,
        existingPillars: snapshot.workspace.pillars,
        existingTopics: snapshot.workspace.topics,
        signal: controller.signal,
        onProgress: (event) => writeNdjsonEvent(res, event),
      });
      writeNdjsonEvent(res, { type: 'result', data: result });
    } catch (err) {
      if (!controller.signal.aborted) {
        const { error, category, retryable, correlationId } = formatApiError(err);
        writeNdjsonEvent(res, {
          type: 'error',
          error,
          ...(category ? { category } : {}),
          ...(retryable !== undefined ? { retryable } : {}),
          correlationId,
        });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // POST /api/topics/import/commit — atomically create new pillars & topics in the user's workspace
  app.post('/api/topics/import/commit', idempotent('topics.import.commit'), async (req, res) => {
    try {
      if (hasPrototypeKey(req.body)) {
        res.status(400).json({ error: 'The request body contains a disallowed field name.' });
        return;
      }
      const parsed = commitBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
        res.status(400).json({
          error: `Invalid import payload: ${where}${issue?.message ?? 'check your pillar, title, and pearl fields.'}`,
        });
        return;
      }

      const { placement, items } = parsed.data;
      const sql = getDb();
      const before = await readSnapshot(sql);

      if (before.workspace.topics.length + items.length > MAX_TOPICS) {
        res.status(400).json({
          error: `Importing ${items.length} topics would exceed the workspace limit of ${MAX_TOPICS} topics.`,
        });
        return;
      }

      // Determine which pillar names match existing pillars vs need new pillars.
      const existingByLower = new Map(
        before.workspace.pillars.map((p) => [p.name.trim().toLowerCase(), p]),
      );
      const uniqueNewPillarNames: string[] = [];
      const seenNewPillarKeys = new Set<string>();
      for (const item of items) {
        const key = item.pillarName.toLowerCase();
        if (!existingByLower.has(key) && !seenNewPillarKeys.has(key)) {
          seenNewPillarKeys.add(key);
          uniqueNewPillarNames.push(item.pillarName);
        }
      }

      if (before.workspace.pillars.length + uniqueNewPillarNames.length > MAX_PILLARS) {
        res.status(400).json({
          error: `Creating ${uniqueNewPillarNames.length} new pillars would exceed the workspace limit of ${MAX_PILLARS} pillars.`,
        });
        return;
      }

      const newPillarIds = await reserveIds(sql, 'pillar', uniqueNewPillarNames.length);
      const newTopicIds = await reserveIds(sql, 'topic', items.length);

      let working: PipelineWorkspaceState = {
        ...before.workspace,
        activeTopicId: before.workspace.topics[0]?.id ?? 1,
        activeStage: 1,
      };

      const createdPillars: CommitTopicImportResponse['createdPillars'] = [];
      const matchedPillarsMap = new Map<number, { id: number; code: string; name: string }>();
      const pillarIdByLower = new Map<string, number>();

      // Re-index existing pillars (and restore archived ones that receive newly imported topics)
      for (const item of items) {
        const key = item.pillarName.toLowerCase();
        const existing = existingByLower.get(key);
        if (!existing || pillarIdByLower.has(key)) continue;
        if (existing.archived) {
          const restored = restorePillar(working, existing.id, { restoreTopics: false });
          if (restored.ok) working = restored.workspace;
        }
        pillarIdByLower.set(key, existing.id);
        matchedPillarsMap.set(existing.id, {
          id: existing.id,
          code: existing.code,
          name: existing.name,
        });
      }

      for (let i = 0; i < uniqueNewPillarNames.length; i += 1) {
        const name = uniqueNewPillarNames[i];
        const added = addPillar(working, { name, id: newPillarIds[i] });
        if (!added.ok) {
          res.status(400).json({ error: added.error });
          return;
        }
        working = added.workspace;
        pillarIdByLower.set(name.toLowerCase(), added.pillar.id);
        createdPillars.push({
          id: added.pillar.id,
          code: added.pillar.code,
          name: added.pillar.name,
        });
      }

      const createdTopics: CommitTopicImportResponse['createdTopics'] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const pillarId = pillarIdByLower.get(item.pillarName.toLowerCase());
        if (pillarId === undefined) {
          res.status(400).json({ error: `Could not resolve pillar "${item.pillarName}".` });
          return;
        }
        const added = addTopic(working, {
          pillarId,
          title: item.title,
          learningPearl: item.learningPearl,
          id: newTopicIds[i],
          placement: 'bottom',
        });
        if (!added.ok) {
          res.status(400).json({ error: added.error });
          return;
        }
        working = added.workspace;
        createdTopics.push({
          id: added.topic.id,
          topicCode: added.topic.topicCode,
          pillarId: added.topic.pillarId,
          title: added.topic.title,
        });
      }

      // Preserve document order when inserting at the top of the production queue.
      if (placement === 'top' && createdTopics.length > 0) {
        const rankById = new Map<number, number>(
          createdTopics.map((topic, idx) => [topic.id, -createdTopics.length + idx]),
        );
        working = {
          ...working,
          topics: normalizeTopicPriorities(
            working.topics.map((t) =>
              rankById.has(t.id) ? { ...t, priority: rankById.get(t.id)! } : t,
            ),
          ),
        };
      }

      const { activeTopicId: _t, activeStage: _s, ...nextWorkspaceData } = working;
      await commitWorkspaceEdit(sql, before, nextWorkspaceData);

      const response: CommitTopicImportResponse = {
        createdPillars,
        matchedPillars: Array.from(matchedPillarsMap.values()),
        createdTopics,
        firstTopicId: createdTopics[0]?.id,
      };
      res.json(response);
    } catch (err) {
      const { status, ...body } = formatApiError(toStorageError(err));
      res.status(status).json(body);
    }
  });
}
