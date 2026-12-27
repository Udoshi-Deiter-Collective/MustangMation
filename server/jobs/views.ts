import type { JobKind, JobResult, JobView } from '../../src/types/jobs';
import type { Principal } from '../auth/context';
import { getLogger } from '../logger';
import type { JobRecord } from './repository';
import type { JobPrincipal } from './types';

const PROMPT_MAX = 200;

export function principalToJobPrincipal(p: Principal | null, via: JobPrincipal['via']): JobPrincipal {
  if (!p) return { userId: null, label: 'Unknown', role: 'service', via };
  if (p.kind === 'service') return { userId: null, label: 'Service', role: 'service', via };
  return { userId: p.userId, label: p.displayName, role: p.role, via };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Only results that match the shape the client expects reach it; anything else is dropped. */
function safeResult(kind: JobKind, raw: Record<string, unknown> | null, id: string): JobResult | null {
  if (!raw) return null;
  const valid =
    raw.kind === kind &&
    typeof raw.artifactVersionId === 'number' &&
    (kind === 'render'
      ? isObj(raw.master) && typeof raw.master.filename === 'string'
      : kind === 'tts'
        ? typeof raw.filename === 'string' && typeof raw.downloadUrl === 'string'
        : kind === 'video'
          ? typeof raw.downloadUrl === 'string' && typeof raw.durationSec === 'number'
          : isObj(raw.clip) && typeof raw.clip.sceneNumber === 'number');
  if (!valid) {
    getLogger().warn({ jobId: id, kind }, 'job result did not match the expected shape; omitted from the view');
    return null;
  }
  return raw as unknown as JobResult;
}

function canCancel(record: JobRecord, viewer: JobPrincipal | null): boolean {
  if (!viewer || (record.state !== 'queued' && record.state !== 'running')) return false;
  if (viewer.role === 'admin') return true;
  if (viewer.userId !== null) return viewer.userId === record.createdBy;
  return viewer.role === 'service' && record.createdBy === null && record.createdVia === 'mcp';
}

export function toJobView(record: JobRecord, opts: { viewer: JobPrincipal | null; queuePosition: number | null }): JobView {
  const params: JobView['params'] = {};
  if (typeof record.params.durationSec === 'number') params.durationSec = record.params.durationSec;
  if (typeof record.params.voice === 'string') params.voice = record.params.voice;
  if (typeof record.params.prompt === 'string') params.prompt = record.params.prompt.slice(0, PROMPT_MAX);
  const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
  return {
    id: record.id,
    kind: record.kind,
    topicId: record.topicId,
    topicCode: record.topicCode,
    sceneNumber: record.sceneNumber,
    state: record.state,
    step: record.step,
    steps: record.steps,
    progressPct: record.progressPct,
    queuePosition: record.state === 'queued' ? opts.queuePosition : null,
    attempt: record.attempt,
    maxAttempts: record.maxAttempts,
    provider: record.provider,
    paid: record.paid,
    providerAccepted: record.providerTaskId !== null || record.spentAt !== null,
    forced: record.forced,
    ...(record.chainId ? { chainId: record.chainId } : {}),
    dependsOn: record.dependsOn,
    resumedAfterRestart: record.resumedAfterRestart,
    cancelRequested: record.cancelRequestedAt !== null,
    canCancel: canCancel(record, opts.viewer),
    createdBy: { userId: record.createdBy, label: record.createdByLabel },
    // cancel_requested_by stores the canceller's display label; the id is known only when they are the starter.
    cancelledBy: record.cancelRequestedBy
      ? { userId: record.cancelRequestedBy === record.createdByLabel ? record.createdBy : null, label: record.cancelRequestedBy }
      : null,
    createdVia: record.createdVia,
    createdAt: record.createdAt.toISOString(),
    startedAt: iso(record.startedAt),
    finishedAt: iso(record.finishedAt),
    updatedAt: record.updatedAt.toISOString(),
    params,
    result: safeResult(record.kind, record.result, record.id),
    error: record.errorCode
      ? {
          code: record.errorCode,
          message: record.errorMessage ?? 'The job failed.',
          status: record.errorStatus,
          retryable: record.errorRetryable ?? false,
          correlationId: record.correlationId,
          attempts: record.attempt,
        }
      : null,
    artifactVersionId: record.artifactVersionId,
  };
}
