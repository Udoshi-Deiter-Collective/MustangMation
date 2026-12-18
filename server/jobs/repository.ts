import { randomUUID } from 'node:crypto';
import type { JobKind, JobState, JobStepId } from '../../src/types/jobs';
import { toStorageError } from '../db/errors';
import { JOB_CLAIM_LOCK } from '../db/locks';
import type { Sql, TxSql } from '../db/pool';
import { json } from '../db/runRows';
import { JobServiceError, jobError } from './errors';

type Db = Sql | TxSql;

export interface JobRecord {
  id: string; kind: JobKind; topicId: number; topicCode: string; sceneNumber: number | null; state: JobState;
  fingerprint: string; serialKey: string; forced: boolean; paid: boolean; provider: string | null; params: Record<string, unknown>;
  dependsOn: string | null; step: JobStepId; steps: JobStepId[]; progressPct: number | null; attempt: number; maxAttempts: number;
  nextAttemptAt: Date; firstAttemptAt: Date | null; providerTaskId: string | null; spentAt: Date | null; resumedAfterRestart: boolean;
  cancelRequestedAt: Date | null; cancelRequestedBy: string | null; lockedBy: string | null; lockedUntil: Date | null; heartbeatAt: Date | null;
  result: Record<string, unknown> | null; artifactVersionId: number | null; errorCode: string | null; errorMessage: string | null;
  errorStatus: number | null; errorRetryable: boolean | null; correlationId: string | null; createdBy: string | null;
  createdByLabel: string; createdVia: 'ui' | 'mcp' | 'api' | 'adoption'; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; updatedAt: Date;
}

export interface NewJob {
  kind: JobKind; topicId: number; topicCode: string; sceneNumber: number | null; fingerprint: string; serialKey: string;
  forced: boolean; paid: boolean; provider: string | null; params: Record<string, unknown>; steps: JobStepId[]; maxAttempts: number;
  dependsOn: string | null; createdBy: string | null; createdByLabel: string; createdVia: 'ui' | 'mcp' | 'api' | 'adoption';
  correlationId: string | null; step?: JobStepId;
}

export type EnqueueResult = { status: 'created' | 'existing_active' | 'existing_succeeded'; job: JobRecord };

export interface JobFailureFields { code: string; message: string; status: number | null; retryable: boolean; correlationId: string | null }

const UUID_RE = /^[0-9a-f-]{36}$/i;
const CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const TERMINAL_SQL = ['succeeded', 'failed', 'cancelled', 'interrupted'];

type Row = Record<string, unknown>;

function toJobRecord(r: Row): JobRecord {
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    id: r.id as string,
    kind: r.kind as JobKind,
    topicId: Number(r.topic_id),
    topicCode: r.topic_code as string,
    sceneNumber: num(r.scene_number),
    state: r.state as JobState,
    fingerprint: r.fingerprint as string,
    serialKey: r.serial_key as string,
    forced: r.forced as boolean,
    paid: r.paid as boolean,
    provider: (r.provider as string | null) ?? null,
    params: (r.params as Record<string, unknown>) ?? {},
    dependsOn: (r.depends_on as string | null) ?? null,
    step: r.step as JobStepId,
    steps: (r.steps as JobStepId[]) ?? [],
    progressPct: num(r.progress_pct),
    attempt: Number(r.attempt),
    maxAttempts: Number(r.max_attempts),
    nextAttemptAt: r.next_attempt_at as Date,
    firstAttemptAt: (r.first_attempt_at as Date | null) ?? null,
    providerTaskId: (r.provider_task_id as string | null) ?? null,
    spentAt: (r.spent_at as Date | null) ?? null,
    resumedAfterRestart: r.resumed_after_restart as boolean,
    cancelRequestedAt: (r.cancel_requested_at as Date | null) ?? null,
    cancelRequestedBy: (r.cancel_requested_by as string | null) ?? null,
    lockedBy: (r.locked_by as string | null) ?? null,
    lockedUntil: (r.locked_until as Date | null) ?? null,
    heartbeatAt: (r.heartbeat_at as Date | null) ?? null,
    result: (r.result as Record<string, unknown> | null) ?? null,
    artifactVersionId: num(r.artifact_version_id),
    errorCode: (r.error_code as string | null) ?? null,
    errorMessage: (r.error_message as string | null) ?? null,
    errorStatus: num(r.error_status),
    errorRetryable: (r.error_retryable as boolean | null) ?? null,
    correlationId: (r.correlation_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    createdByLabel: r.created_by_label as string,
    createdVia: r.created_via as JobRecord['createdVia'],
    createdAt: r.created_at as Date,
    startedAt: (r.started_at as Date | null) ?? null,
    finishedAt: (r.finished_at as Date | null) ?? null,
    updatedAt: r.updated_at as Date,
  };
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof JobServiceError) throw err;
    throw toStorageError(err);
  }
}

export async function getJob(sql: Db, id: string): Promise<JobRecord | null> {
  if (!UUID_RE.test(id)) return null;
  return guarded(async () => {
    const rows = await sql<Row[]>`select * from studio.jobs where id = ${id}`;
    return rows[0] ? toJobRecord(rows[0]) : null;
  });
}

export async function enqueueJob(
  sql: Sql,
  input: NewJob,
  opts: { reuseSucceeded: (job: JobRecord) => boolean | Promise<boolean>; onCreated?: (tx: TxSql, job: JobRecord) => Promise<void> },
): Promise<EnqueueResult> {
  return guarded(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const active = await sql<Row[]>`
        select * from studio.jobs where fingerprint = ${input.fingerprint} and state in ('queued', 'running') limit 1`;
      // One active job per fingerprint: a forced submission only bypasses result reuse (D-06), not this.
      if (active[0]) return { status: 'existing_active' as const, job: toJobRecord(active[0]) };
      if (!input.forced) {
        const done = await sql<Row[]>`
          select * from studio.jobs where fingerprint = ${input.fingerprint} and state = 'succeeded'
          order by finished_at desc limit 1`;
        if (done[0]) {
          const job = toJobRecord(done[0]);
          if (await opts.reuseSucceeded(job)) return { status: 'existing_succeeded' as const, job };
        }
      }
      const created = await sql.begin(async (tx) => {
        const rows = await tx<Row[]>`
          insert into studio.jobs (id, kind, topic_id, topic_code, scene_number, fingerprint, serial_key, forced, paid, provider, params,
            depends_on, step, steps, max_attempts, created_by, created_by_label, created_via, correlation_id)
          values (${randomUUID()}, ${input.kind}, ${input.topicId}, ${input.topicCode}, ${input.sceneNumber}, ${input.fingerprint},
            ${input.serialKey}, ${input.forced}, ${input.paid}, ${input.provider}, ${json(tx, input.params)}, ${input.dependsOn},
            ${input.step ?? (input.dependsOn ? 'waiting_dependency' : 'queued')}, ${json(tx, input.steps)}, ${input.maxAttempts},
            ${input.createdBy}, ${input.createdByLabel}, ${input.createdVia}, ${input.correlationId})
          on conflict (fingerprint) where state in ('queued', 'running') do nothing
          returning *`;
        if (!rows[0]) return null;
        const job = toJobRecord(rows[0]);
        if (opts.onCreated) await opts.onCreated(tx, job);
        return job;
      });
      if (created) return { status: 'created' as const, job: created };
    }
    throw jobError(409, 'RUN_CHANGED', 'The job list changed while submitting. Try again.');
  });
}

function encodeCursor(ts: string, id: string): string {
  return Buffer.from(`${ts}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { ts: string; id: string } {
  const [ts, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!ts || !id || !CURSOR_TS_RE.test(ts) || !UUID_RE.test(id)) throw jobError(400, 'VALIDATION', 'Invalid jobs cursor.');
  return { ts, id };
}

const CURSOR_TS = `to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export async function listJobs(
  sql: Sql,
  opts: { scope: 'active' | 'recent'; topicId?: number; before?: string; limit?: number; sinceHours?: number },
): Promise<{ jobs: JobRecord[]; olderCursor: string | null }> {
  return guarded(async () => {
    const topic = opts.topicId === undefined ? sql`` : sql`and topic_id = ${opts.topicId}`;
    if (opts.scope === 'active') {
      const rows = await sql<Row[]>`select * from studio.jobs where state in ('queued', 'running') ${topic} order by created_at, id`;
      return { jobs: rows.map(toJobRecord), olderCursor: null };
    }
    const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
    const before = opts.before ? decodeCursor(opts.before) : null;
    const window = before
      ? sql`and (finished_at, id) < (${before.ts}::timestamptz, ${before.id}::uuid)`
      : sql`and finished_at >= now() - ${opts.sinceHours ?? 24} * interval '1 hour'`;
    const rows = await sql<Row[]>`
      select *, ${sql.unsafe(CURSOR_TS)} as cursor_ts from studio.jobs
      where state = any(${TERMINAL_SQL}) ${topic} ${window}
      order by finished_at desc, id desc limit ${limit + 1}`;
    const page = rows.slice(0, limit);
    let olderCursor: string | null = null;
    if (rows.length > limit) {
      const last = page[page.length - 1];
      olderCursor = encodeCursor(last.cursor_ts as string, last.id as string);
    } else if (!before) {
      // Nothing more inside the 24 h window: offer a cursor only when older finished jobs exist.
      const last = page[page.length - 1];
      const bound = last
        ? sql`(finished_at, id) < (${last.cursor_ts as string}::timestamptz, ${last.id as string}::uuid)`
        : sql`finished_at < now() - ${opts.sinceHours ?? 24} * interval '1 hour'`;
      const older = await sql<Row[]>`
        select ${sql.unsafe(CURSOR_TS)} as cursor_ts, id from studio.jobs
        where state = any(${TERMINAL_SQL}) ${topic} and ${bound} order by finished_at desc, id desc limit 1`;
      if (older[0]) {
        // Cursor points just above the newest older row so the next page starts with it.
        const [after] = await sql<{ ts: string }[]>`
          select to_char(${older[0].cursor_ts as string}::timestamptz at time zone 'UTC' + interval '1 microsecond',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ts`;
        olderCursor = encodeCursor(after.ts, 'ffffffff-ffff-ffff-ffff-ffffffffffff');
      }
    }
    return { jobs: page.map(toJobRecord), olderCursor };
  });
}

export async function queuePositions(sql: Sql, jobs: readonly JobRecord[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const queued = jobs.filter((j) => j.state === 'queued');
  if (queued.length === 0) return result;
  const kinds = [...new Set(queued.map((j) => j.kind))];
  const wanted = new Set(queued.map((j) => j.id));
  return guarded(async () => {
    const rows = await sql<{ id: string; pos: string }[]>`
      select id, row_number() over (partition by kind order by created_at, id) as pos
      from studio.jobs where state = 'queued' and kind = any(${kinds})`;
    for (const r of rows) if (wanted.has(r.id)) result.set(r.id, Number(r.pos));
    return result;
  });
}
