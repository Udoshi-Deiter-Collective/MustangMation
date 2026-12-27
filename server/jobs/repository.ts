import { randomUUID } from 'node:crypto';
import type { JobKind, JobState, JobStepId } from '../../src/types/jobs';
import { toStorageError } from '../db/errors';
import { JOB_CLAIM_LOCK } from '../db/locks';
import type { Sql, TxSql } from '../db/pool';
import { json } from '../db/runRows';
import { JobServiceError, jobError } from './errors';

type Db = Sql | TxSql;

export interface JobRecord {
  chainId?: string | null;
  /** The account workspace the job was submitted in; the runtime executes it there. */
  id: string; workspaceId: string; kind: JobKind; topicId: number; topicCode: string; sceneNumber: number | null; state: JobState;
  fingerprint: string; serialKey: string; forced: boolean; paid: boolean; provider: string | null; params: Record<string, unknown>;
  dependsOn: string | null; step: JobStepId; steps: JobStepId[]; progressPct: number | null; attempt: number; maxAttempts: number;
  nextAttemptAt: Date; firstAttemptAt: Date | null; providerTaskId: string | null; spentAt: Date | null; resumedAfterRestart: boolean;
  /** Links to files this job uploaded to its provider. Anyone holding one can open the file: never in a view, an audit entry or a log. */
  providerUploads: string[];
  cancelRequestedAt: Date | null; cancelRequestedBy: string | null; lockedBy: string | null; lockedUntil: Date | null; heartbeatAt: Date | null;
  recoveryCount: number;
  result: Record<string, unknown> | null; artifactVersionId: number | null; errorCode: string | null; errorMessage: string | null;
  errorStatus: number | null; errorRetryable: boolean | null; correlationId: string | null; createdBy: string | null;
  createdByLabel: string; createdVia: 'ui' | 'mcp' | 'api' | 'adoption'; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; updatedAt: Date;
}

export interface NewJob {
  chainId?: string | null;
  /** Captured from the request or MCP context at submit (workspaceId()). */
  workspaceId: string;
  kind: JobKind; topicId: number; topicCode: string; sceneNumber: number | null; fingerprint: string; serialKey: string;
  forced: boolean; paid: boolean; provider: string | null; params: Record<string, unknown>; steps: JobStepId[]; maxAttempts: number;
  dependsOn: string | null; createdBy: string | null; createdByLabel: string; createdVia: 'ui' | 'mcp' | 'api' | 'adoption';
  correlationId: string | null; step?: JobStepId;
  /** Resume an existing provider task (retry of a job whose task was already accepted): stored with spent_at. */
  providerTaskId?: string | null;
  /** Uploads the resumed task still reads, so the run that sees it finish can delete them. */
  providerUploads?: string[];
}

export type EnqueueResult = { status: 'created' | 'existing_active' | 'existing_succeeded'; job: JobRecord };

export interface JobFailureFields { code: string; message: string; status: number | null; retryable: boolean; correlationId: string | null }

const UUID_RE = /^[0-9a-f-]{36}$/i;
const CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const TERMINAL_SQL = ['succeeded', 'failed', 'cancelled', 'interrupted'];

type Row = Record<string, unknown>;

/** Stored links are sent back to the provider to be deleted, so anything but a plain https address is dropped. */
function uploadLinks(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).filter((entry): entry is string => {
    const url = typeof entry === 'string' ? URL.parse(entry) : null;
    return url !== null && url.protocol === 'https:' && !url.username && !url.password;
  });
}

function toJobRecord(r: Row): JobRecord {
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    id: r.id as string,
    chainId: r.chain_id as string | null,
    workspaceId: r.workspace_id as string,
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
    providerUploads: uploadLinks(r.provider_uploads),
    spentAt: (r.spent_at as Date | null) ?? null,
    resumedAfterRestart: r.resumed_after_restart as boolean,
    cancelRequestedAt: (r.cancel_requested_at as Date | null) ?? null,
    cancelRequestedBy: (r.cancel_requested_by as string | null) ?? null,
    lockedBy: (r.locked_by as string | null) ?? null,
    lockedUntil: (r.locked_until as Date | null) ?? null,
    heartbeatAt: (r.heartbeat_at as Date | null) ?? null,
    recoveryCount: Number(r.recovery_count ?? 0),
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

/**
 * A job of one account workspace: a job of another account reads as missing (404), never as forbidden, so job ids do
 * not reveal other accounts' work. Request paths pass workspaceId().
 */
export async function getJob(sql: Db, id: string, workspaceId: string): Promise<JobRecord | null> {
  if (!UUID_RE.test(id)) return null;
  return guarded(async () => {
    const rows = await sql<Row[]>`select * from studio.jobs where id = ${id} and workspace_id = ${workspaceId}`;
    return rows[0] ? toJobRecord(rows[0]) : null;
  });
}

/** Any workspace's job by id: only for the runtime, recovery and shutdown, which act on rows they already hold. */
export async function getJobById(sql: Db, id: string): Promise<JobRecord | null> {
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
        select * from studio.jobs where workspace_id = ${input.workspaceId} and fingerprint = ${input.fingerprint}
          and state in ('queued', 'running') limit 1`;
      // One active job per fingerprint: a forced submission only bypasses result reuse (D-06), not this.
      if (active[0]) return { status: 'existing_active' as const, job: toJobRecord(active[0]) };
      // A job that resumes a provider task collects that task's own result: an earlier success is a different, older take.
      if (!input.forced) {
        const done = await sql<Row[]>`
          select * from studio.jobs where workspace_id = ${input.workspaceId} and fingerprint = ${input.fingerprint} and state = 'succeeded'
            ${input.providerTaskId ? sql`and provider_task_id = ${input.providerTaskId}` : sql``}
          order by finished_at desc limit 1`;
        if (done[0]) {
          const job = toJobRecord(done[0]);
          if (await opts.reuseSucceeded(job)) return { status: 'existing_succeeded' as const, job };
        }
      }
      const created = await sql.begin(async (tx) => {
        const rows = await tx<Row[]>`
          insert into studio.jobs (id, chain_id, workspace_id, kind, topic_id, topic_code, scene_number, fingerprint, serial_key, forced, paid, provider, params,
            depends_on, step, steps, max_attempts, created_by, created_by_label, created_via, correlation_id, provider_task_id, spent_at, provider_uploads)
          values (${randomUUID()}, ${input.chainId ?? null}, ${input.workspaceId}, ${input.kind}, ${input.topicId}, ${input.topicCode}, ${input.sceneNumber}, ${input.fingerprint},
            ${input.serialKey}, ${input.forced}, ${input.paid}, ${input.provider}, ${json(tx, input.params)}, ${input.dependsOn},
            ${input.step ?? (input.dependsOn ? 'waiting_dependency' : 'queued')}, ${json(tx, input.steps)}, ${input.maxAttempts},
            ${input.createdBy}, ${input.createdByLabel}, ${input.createdVia}, ${input.correlationId}, ${input.providerTaskId ?? null},
            ${input.providerTaskId ? tx`now()` : null}, ${input.providerUploads?.length ? json(tx, input.providerUploads) : null})
          on conflict (workspace_id, fingerprint) where state in ('queued', 'running') do nothing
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
  opts: { workspaceId: string; scope: 'active' | 'recent'; topicId?: number; before?: string; limit?: number; sinceHours?: number },
): Promise<{ jobs: JobRecord[]; olderCursor: string | null }> {
  return guarded(async () => {
    // Every list query is confined to one workspace; `topic` carries that filter.
    const topic = opts.topicId === undefined
      ? sql`and workspace_id = ${opts.workspaceId}`
      : sql`and workspace_id = ${opts.workspaceId} and topic_id = ${opts.topicId}`;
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

// ---------------------------------------------------------------------------------------------------------------
// Claims, leases and fenced writes.
//
// Every lease-holder write is fenced: `locked_by = instanceId and state = 'running'`. Recovery and shutdown callers pass
// instanceId = null, which means "act on the row only if its lease has expired" (`locked_until < now()`), so they can
// never disturb a job a live instance is still working on.
// ---------------------------------------------------------------------------------------------------------------

function fence(db: Db, instanceId: string | null) {
  return instanceId === null
    ? db`state = 'running' and locked_until < now()`
    : db`locked_by = ${instanceId} and state = 'running'`;
}

export async function claimJobs(
  sql: Sql,
  opts: { instanceId: string; kind: JobKind; limit: number; maxRunning: number; leaseSeconds: number },
): Promise<JobRecord[]> {
  return guarded(async () =>
    sql.begin(async (tx) => {
      // Short transaction serialised across instances so the per-kind limit holds globally.
      await tx`select pg_advisory_xact_lock(${JOB_CLAIM_LOCK})`;
      // A running row whose lease lapsed belongs to a dead instance: it must not hold a slot until recovery requeues it.
      const [{ n }] = await tx<{ n: string }[]>`
        select count(*) as n from studio.jobs where state = 'running' and kind = ${opts.kind} and locked_until >= now()`;
      const free = Math.min(opts.limit, opts.maxRunning - Number(n));
      if (free <= 0) return [];
      // Serial keys (one render per topic, one clip per scene) are per workspace: two accounts' Topic 013 never wait on each other.
      const candidates = await tx<{ id: string; serial_key: string; workspace_id: string }[]>`
        select j.id, j.serial_key, j.workspace_id from studio.jobs j
        where j.state = 'queued' and j.kind = ${opts.kind} and j.next_attempt_at <= now() and j.cancel_requested_at is null
          and not exists (select 1 from studio.jobs r where r.state = 'running' and r.workspace_id = j.workspace_id and r.serial_key = j.serial_key)
          and (j.depends_on is null or exists (
            select 1 from studio.jobs d where d.workspace_id = j.workspace_id and d.id = j.depends_on and d.state = 'succeeded'))
        order by j.created_at, j.id
        limit ${free * 3}
        for update skip locked`;
      const seen = new Set<string>();
      const picked: string[] = [];
      for (const c of candidates) {
        if (picked.length >= free) break;
        const serial = `${c.workspace_id}|${c.serial_key}`;
        if (seen.has(serial)) continue;
        seen.add(serial);
        picked.push(c.id);
      }
      if (picked.length === 0) return [];
      const rows = await tx<Row[]>`
        update studio.jobs set state = 'running', attempt = attempt + 1, first_attempt_at = coalesce(first_attempt_at, now()),
          started_at = coalesce(started_at, now()), locked_by = ${opts.instanceId},
          locked_until = now() + ${opts.leaseSeconds} * interval '1 second', heartbeat_at = now(), updated_at = now(),
          step = case when step = 'waiting_dependency' then 'queued' else step end
        where id = any(${picked}::uuid[])
        returning *`;
      return rows.map(toJobRecord).sort((a, b) => picked.indexOf(a.id) - picked.indexOf(b.id));
    }),
  );
}

export async function heartbeatJob(sql: Sql, id: string, instanceId: string, leaseSeconds: number): Promise<{ owned: boolean; cancelRequested: boolean }> {
  if (!UUID_RE.test(id)) return { owned: false, cancelRequested: false };
  return guarded(async () => {
    const rows = await sql<{ cancel: boolean }[]>`
      update studio.jobs set locked_until = now() + ${leaseSeconds} * interval '1 second', heartbeat_at = now(), updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning cancel_requested_at is not null as cancel`;
    return rows[0] ? { owned: true, cancelRequested: rows[0].cancel } : { owned: false, cancelRequested: false };
  });
}

export async function updateJobProgress(sql: Sql, id: string, instanceId: string, patch: { step?: JobStepId; progressPct?: number | null }): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const pct = patch.progressPct === undefined ? null : patch.progressPct === null ? null : Math.min(100, Math.max(0, Math.round(patch.progressPct)));
    const rows = await sql`
      update studio.jobs set step = coalesce(${patch.step ?? null}, step),
        progress_pct = case when ${patch.progressPct === undefined} then progress_pct else ${pct}::smallint end, updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning id`;
    return rows.length > 0;
  });
}

export async function recordProviderTask(sql: Sql, id: string, instanceId: string, provider: string, taskId: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set provider = ${provider}, provider_task_id = ${taskId}, spent_at = coalesce(spent_at, now()), updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning id`;
    return rows.length > 0;
  });
}

/** Null forgets them, once they are deleted at the provider. False when this instance no longer holds the job. */
export async function recordProviderUploads(sql: Sql, id: string, instanceId: string, urls: string[] | null): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set provider_uploads = ${urls ? json(sql, urls) : null}, updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning id`;
    return rows.length > 0;
  });
}

export async function markJobSpent(sql: Sql, id: string, instanceId: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set spent_at = coalesce(spent_at, now()), updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning id`;
    return rows.length > 0;
  });
}

export async function isCancelRequested(sql: Sql, id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const rows = await sql<{ c: boolean }[]>`select cancel_requested_at is not null as c from studio.jobs where id = ${id}`;
    return rows[0]?.c ?? false;
  });
}

export async function completeJob(sql: Sql, id: string, instanceId: string, outcome: { result: Record<string, unknown>; artifactVersionId: number | null }): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set state = 'succeeded', result = ${json(sql, outcome.result)}, artifact_version_id = ${outcome.artifactVersionId},
        progress_pct = 100, finished_at = now(), locked_by = null, locked_until = null, updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running'
      returning id`;
    return rows.length > 0;
  });
}

function failureColumns(f: JobFailureFields) {
  return {
    code: f.code.slice(0, 64),
    message: f.message.slice(0, 600),
    status: f.status !== null && f.status >= 400 && f.status <= 599 ? f.status : null,
    correlationId: f.correlationId?.slice(0, 64) ?? null,
  };
}

/** instanceId null: recovery path, only acts when the lease has expired. */
export async function failJob(
  sql: Db,
  id: string,
  instanceId: string | null,
  failure: JobFailureFields,
  terminal: 'failed' | 'interrupted' | 'cancelled',
): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const f = failureColumns(failure);
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set state = ${terminal}, error_code = ${f.code}, error_message = ${f.message}, error_status = ${f.status},
        error_retryable = ${failure.retryable}, correlation_id = coalesce(${f.correlationId}, correlation_id),
        finished_at = now(), locked_by = null, locked_until = null, updated_at = now()
      where id = ${id} and ${fence(sql, instanceId)}
      returning id`;
    return rows.length > 0;
  });
}

/**
 * Back to queued for a later attempt; attempt is unchanged (the next claim increments it). instanceId null: expired
 * leases only. A job with a pending cancel request is finished as cancelled instead: the claim query skips
 * cancel-requested rows, so requeueing one would leave it queued (and holding its fingerprint) forever (WR-01).
 */
export async function requeueJob(
  sql: Db,
  id: string,
  instanceId: string | null,
  opts: {
    delayMs: number; failure?: JobFailureFields; resumedAfterRestart?: boolean; step?: JobStepId;
    /** Hand back a claim that never started (shutdown raced the claim): the attempt it counted is undone. */
    undoClaim?: boolean;
    /** Recovery restarting a job whose instance died: counted against JOB_MAX_RECOVERIES (WR-09). */
    countRecovery?: boolean;
  },
): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const f = opts.failure ? failureColumns(opts.failure) : null;
  return guarded(async () => {
    const rows = await sql`
      update studio.jobs set
        state = case when cancel_requested_at is not null then 'cancelled' else 'queued' end,
        finished_at = case when cancel_requested_at is not null then now() else finished_at end,
        step = ${opts.step ?? 'queued'},
        next_attempt_at = now() + ${Math.max(0, Math.round(opts.delayMs))} * interval '1 millisecond',
        error_code = case when cancel_requested_at is not null then 'CANCELLED' else coalesce(${f?.code ?? null}, error_code) end,
        error_message = case when cancel_requested_at is not null then left('Cancelled by ' || coalesce(cancel_requested_by, 'a user') || '.', 600)
          else coalesce(${f?.message ?? null}, error_message) end,
        error_status = case when cancel_requested_at is not null then null when ${f === null} then error_status else ${f?.status ?? null}::smallint end,
        error_retryable = case when cancel_requested_at is not null then false else coalesce(${opts.failure?.retryable ?? null}, error_retryable) end,
        resumed_after_restart = resumed_after_restart or ${opts.resumedAfterRestart ?? false},
        attempt = case when ${opts.undoClaim ?? false} then greatest(attempt - 1, 0) else attempt end,
        recovery_count = recovery_count + case when ${opts.countRecovery ?? false} then 1 else 0 end,
        locked_by = null, locked_until = null, updated_at = now()
      where id = ${id} and ${fence(sql, instanceId)}
      returning id`;
    return rows.length > 0;
  });
}

/**
 * Finishes queued jobs that carry a cancel request as cancelled. The claim query never picks such rows, so without this
 * they would stay queued forever (rows requeued by shutdown or recovery before the WR-01 fix). Returns the rows so the
 * caller can ask the provider to stop any accepted task.
 */
export async function finishCancelRequestedQueued(db: Db): Promise<JobRecord[]> {
  return guarded(async () => {
    const rows = await db<Row[]>`
      update studio.jobs set state = 'cancelled', finished_at = now(), error_code = 'CANCELLED',
        error_message = left('Cancelled by ' || coalesce(cancel_requested_by, 'a user') || '.', 600),
        error_status = null, error_retryable = false, updated_at = now()
      where state = 'queued' and cancel_requested_at is not null
      returning *`;
    return rows.map(toJobRecord);
  });
}

export async function requestCancel(
  sql: Sql,
  id: string,
  workspaceId: string,
  byLabel: string,
  onRequested?: (tx: TxSql, job: JobRecord, effect: 'cancelled_queued' | 'requested') => Promise<void>,
): Promise<{ job: JobRecord; effect: 'cancelled_queued' | 'requested' | 'already_finished' } | null> {
  if (!UUID_RE.test(id)) return null;
  return guarded(async () =>
    sql.begin(async (tx) => {
      const found = await tx<Row[]>`select * from studio.jobs where id = ${id} and workspace_id = ${workspaceId} for update`;
      if (!found[0]) return null;
      const current = toJobRecord(found[0]);
      if (current.state !== 'queued' && current.state !== 'running') return { job: current, effect: 'already_finished' as const };
      const label = byLabel.slice(0, 120);
      const rows =
        current.state === 'queued'
          ? await tx<Row[]>`
              update studio.jobs set state = 'cancelled', finished_at = now(), cancel_requested_at = now(), cancel_requested_by = ${label},
                error_code = 'CANCELLED', error_message = ${`Cancelled by ${label}.`.slice(0, 600)}, error_retryable = false, updated_at = now()
              where id = ${id} returning *`
          : await tx<Row[]>`
              update studio.jobs set cancel_requested_at = coalesce(cancel_requested_at, now()),
                cancel_requested_by = coalesce(cancel_requested_by, ${label}), updated_at = now()
              where id = ${id} returning *`;
      const job = toJobRecord(rows[0]);
      const effect = current.state === 'queued' ? ('cancelled_queued' as const) : ('requested' as const);
      if (onRequested) await onRequested(tx, job, effect);
      return { job, effect };
    }),
  );
}

/** Running jobs whose lease lapsed, locked so concurrent recovery passes do not both handle them. Call inside a transaction. */
export async function expiredLeases(tx: TxSql): Promise<JobRecord[]> {
  return guarded(async () => {
    const rows = await tx<Row[]>`
      select * from studio.jobs where state = 'running' and locked_until < now() order by created_at, id for update skip locked`;
    return rows.map(toJobRecord);
  });
}

/** A queued job whose dependency ended without succeeding can never run; cancel it with an explanatory message. */
export async function cancelBlockedDependents(sql: Sql): Promise<number> {
  return guarded(async () => {
    let total = 0;
    // Each pass reaches one step further: voiceover, then the picture that waited for it, then the master.
    for (;;) {
      const rows = await sql`
        update studio.jobs j set state = 'cancelled', finished_at = now(), error_code = 'DEPENDENCY_FAILED',
          error_message = case d.kind when 'video' then 'Not started: the picture did not finish.' else 'Not started: voiceover did not finish.' end,
          error_retryable = false, updated_at = now()
        from studio.jobs d
        where j.state = 'queued' and d.workspace_id = j.workspace_id and d.id = j.depends_on
          and d.state in ('failed', 'cancelled', 'interrupted')
        returning j.id`;
      if (rows.length === 0) return total;
      total += rows.length;
    }
  });
}

/** Steps that never started because this job did not finish; retrying the job queues them again. */
export async function blockedDependents(sql: Sql, job: Pick<JobRecord, 'id' | 'workspaceId'>): Promise<JobRecord[]> {
  return guarded(async () => (await sql<Row[]>`
    select * from studio.jobs where workspace_id = ${job.workspaceId} and depends_on = ${job.id} and state = 'cancelled'
      and error_code = 'DEPENDENCY_FAILED' and params ? 'deferred' order by created_at`).map(toJobRecord));
}

/** Writes the inputs a deferred job was given when it started. False when another instance holds the job. */
export async function fixDeferredInputs(
  sql: Sql, id: string, instanceId: string,
  input: Pick<NewJob, 'fingerprint' | 'paid' | 'provider' | 'params' | 'steps'>,
): Promise<JobRecord | null> {
  return guarded(async () => {
    const rows = await sql<Row[]>`
      update studio.jobs set fingerprint = ${input.fingerprint}, paid = ${input.paid}, provider = ${input.provider},
        params = ${json(sql, input.params)}, steps = ${json(sql, input.steps)}, updated_at = now()
      where id = ${id} and locked_by = ${instanceId} and state = 'running' returning *`;
    return rows[0] ? toJobRecord(rows[0]) : null;
  });
}

/** Releases in_progress idempotency rows of job-submission scopes whose executor died (scope format `${name}|${owner}`). */
export async function releaseOrphanIdempotencyKeys(sql: Sql, scopePrefixes: readonly string[], olderThanSeconds: number): Promise<number> {
  if (scopePrefixes.length === 0) return 0;
  return guarded(async () => {
    const rows = await sql`
      update studio.idempotency_keys set locked_until = now()
      where state = 'in_progress' and split_part(scope, '|', 1) = any(${[...scopePrefixes]})
        and created_at < now() - ${olderThanSeconds} * interval '1 second'
      returning key`;
    return rows.length;
  });
}

export async function deleteFinishedJobsBefore(sql: Sql, cutoff: Date, workspaceId: string): Promise<number> {
  return guarded(async () => {
    const rows = await sql`
      delete from studio.jobs where workspace_id = ${workspaceId} and state = any(${TERMINAL_SQL}) and finished_at < ${cutoff} returning id`;
    return rows.length;
  });
}
