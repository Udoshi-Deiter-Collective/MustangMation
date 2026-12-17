import { LEGACY_WORKSPACE_ID, workspaceId } from './workspaceScope';
import { stripStrippedFields } from '../../src/utils/itemFields';
import { formatTopicCode } from '../../src/utils/taxonomy';
import { SECTION_NAMES, type WorkspaceData } from '../../src/types/storage';
import { getLogger } from '../logger';
import { toStorageError } from './errors';
import { type TxSql, withWriterLock } from './pool';
import { json, splitRunForStorage, upsertReceipts, writeRunChildren } from './runRows';

export class RecordWriteError extends Error {
  readonly statusCode?: number;
  constructor(readonly label: string, inner: Error) {
    super(`Could not store ${label}: ${inner.message}`);
    this.name = 'RecordWriteError';
    this.statusCode = (inner as { statusCode?: number }).statusCode;
  }
}

export interface ReplaceCounts {
  pillars: number; topics: number; runs: number; telemetryRows: number; feedbackActions: number;
  receipts: number; artifacts: number; sections: number;
}

async function guarded<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw new RecordWriteError(label, toStorageError(e));
  }
}

const FILENAME_RE = /^[A-Za-z0-9._-]{1,140}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,48}$/;

export async function replaceWorkspaceData(
  tx: TxSql,
  data: WorkspaceData,
  opts: { extras?: Record<string, unknown>; artifactSource?: 'migrated' | 'imported' } = {},
): Promise<ReplaceCounts> {
  await withWriterLock(tx);
  const counts: ReplaceCounts = {
    pillars: 0, topics: 0, runs: 0, telemetryRows: 0, feedbackActions: 0, receipts: 0, artifacts: 0, sections: 0,
  };

  for (const [position, pillar] of data.pillars.entries()) {
    await guarded(`pillar id ${pillar.id}`, async () => {
      await tx`insert into studio.pillars (workspace_id, id, position, value, change_seq)
        values (${workspaceId()}, ${pillar.id}, ${position}, ${json(tx, pillar)}, nextval('studio.change_seq'))
        on conflict (workspace_id, id) do update set position = excluded.position, value = excluded.value, version = studio.pillars.version + 1,
          change_seq = excluded.change_seq, updated_at = now(), deleted_at = null`;
    });
    counts.pillars += 1;
  }
  for (const [position, topic] of data.topics.entries()) {
    await guarded(`topic id ${topic.id}`, async () => {
      await tx`insert into studio.topics (workspace_id, id, position, value, change_seq)
        values (${workspaceId()}, ${topic.id}, ${position}, ${json(tx, topic)}, nextval('studio.change_seq'))
        on conflict (workspace_id, id) do update set position = excluded.position, value = excluded.value, version = studio.topics.version + 1,
          change_seq = excluded.change_seq, updated_at = now(), deleted_at = null`;
    });
    counts.topics += 1;
  }
  const runIds: number[] = [];
  for (const [key, run] of Object.entries(data.runs)) {
    const topicId = Number(key);
    runIds.push(topicId);
    const split = splitRunForStorage(run as unknown as Record<string, unknown>);
    await guarded(`run id ${topicId}`, async () => {
      await tx`insert into studio.runs (workspace_id, topic_id, value, change_seq)
        values (${workspaceId()}, ${topicId}, ${json(tx, split.value)}, nextval('studio.change_seq'))
        on conflict (workspace_id, topic_id) do update set value = excluded.value, version = studio.runs.version + 1,
          change_seq = excluded.change_seq, updated_at = now(), deleted_at = null`;
      await writeRunChildren(tx, topicId, split.telemetry, split.feedbackActions);
      if (split.receipts) counts.receipts += await upsertReceipts(tx, topicId, split.receipts, 'replace');
      else await upsertReceipts(tx, topicId, [], 'replace');
    });
    counts.runs += 1;
    counts.telemetryRows += split.telemetry?.length ?? 0;
    counts.feedbackActions += split.feedbackActions?.length ?? 0;
  }
  for (const name of SECTION_NAMES) {
    await guarded(`section ${name}`, async () => {
      await tx`insert into studio.workspace_sections (workspace_id, name, value, change_seq)
        values (${workspaceId()}, ${name}, ${json(tx, data[name])}, nextval('studio.change_seq'))
        on conflict (workspace_id, name) do update set value = excluded.value, version = studio.workspace_sections.version + 1,
          change_seq = excluded.change_seq, updated_at = now()`;
    });
    counts.sections += 1;
  }

  const pillarIds = data.pillars.map((p) => p.id);
  const topicIds = data.topics.map((t) => t.id);
  await tx`update studio.pillars set deleted_at = now(), version = version + 1, change_seq = nextval('studio.change_seq'), updated_at = now()
    where workspace_id = ${workspaceId()} and deleted_at is null and id <> all(${pillarIds}::int[])`;
  await tx`update studio.topics set deleted_at = now(), version = version + 1, change_seq = nextval('studio.change_seq'), updated_at = now()
    where workspace_id = ${workspaceId()} and deleted_at is null and id <> all(${topicIds}::int[])`;
  const gone = await tx<{ topic_id: number }[]>`update studio.runs set deleted_at = now(), version = version + 1,
      change_seq = nextval('studio.change_seq'), updated_at = now()
    where workspace_id = ${workspaceId()} and deleted_at is null and topic_id <> all(${runIds}::int[]) returning topic_id`;
  if (gone.length > 0) {
    const goneIds = gone.map((g) => g.topic_id);
    await tx`update studio.publish_receipts set deleted_at = now() where workspace_id = ${workspaceId()} and deleted_at is null and topic_id = any(${goneIds}::int[])`;
  }

  if (opts.artifactSource) {
    const codeById = new Map(data.topics.map((t) => [t.id, (t as { topicCode?: string }).topicCode]));
    for (const [key, run] of Object.entries(data.runs)) {
      const render = (stripStrippedFields('run', run) as { stage4?: { masterRender?: Record<string, unknown> } }).stage4?.masterRender;
      if (!render || typeof render !== 'object') continue;
      const topicId = Number(key);
      const filename = render.filename;
      const topicCode = codeById.get(topicId) ?? formatTopicCode(topicId);
      if (typeof filename !== 'string' || !FILENAME_RE.test(filename) || !CODE_RE.test(topicCode)) {
        getLogger().warn({ topicId }, 'render artifact metadata skipped: unsafe name');
        continue;
      }
      const res = await tx`insert into studio.render_artifacts (workspace_id, topic_code, filename, source, value)
        select ${workspaceId()}, ${topicCode}, ${filename}, ${opts.artifactSource}, ${json(tx, render)}
        where not exists (select 1 from studio.render_artifacts where workspace_id = ${workspaceId()} and topic_code = ${topicCode} and filename = ${filename}
          and value = ${json(tx, render)})`;
      counts.artifacts += res.count;
    }
  }

  if (workspaceId() === LEGACY_WORKSPACE_ID) {
    await tx`insert into studio.studio_meta (key, value) values ('unknown_top_level_keys', ${json(tx, opts.extras ?? {})})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  } else {
    await tx`update studio.account_workspaces set extras = ${json(tx, opts.extras ?? {})} where workspace_id = ${workspaceId()}`;
  }
  return counts;
}
