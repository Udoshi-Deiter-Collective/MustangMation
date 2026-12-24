import { LEGACY_WORKSPACE_ID, workspaceId } from './workspaceScope';
import type { MasterRenderResult } from '../../src/types/media';
import type { ClaimAcknowledgement, GroundingSource, ProductionRun, PublishReceipt, ResearchCitation, ResearchGrounding } from '../../src/types/pipeline';
import {
  SECTION_NAMES, type BatchResponse, type ChangeFeed, type FieldExpectation, type IdReservation, type ItemChange, type ItemId,
  type ItemKind, type ItemVersions, type ItemWrite, type ItemWriteResult, type SectionName, type WorkspaceData,
  type WorkspaceSnapshot,
} from '../../src/types/storage';
import { describeItem } from '../../src/utils/itemFields';
import { mergeItem } from '../../src/utils/itemMerge';
import { formatTopicCode } from '../../src/utils/taxonomy';
import { diffWorkspace } from '../../src/utils/workspaceDiff';
import { MAX_CLAIM_ACKNOWLEDGEMENTS, parseItemValue } from '../../src/utils/workspaceSchema';
import { assertSafeFilename, assertSafeTopicCode } from '../storage';
import { ConflictError, RejectedWriteError, conflictMessage } from './conflicts';
import { toStorageError } from './errors';
import { type Sql, type TxSql, withWriterLock } from './pool';
import { assembleRun, json, loadRunChildren, splitRunForStorage, upsertReceipts, writeRunChildren } from './runRows';

type Db = Sql | TxSql;

const MAX_BIGINT = 9223372036854775807n;

export interface StoredItem { kind: ItemKind; id: ItemId; value: unknown | null; version: number; deleted: boolean }

export async function currentCursor(db: Db): Promise<string> {
  const [row] = await db<{ cursor: string }[]>`select greatest(
    coalesce((select max(change_seq) from studio.topics where workspace_id = ${workspaceId()}), 0),
    coalesce((select max(change_seq) from studio.pillars where workspace_id = ${workspaceId()}), 0),
    coalesce((select max(change_seq) from studio.runs where workspace_id = ${workspaceId()}), 0),
    coalesce((select max(change_seq) from studio.workspace_sections where workspace_id = ${workspaceId()}), 0))::text as cursor`;
  return row.cursor;
}

export async function isWorkspaceInitialized(db: Db): Promise<boolean> {
  const rows = workspaceId() === LEGACY_WORKSPACE_ID
    ? await db`select 1 from studio.studio_meta where key = 'workspace_initialized'`
    : await db`select 1 from studio.account_workspaces where workspace_id = ${workspaceId()} and initialized`;
  return rows.length > 0;
}

export async function readItem(
  db: Db, kind: ItemKind, id: ItemId, opts: { forUpdate?: boolean } = {},
): Promise<StoredItem | null> {
  const lock = opts.forUpdate ? db`for update` : db``;
  if (kind === 'section') {
    const rows = await db<{ value: unknown; version: number }[]>`select value, version from studio.workspace_sections where workspace_id = ${workspaceId()} and name = ${String(id)} ${lock}`;
    return rows[0] ? { kind, id, value: rows[0].value, version: rows[0].version, deleted: false } : null;
  }
  const numeric = Number(id);
  let rows: { value: unknown; version: number; deleted: boolean }[];
  if (kind === 'topic') {
    rows = await db`select value, version, deleted_at is not null as deleted from studio.topics where workspace_id = ${workspaceId()} and id = ${numeric} ${lock}`;
  } else if (kind === 'pillar') {
    rows = await db`select value, version, deleted_at is not null as deleted from studio.pillars where workspace_id = ${workspaceId()} and id = ${numeric} ${lock}`;
  } else {
    rows = await db`select value, version, deleted_at is not null as deleted from studio.runs where workspace_id = ${workspaceId()} and topic_id = ${numeric} ${lock}`;
  }
  const row = rows[0];
  if (!row) return null;
  if (row.deleted) return { kind, id, value: null, version: row.version, deleted: true };
  if (kind === 'run') {
    const children = (await loadRunChildren(db, [numeric])).get(numeric) ?? { telemetry: [], feedbackActions: [], receipts: [] };
    return { kind, id, value: assembleRun(row.value, children), version: row.version, deleted: false };
  }
  return { kind, id, value: row.value, version: row.version, deleted: false };
}

/**
 * Reads the whole workspace inside the caller's transaction. Consistent only when the caller made it so: either a
 * REPEATABLE READ transaction (readSnapshot) or one that holds WRITER_LOCK, which every change-feed writer takes.
 */
export async function readSnapshotIn(tx: TxSql): Promise<WorkspaceSnapshot> {
  const pillars = await tx<{ id: number; value: unknown; version: number }[]>`select id, value, version from studio.pillars where workspace_id = ${workspaceId()} and deleted_at is null order by position, id`;
  const topics = await tx<{ id: number; value: unknown; version: number }[]>`select id, value, version from studio.topics where workspace_id = ${workspaceId()} and deleted_at is null order by position, id`;
  const runRows = await tx<{ topic_id: number; value: unknown; version: number }[]>`select topic_id, value, version from studio.runs where workspace_id = ${workspaceId()} and deleted_at is null order by topic_id`;
  const children = await loadRunChildren(tx, 'all');
  const sections = await tx<{ name: SectionName; value: unknown; version: number }[]>`select name, value, version from studio.workspace_sections where workspace_id = ${workspaceId()}`;
  if (SECTION_NAMES.some((n) => !sections.some((s) => s.name === n))) {
    throw Object.assign(new Error('The studio workspace has not been initialized yet.'), { statusCode: 503 });
  }
  const versions: ItemVersions = { topic: {}, pillar: {}, run: {}, section: {} };
  const runs: Record<number, unknown> = {};
  for (const p of pillars) versions.pillar[p.id] = p.version;
  for (const t of topics) versions.topic[t.id] = t.version;
  for (const r of runRows) {
    versions.run[r.topic_id] = r.version;
    runs[r.topic_id] = assembleRun(r.value, children.get(r.topic_id) ?? { telemetry: [], feedbackActions: [], receipts: [] });
  }
  const data: Record<string, unknown> = {
    pillars: pillars.map((p) => p.value), topics: topics.map((t) => t.value), runs,
  };
  for (const s of sections) {
    data[s.name] = s.value;
    versions.section[s.name] = s.version;
  }
  return { workspace: data as unknown as WorkspaceData, versions, cursor: await currentCursor(tx) };
}

export async function readSnapshot(sql: Sql): Promise<WorkspaceSnapshot> {
  try {
    return await sql.begin('isolation level repeatable read read only', (tx) => readSnapshotIn(tx));
  } catch (err) {
    throw toStorageError(err);
  }
}

class AtomicAbort extends Error {
  constructor(readonly results: ItemWriteResult[]) {
    super('atomic batch aborted');
  }
}

async function nextSeq(tx: TxSql): Promise<string> {
  const [row] = await tx<{ seq: string }[]>`select nextval('studio.change_seq')::text as seq`;
  return row.seq;
}

async function persistItem(
  tx: TxSql, write: ItemWrite, kind: ItemKind, id: ItemId, value: unknown | null, deleted: boolean, placement: 'start' | 'end',
): Promise<number> {
  const seq = await nextSeq(tx);
  const numeric = Number(id);
  if (kind === 'section') {
    const [row] = await tx<{ version: number }[]>`insert into studio.workspace_sections (workspace_id, name, value, change_seq)
      values (${workspaceId()}, ${String(id)}, ${json(tx, value)}, ${seq})
      on conflict (workspace_id, name) do update set value = excluded.value, version = studio.workspace_sections.version + 1,
        change_seq = excluded.change_seq, updated_at = now() returning version`;
    return row.version;
  }
  if (kind === 'run') {
    if (deleted) {
      const [row] = await tx<{ version: number }[]>`update studio.runs set deleted_at = now(), version = version + 1, change_seq = ${seq}, updated_at = now()
        where workspace_id = ${workspaceId()} and topic_id = ${numeric} returning version`;
      return row.version;
    }
    const split = splitRunForStorage(value as Record<string, unknown>);
    const [row] = await tx<{ version: number }[]>`insert into studio.runs (workspace_id, topic_id, value, change_seq)
      values (${workspaceId()}, ${numeric}, ${json(tx, split.value)}, ${seq})
      on conflict (workspace_id, topic_id) do update set value = excluded.value, version = studio.runs.version + 1,
        change_seq = excluded.change_seq, updated_at = now(), deleted_at = null returning version`;
    await writeRunChildren(tx, numeric, split.telemetry, split.feedbackActions);
    return row.version;
  }
  const table = kind === 'topic' ? tx`studio.topics` : tx`studio.pillars`;
  if (deleted) {
    const [row] = await tx<{ version: number }[]>`update ${table} set deleted_at = now(), version = version + 1, change_seq = ${seq}, updated_at = now()
      where workspace_id = ${workspaceId()} and id = ${numeric} returning version`;
    return row.version;
  }
  const bound = placement === 'start'
    ? (await tx<{ p: number }[]>`select coalesce(min(position), 0) - 1 as p from ${table} where workspace_id = ${workspaceId()}`)[0].p
    : (await tx<{ p: number }[]>`select coalesce(max(position), -1) + 1 as p from ${table} where workspace_id = ${workspaceId()}`)[0].p;
  const [row] = await tx<{ version: number }[]>`insert into ${table} (workspace_id, id, position, value, change_seq)
    values (${workspaceId()}, ${numeric}, ${bound}, ${json(tx, value)}, ${seq})
    on conflict (workspace_id, id) do update set value = excluded.value, version = ${table}.version + 1,
      change_seq = excluded.change_seq, updated_at = now(), deleted_at = null,
      position = case when ${table}.deleted_at is not null then excluded.position else ${table}.position end
    returning version`;
  void write;
  return row.version;
}

export interface WriteBatchOptions {
  atomic?: boolean;
  /**
   * Runs on the batch's transaction after every write, so a dependent row (an approval) commits or rolls back with
   * the batch. Skipped when an atomic batch aborts.
   */
  onCommit?: (tx: TxSql, results: ItemWriteResult[]) => Promise<void>;
}

export async function applyWriteBatch(sql: Sql, writes: ItemWrite[], opts: WriteBatchOptions = {}): Promise<BatchResponse> {
  try {
    const results = await sql.begin(async (tx) => {
      await withWriterLock(tx);
      const out: ItemWriteResult[] = [];
      for (const write of writes) {
        const { kind, id } = write;
        const current = await readItem(tx, kind, id, { forUpdate: true });
        const state = current && { value: current.value, version: current.version, deleted: current.deleted };
        const outcome = mergeItem(kind, id, state, write);
        if (outcome.status === 'rejected') {
          out.push({ status: 'rejected', kind, id, error: outcome.error });
        } else if (outcome.status === 'conflict') {
          out.push({
            status: 'conflict', kind, id, version: current?.version ?? 0, deleted: current?.deleted ?? true,
            value: current?.value ?? null, conflicts: outcome.conflicts,
          });
        } else if (outcome.status === 'unchanged') {
          out.push({ status: 'unchanged', kind, id, version: current?.version ?? 0, deleted: current?.deleted ?? true, value: current?.value ?? null });
        } else if (outcome.deleted) {
          if (kind === 'topic' || kind === 'pillar') {
            const table = kind === 'topic' ? tx`studio.topics` : tx`studio.pillars`;
            const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from ${table} where workspace_id = ${workspaceId()} and deleted_at is null and id <> ${Number(id)}`;
            if (n === 0) {
              out.push({ status: 'rejected', kind, id, error: kind === 'topic' ? 'At least one topic must remain.' : 'At least one pillar must remain.' });
              continue;
            }
          }
          const version = await persistItem(tx, write, kind, id, null, true, 'end');
          out.push({ status: 'applied', kind, id, version, deleted: true, value: null });
        } else {
          const parsed = parseItemValue(kind, id, outcome.value);
          if (!parsed.ok) {
            out.push({ status: 'rejected', kind, id, error: `${describeItem(kind, id)} was not saved: ${parsed.problems.join('; ')}` });
            continue;
          }
          const placement = write.op === 'create' ? (write.placement ?? 'end') : 'end';
          // Persist what the schema accepted, never the pre-validation object: Zod reads inherited properties, but
          // only own properties reach jsonb, so the two can differ (SEC-02-02).
          const version = await persistItem(tx, write, kind, id, parsed.value, false, placement);
          const stored = kind === 'run' ? (await readItem(tx, kind, id))?.value ?? null : parsed.value;
          out.push({ status: 'applied', kind, id, version, deleted: false, value: stored });
        }
      }
      if (opts.atomic && out.some((r) => r.status === 'conflict' || r.status === 'rejected')) throw new AtomicAbort(out);
      await opts.onCommit?.(tx, out);
      return out;
    });
    return { results, cursor: await currentCursor(sql) };
  } catch (err) {
    if (err instanceof AtomicAbort) return { results: err.results, cursor: await currentCursor(sql) };
    throw toStorageError(err);
  }
}

export async function listChangesSince(sql: Sql, since: string, limit = 500): Promise<ChangeFeed> {
  // Above the bigint range the ::bigint cast would fail with 22003 (a 500); an out-of-range cursor is a bad request.
  if (!/^\d{1,19}$/.test(since) || BigInt(since) > MAX_BIGINT) throw Object.assign(new Error('Invalid change cursor.'), { statusCode: 400 });
  try {
    const rows = await sql<{ kind: ItemKind; id: string; version: number; deleted: boolean; value: unknown; seq: string }[]>`
      select * from (
        select 'topic' as kind, id::text as id, version, deleted_at is not null as deleted, value, change_seq as seq
          from studio.topics where workspace_id = ${workspaceId()} and change_seq > ${since}::bigint
        union all
        select 'pillar', id::text, version, deleted_at is not null, value, change_seq
          from studio.pillars where workspace_id = ${workspaceId()} and change_seq > ${since}::bigint
        union all
        select 'run', topic_id::text, version, deleted_at is not null, value, change_seq
          from studio.runs where workspace_id = ${workspaceId()} and change_seq > ${since}::bigint
        union all
        select 'section', name, version, false, value, change_seq
          from studio.workspace_sections where workspace_id = ${workspaceId()} and change_seq > ${since}::bigint
      ) feed order by seq limit ${limit + 1}`;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const runIds = page.filter((r) => r.kind === 'run' && !r.deleted).map((r) => Number(r.id));
    const children = await loadRunChildren(sql, runIds);
    const changes: ItemChange[] = page.map((r) => {
      const id: ItemId = r.kind === 'section' ? (r.id as SectionName) : Number(r.id);
      let value: unknown | null = r.deleted ? null : r.value;
      if (r.kind === 'run' && !r.deleted) {
        value = assembleRun(r.value, children.get(Number(r.id)) ?? { telemetry: [], feedbackActions: [], receipts: [] });
      }
      return { kind: r.kind, id, version: r.version, deleted: r.deleted, value };
    });
    return { cursor: page.length > 0 ? String(page[page.length - 1].seq) : since, changes, hasMore };
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function reserveId(sql: Sql, kind: 'topic' | 'pillar'): Promise<IdReservation> {
  const [id] = await reserveIds(sql, kind, 1);
  return kind === 'topic' ? { kind, id, topicCode: formatTopicCode(id) } : { kind, id };
}

/** Atomically reserves `count` consecutive unique ids for topics or pillars in the active workspace. */
export async function reserveIds(sql: Sql, kind: 'topic' | 'pillar', count: number): Promise<number[]> {
  if (!Number.isInteger(count) || count < 0 || count > 1000) {
    throw Object.assign(new Error('Invalid id reservation count.'), { statusCode: 400 });
  }
  if (count === 0) return [];
  try {
    return await sql.begin(async (tx) => {
      await withWriterLock(tx);
      const [row] = kind === 'topic'
        ? await tx<{ next: number }[]>`select greatest(${workspaceId() === LEGACY_WORKSPACE_ID ? 144 : 0},
            coalesce((select max(id) from studio.topics where workspace_id = ${workspaceId()}), 0),
            coalesce((select max(topic_id) from studio.runs where workspace_id = ${workspaceId()}), 0),
            coalesce((select last_id from studio.id_reservations where workspace_id = ${workspaceId()} and kind = 'topic'), 0)) + 1 as next`
        : await tx<{ next: number }[]>`select greatest(0,
            coalesce((select max(id) from studio.pillars where workspace_id = ${workspaceId()}), 0),
            coalesce((select last_id from studio.id_reservations where workspace_id = ${workspaceId()} and kind = 'pillar'), 0)) + 1 as next`;
      const start = Number(row.next);
      const last = start + count - 1;
      await tx`insert into studio.id_reservations (workspace_id, kind, last_id) values (${workspaceId()}, ${kind}, ${last})
        on conflict (workspace_id, kind) do update set last_id = excluded.last_id`;
      return Array.from({ length: count }, (_, idx) => start + idx);
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function recordPublishReceipts(
  sql: Sql, topicId: number, receipts: PublishReceipt[],
): Promise<{ inserted: number; version: number | null }> {
  try {
    return await sql.begin(async (tx) => {
      await withWriterLock(tx);
      const inserted = await upsertReceipts(tx, topicId, receipts, 'prepend');
      let version: number | null = null;
      if (inserted > 0) {
        const seq = await nextSeq(tx);
        const rows = await tx<{ version: number }[]>`update studio.runs set version = version + 1, change_seq = ${seq}, updated_at = now()
          where workspace_id = ${workspaceId()} and topic_id = ${topicId} and deleted_at is null returning version`;
        version = rows[0]?.version ?? null;
      }
      return { inserted, version };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/**
 * Server-owned write of one claim acknowledgement into the run (clients cannot write this field through sync).
 *
 * WR-06: every edit-and-acknowledge cycle mints a new key (the key includes the quote and location), so the run keeps
 * only acknowledgements of flags that still exist, read under the row lock via `liveKeysOf`. Without that the run
 * passes the schema's key cap and every whole-workspace validation fails. Pruned acknowledgements are not lost: each
 * one has its `claims.acknowledged` audit event, and the sign-off ledger records the acknowledgements it covered.
 */
export async function recordClaimAcknowledgement(
  sql: Sql, topicId: number, key: string, ack: ClaimAcknowledgement,
  liveKeysOf: (run: ProductionRun) => Iterable<string>,
): Promise<{ version: number }> {
  try {
    return await sql.begin(async (tx) => {
      await withWriterLock(tx);
      const locked = await readItem(tx, 'run', topicId, { forUpdate: true });
      const run = locked && !locked.deleted ? (locked.value as ProductionRun | null) : null;
      if (!run) throw Object.assign(new Error('No production run found for this topic.'), { statusCode: 404 });
      const live = new Set(liveKeysOf(run));
      if (!live.has(key)) {
        throw Object.assign(new Error('That flag is no longer in the script. Reload the review.'), { statusCode: 409, code: 'FLAG_NOT_FOUND' });
      }
      const kept = Object.entries(run.claimAcknowledgements ?? {}).filter(([k]) => live.has(k) && k !== key);
      if (kept.length + 1 > MAX_CLAIM_ACKNOWLEDGEMENTS) {
        throw Object.assign(new Error('This run has too many acknowledged claim flags. Fix some of the flagged wording instead.'), {
          statusCode: 409, code: 'TOO_MANY_ACKNOWLEDGEMENTS',
        });
      }
      const next: Record<string, ClaimAcknowledgement> = { ...Object.fromEntries(kept), [key]: ack };
      const seq = await nextSeq(tx);
      const rows = await tx<{ version: number }[]>`update studio.runs set
          value = jsonb_set(value, '{claimAcknowledgements}', ${json(tx, next)}::jsonb, true),
          version = version + 1, change_seq = ${seq}, updated_at = now()
        where workspace_id = ${workspaceId()} and topic_id = ${topicId} and deleted_at is null returning version`;
      if (rows.length === 0) throw Object.assign(new Error('No production run found for this topic.'), { statusCode: 404 });
      return { version: Number(rows[0].version) };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

export interface MergeStatCitationsInput {
  /** Expected value + label per stat index so concurrent stat edits are never overwritten with mismatched citations. */
  targets: Array<{ index: number; value: string; label: string }>;
  byStatIndex: Map<number, ResearchCitation[]>;
  grounding: {
    status: ResearchGrounding['status'];
    provider: string;
    queriedAt: string;
    sources: GroundingSource[];
  };
}

/**
 * Merges newly discovered grounded citations onto `stage2.researchStats` under the run lock,
 * deduplicating by URL, capping at 10 citations per stat, and updating `stage2.grounding` without
 * touching script text or storyboard approval.
 */
export async function mergeStatCitations(
  sql: Sql,
  topicId: number,
  input: MergeStatCitationsInput,
): Promise<{ version: number; addedCount: number; matchedStats: number }> {
  const MAX_CITATIONS = 10;
  const MAX_POOL = 40;
  try {
    return await sql.begin(async (tx) => {
      await withWriterLock(tx);
      const locked = await readItem(tx, 'run', topicId, { forUpdate: true });
      const run = locked && !locked.deleted ? (locked.value as ProductionRun | null) : null;
      if (!run?.stage2) throw Object.assign(new Error('No production run found for this topic.'), { statusCode: 404 });

      const targetByIndex = new Map(input.targets.map((t) => [t.index, t]));
      let addedCount = 0;
      let matchedStats = 0;

      const nextStats = (run.stage2.researchStats ?? []).map((stat, idx) => {
        const expected = targetByIndex.get(idx);
        const incoming = input.byStatIndex.get(idx);
        if (!expected || !incoming || incoming.length === 0) return stat;
        if (stat.value !== expected.value || stat.label !== expected.label) return stat;

        const existing = stat.citations ?? [];
        const seen = new Set(existing.map((c) => c.url));
        const toAdd: ResearchCitation[] = [];
        for (const c of incoming) {
          if (existing.length + toAdd.length >= MAX_CITATIONS) break;
          if (seen.has(c.url)) continue;
          seen.add(c.url);
          toAdd.push(c);
        }
        if (toAdd.length === 0) return stat;
        addedCount += toAdd.length;
        matchedStats += 1;
        return { ...stat, citations: [...existing, ...toAdd] };
      });

      const poolMap = new Map<string, string>();
      for (const s of input.grounding.sources) {
        if (poolMap.size >= MAX_POOL) break;
        if (!poolMap.has(s.url)) poolMap.set(s.url, s.title);
      }
      for (const s of run.stage2.grounding?.sources ?? []) {
        if (poolMap.size >= MAX_POOL) break;
        if (!poolMap.has(s.url)) poolMap.set(s.url, s.title);
      }
      const nextGrounding: ResearchGrounding = {
        status: input.grounding.status === 'grounded' || run.stage2.grounding?.status === 'grounded' ? 'grounded' : input.grounding.status,
        provider: input.grounding.provider,
        queriedAt: input.grounding.queriedAt,
        sources: [...poolMap].map(([url, title]) => ({ url, title })),
      };

      const nextStage2 = { ...run.stage2, researchStats: nextStats, grounding: nextGrounding };
      const nowIso = new Date().toISOString();
      const seq = await nextSeq(tx);
      const rows = await tx<{ version: number }[]>`update studio.runs set
          value = jsonb_set(jsonb_set(value, '{stage2}', ${json(tx, nextStage2)}::jsonb, true), '{updatedAt}', ${json(tx, nowIso)}::jsonb, true),
          version = version + 1, change_seq = ${seq}, updated_at = now()
        where workspace_id = ${workspaceId()} and topic_id = ${topicId} and deleted_at is null returning version`;
      if (rows.length === 0) throw Object.assign(new Error('No production run found for this topic.'), { statusCode: 404 });
      return { version: Number(rows[0].version), addedCount, matchedStats };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function recordRenderArtifact(
  sql: Sql,
  input: { topicCode: string; source: 'studio-render' | 'external-upload' | 'browser-transcode'; result: MasterRenderResult },
): Promise<void> {
  const topicCode = assertSafeTopicCode(input.topicCode);
  const filename = assertSafeFilename(input.result.filename);
  try {
    await sql`insert into studio.render_artifacts (workspace_id, topic_code, filename, source, value)
      values (${workspaceId()}, ${topicCode}, ${filename}, ${input.source}, ${json(sql, input.result)})`;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function commitWorkspaceEdit(
  sql: Sql,
  before: WorkspaceSnapshot,
  next: WorkspaceData,
  opts: {
    expect?: Array<{ kind: ItemKind; id: ItemId; fields: FieldExpectation[] }>;
    onCommit?: WriteBatchOptions['onCommit'];
  } = {},
): Promise<BatchResponse> {
  const writes = diffWorkspace(before.workspace, next, before.versions);
  for (const exp of opts.expect ?? []) {
    const index = writes.findIndex((w) => w.op === 'update' && w.kind === exp.kind && w.id === exp.id);
    if (index >= 0) {
      const w = writes[index] as Extract<ItemWrite, { op: 'update' }>;
      writes[index] = { ...w, expect: [...(w.expect ?? []), ...exp.fields] };
    } else {
      const baseVersion = exp.kind === 'section'
        ? before.versions.section[exp.id as SectionName] ?? 0
        : before.versions[exp.kind][exp.id as number] ?? 0;
      writes.push({ op: 'update', kind: exp.kind, id: exp.id, baseVersion, changes: [], expect: exp.fields });
    }
  }
  if (writes.length === 0 && !opts.onCommit) return { results: [], cursor: before.cursor };
  const response = await applyWriteBatch(sql, writes, { atomic: true, onCommit: opts.onCommit });
  const conflicts = response.results.flatMap((r) =>
    r.status === 'conflict' ? r.conflicts.map((c) => ({ kind: r.kind, id: r.id, field: c.field })) : []);
  if (conflicts.length > 0) throw new ConflictError(conflictMessage(conflicts, before.workspace), { conflicts });
  const rejected = response.results.find((r) => r.status === 'rejected');
  if (rejected && rejected.status === 'rejected') {
    throw new RejectedWriteError(rejected.error, { kind: rejected.kind, id: rejected.id, problems: [rejected.error] });
  }
  return response;
}
