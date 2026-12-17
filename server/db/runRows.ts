import { workspaceId } from './workspaceScope';
import type postgres from 'postgres';
import { stripStrippedFields } from '../../src/utils/itemFields';
import { getLogger } from '../logger';
import type { Sql, TxSql } from './pool';

type Db = Sql | TxSql;
type Obj = Record<string, unknown>;

export interface RunChildren { telemetry: unknown[]; feedbackActions: unknown[]; receipts: unknown[] }

export function json(db: Db, value: unknown): postgres.Parameter {
  return db.json(value as postgres.JSONValue);
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function splitRunForStorage(run: Obj): {
  value: Obj; telemetry: unknown[] | null; feedbackActions: unknown[] | null; receipts: unknown[] | null;
} {
  const stripped = stripStrippedFields('run', run) as Obj;
  const stage5 = stripped.stage5;
  if (!isObj(stage5)) return { value: stripped, telemetry: null, feedbackActions: null, receipts: null };
  const { telemetry, feedbackActions, receipts, ...rest } = stage5;
  return {
    value: { ...stripped, stage5: rest },
    telemetry: Array.isArray(telemetry) ? telemetry : [],
    feedbackActions: Array.isArray(feedbackActions) ? feedbackActions : [],
    receipts: Array.isArray(receipts) ? receipts : null,
  };
}

export function assembleRun(value: unknown, children: RunChildren): unknown {
  if (!isObj(value) || !isObj(value.stage5)) return value;
  const stage5: Obj = { ...value.stage5, telemetry: children.telemetry, feedbackActions: children.feedbackActions };
  if (children.receipts.length > 0) stage5.receipts = children.receipts;
  return { ...value, stage5 };
}

export async function writeRunChildren(
  tx: TxSql, topicId: number, telemetry: unknown[] | null, feedbackActions: unknown[] | null,
): Promise<void> {
  await tx`delete from studio.run_telemetry where workspace_id = ${workspaceId()} and topic_id = ${topicId}`;
  await tx`delete from studio.run_feedback_actions where workspace_id = ${workspaceId()} and topic_id = ${topicId}`;
  for (const [position, row] of (telemetry ?? []).entries()) {
    await tx`insert into studio.run_telemetry (workspace_id, topic_id, position, value) values (${workspaceId()}, ${topicId}, ${position}, ${json(tx, row)})`;
  }
  for (const [position, row] of (feedbackActions ?? []).entries()) {
    await tx`insert into studio.run_feedback_actions (workspace_id, topic_id, position, value) values (${workspaceId()}, ${topicId}, ${position}, ${json(tx, row)})`;
  }
}

export async function upsertReceipts(
  tx: TxSql, topicId: number, receipts: unknown[], mode: 'replace' | 'prepend',
): Promise<number> {
  const valid: Array<{ id: string; row: unknown }> = [];
  const seen = new Set<string>();
  for (const [index, row] of receipts.entries()) {
    const id = isObj(row) ? row.id : undefined;
    const usable = typeof id === 'string' && id.length >= 1 && id.length <= 200;
    if (mode === 'replace') {
      // Migration and import are all-or-nothing (D-11): a receipt that would be dropped or merged into another one
      // refuses the whole document instead of silently losing the record of a platform post.
      if (!usable) {
        throw Object.assign(new Error(`publish receipt #${index + 1} has no usable id`), { statusCode: 400 });
      }
      if (seen.has(id)) {
        throw Object.assign(new Error(`publish receipt id "${id}" appears more than once`), { statusCode: 400 });
      }
      seen.add(id);
      valid.push({ id, row });
    } else if (usable) {
      valid.push({ id, row });
    } else {
      getLogger().warn({ topicId }, 'receipt without id skipped');
    }
  }
  if (mode === 'replace') {
    const keep = valid.map((r) => r.id);
    await tx`update studio.publish_receipts set deleted_at = now()
      where workspace_id = ${workspaceId()} and topic_id = ${topicId} and deleted_at is null and receipt_id <> all(${keep}::text[])`;
    for (const [position, { id, row }] of valid.entries()) {
      await tx`insert into studio.publish_receipts (workspace_id, topic_id, receipt_id, position, value)
        values (${workspaceId()}, ${topicId}, ${id}, ${position}, ${json(tx, row)})
        on conflict (workspace_id, topic_id, receipt_id) do update set position = excluded.position, value = excluded.value, deleted_at = null`;
    }
    return valid.length;
  }
  const [{ min }] = await tx<{ min: number | null }[]>`select min(position) as min from studio.publish_receipts where workspace_id = ${workspaceId()} and topic_id = ${topicId}`;
  const start = (min ?? 0) - valid.length;
  let inserted = 0;
  for (const [i, { id, row }] of valid.entries()) {
    const res = await tx`insert into studio.publish_receipts (workspace_id, topic_id, receipt_id, position, value)
      values (${workspaceId()}, ${topicId}, ${id}, ${start + i}, ${json(tx, row)}) on conflict (workspace_id, topic_id, receipt_id) do nothing`;
    inserted += res.count;
  }
  return inserted;
}

export async function loadRunChildren(db: Db, topicIds: number[] | 'all'): Promise<Map<number, RunChildren>> {
  const map = new Map<number, RunChildren>();
  const slot = (id: number): RunChildren => {
    let c = map.get(id);
    if (!c) { c = { telemetry: [], feedbackActions: [], receipts: [] }; map.set(id, c); }
    return c;
  };
  const ids = topicIds === 'all' ? null : topicIds;
  if (ids && ids.length === 0) return map;
  const t = await db<{ topic_id: number; value: unknown }[]>`select topic_id, value from studio.run_telemetry
    where workspace_id = ${workspaceId()} and ${ids === null ? db`true` : db`topic_id = any(${ids}::int[])`} order by topic_id, position`;
  for (const r of t) slot(r.topic_id).telemetry.push(r.value);
  const f = await db<{ topic_id: number; value: unknown }[]>`select topic_id, value from studio.run_feedback_actions
    where workspace_id = ${workspaceId()} and ${ids === null ? db`true` : db`topic_id = any(${ids}::int[])`} order by topic_id, position`;
  for (const r of f) slot(r.topic_id).feedbackActions.push(r.value);
  const p = await db<{ topic_id: number; value: unknown }[]>`select topic_id, value from studio.publish_receipts
    where workspace_id = ${workspaceId()} and deleted_at is null and ${ids === null ? db`true` : db`topic_id = any(${ids}::int[])`} order by topic_id, position, receipt_id`;
  for (const r of p) slot(r.topic_id).receipts.push(r.value);
  return map;
}
