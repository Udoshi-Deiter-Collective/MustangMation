import { z } from 'zod';
import type { BatchResponse, ChangeFeed, WorkspaceSnapshot } from '../types/storage';
import { SECTION_NAMES } from '../types/storage';

/**
 * Structural checks on what the sync engine receives. They guard shape only (item content is validated on the server
 * when it is written); a response that fails them is treated as a failed request, never as workspace data.
 */

const cursor = z.string().regex(/^\d{1,19}$/);
const versionMap = z.record(z.string(), z.number().int().nonnegative());
const present = z.custom<unknown>((value) => value !== undefined && value !== null, 'missing');
const itemKind = z.enum(['topic', 'pillar', 'run', 'section']);
const itemId = z.union([z.number().int(), z.enum(SECTION_NAMES)]);

const snapshotSchema = z.object({
  workspace: z.looseObject({
    topics: z.array(z.looseObject({ id: z.number().int() })),
    pillars: z.array(z.looseObject({ id: z.number().int() })),
    runs: z.record(z.string(), z.unknown()),
    ...Object.fromEntries(SECTION_NAMES.map((name) => [name, present])),
  }),
  versions: z.object({ topic: versionMap, pillar: versionMap, run: versionMap, section: versionMap }),
  cursor,
});

const feedSchema = z.object({
  cursor,
  hasMore: z.boolean(),
  changes: z.array(z.looseObject({
    kind: itemKind, id: itemId, version: z.number().int(), deleted: z.boolean(), value: z.unknown(),
  })),
});

const batchSchema = z.looseObject({
  results: z.array(z.union([
    z.looseObject({ status: z.literal('rejected'), kind: itemKind, id: itemId, error: z.string() }),
    z.looseObject({
      status: z.enum(['applied', 'unchanged', 'conflict']), kind: itemKind, id: itemId, version: z.number().int(),
      deleted: z.boolean(), value: z.unknown(), conflicts: z.array(z.looseObject({ field: z.string() })).optional(),
    }),
  ])),
});

export class InvalidSyncResponseError extends Error {
  constructor(what: string) {
    super(`The studio server sent an unreadable ${what}.`);
    this.name = 'InvalidSyncResponseError';
  }
}

function check<T>(schema: z.ZodType, value: unknown, what: string): T {
  if (!schema.safeParse(value).success) throw new InvalidSyncResponseError(what);
  // The original object is returned (not the parsed copy) so item values keep every field the server sent.
  return value as T;
}

export const parseSnapshot = (value: unknown): WorkspaceSnapshot => check<WorkspaceSnapshot>(snapshotSchema, value, 'workspace snapshot');
export const parseChangeFeed = (value: unknown): ChangeFeed => check<ChangeFeed>(feedSchema, value, 'change feed');
export const parseBatchResponse = (value: unknown): BatchResponse => check<BatchResponse>(batchSchema, value, 'save response');
