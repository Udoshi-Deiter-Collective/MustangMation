import type { JobKind, JobListResponse, JobSubmitResponse, JobView } from '../../src/types/jobs';
import { JOB_STEPS } from '../../src/types/jobs';
import type { GenerateVideoPlan, GenerateVideoResponse } from '../../src/utils/generateVideo';
import { PRESENTER_MODEL_IDS, VIDEO_MODELS, VIDEO_MODEL_IDS, isVideoModelId } from '../../src/utils/wholeVideo';
import { recordAudit, type AuditActor } from '../auth/audit';
import type { Sql, TxSql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { assertEncoderReady } from '../masterEncoder';
import { jobFingerprint } from '../provenance/revisions';
import { jobConfig, type JobConfig } from './config';
import { jobError } from './errors';
import { createJobHandlers } from './handlers';
import {
  blockedDependents, cancelBlockedDependents, enqueueJob, getJob, listJobs, queuePositions, requestCancel,
  type EnqueueResult, type JobRecord, type NewJob,
} from './repository';
import { parseGenerateRequest, parseGenerateSubmit, planGenerateVideo, type PlanDeps } from './generateVideoPlan';
import { randomUUID } from 'node:crypto';
import { currentJobRuntime } from './runtime';
import type { DeferredInputs, JobHandler, JobHandlerRegistry, JobPrincipal, JobSubmitInput, PreparedJob } from './types';
import { toJobView } from './views';

export interface JobService {
  planVideo(input: unknown): Promise<GenerateVideoPlan>;
  /** Voiceover, picture and master behind one confirmation; steps that are already current are left out. */
  generateVideo(input: unknown, principal: JobPrincipal, opts?: { correlationId?: string | null }): Promise<GenerateVideoResponse>;
  submit(input: unknown, principal: JobPrincipal, opts?: { correlationId?: string | null }): Promise<JobSubmitResponse>;
  cancel(jobId: string, principal: JobPrincipal, opts?: { correlationId?: string | null }): Promise<{ job: JobView; effect: 'cancelled_queued' | 'requested' }>;
  retry(jobId: string, principal: JobPrincipal, body: { confirmPaid?: boolean }, opts?: { correlationId?: string | null }): Promise<JobSubmitResponse>;
  get(jobId: string, viewer: JobPrincipal | null): Promise<JobView>;
  list(viewer: JobPrincipal | null, opts?: { before?: string; topicId?: number }): Promise<JobListResponse>;
  wait(jobId: string, timeoutMs: number, viewer: JobPrincipal | null, signal?: AbortSignal): Promise<JobView>;
}

const KINDS: readonly JobKind[] = ['render', 'tts', 'scene_clip', 'video'];
const CHOOSE_KIND = 'Choose a job kind: render, tts, scene_clip or video.';
const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const;
const PROMPT_MAX = 1000;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

type PrepareFn = (input: JobSubmitInput, principal: JobPrincipal, opts?: { afterVoiceover?: { fingerprint: string } }) => Promise<PreparedJob>;

function bad(message: string): never {
  throw jobError(400, 'VALIDATION', message);
}

function parseInput(raw: unknown): JobSubmitInput {
  if (typeof raw !== 'object' || raw === null) return bad(CHOOSE_KIND);
  const o = raw as Record<string, unknown>;
  if (typeof o.kind !== 'string' || !(KINDS as readonly string[]).includes(o.kind)) return bad(CHOOSE_KIND);
  if (typeof o.topicId !== 'number' || !Number.isInteger(o.topicId) || o.topicId < 0) return bad('Choose a valid topic.');
  const input: JobSubmitInput = { kind: o.kind as JobKind, topicId: o.topicId };
  if (o.sceneNumber !== undefined) {
    if (typeof o.sceneNumber !== 'number' || !Number.isInteger(o.sceneNumber) || o.sceneNumber < 1 || o.sceneNumber > 100) return bad('Choose a valid scene number.');
    input.sceneNumber = o.sceneNumber;
  }
  if (o.prompt !== undefined) {
    if (typeof o.prompt !== 'string' || o.prompt.length > PROMPT_MAX) return bad(`The prompt must be at most ${PROMPT_MAX} characters.`);
    input.prompt = o.prompt;
  }
  if (o.model !== undefined) {
    if (input.kind !== 'video' || !isVideoModelId(o.model)) return bad(`Choose a video model: ${[...VIDEO_MODEL_IDS, ...PRESENTER_MODEL_IDS].join(', ')}.`);
    input.model = o.model;
  }
  if (o.voice !== undefined) {
    if (typeof o.voice !== 'string' || !(VOICES as readonly string[]).includes(o.voice)) return bad(`Choose a voice: ${VOICES.join(', ')}.`);
    input.voice = o.voice;
  }
  if (o.force !== undefined) {
    if (typeof o.force !== 'boolean') return bad('force must be true or false.');
    input.force = o.force;
  }
  if (o.then !== undefined) {
    if (o.then !== 'render' || input.kind !== 'tts') return bad('Only a voiceover can be followed by a render.');
    input.then = 'render';
  }
  return input;
}

function actorOf(p: JobPrincipal): AuditActor {
  if (p.userId === null || p.role === 'service') return { kind: 'service' };
  return { kind: 'user', userId: p.userId, displayName: p.label, role: p.role };
}

function fromEnqueue(r: EnqueueResult): { job: JobRecord; deduplicated: JobSubmitResponse['deduplicated'] } {
  return { job: r.job, deduplicated: r.status === 'existing_active' ? 'running' : r.status === 'existing_succeeded' ? 'succeeded' : null };
}

export function createJobService(deps: { sql: Sql; handlers: JobHandlerRegistry; config: JobConfig; dataDir?: string; plan?: Pick<PlanDeps, 'routing' | 'ready'> }): JobService {
  const { sql, handlers, config } = deps;
  const planDeps: PlanDeps = { sql, dataDir: deps.dataDir, renderEngine: config.renderEngine, ...deps.plan };

  const handlerFor = (kind: JobKind): JobHandler => {
    const h = handlers[kind];
    if (!h) throw jobError(400, 'VALIDATION', CHOOSE_KIND);
    return h;
  };

  async function view(record: JobRecord, viewer: JobPrincipal | null): Promise<JobView> {
    const positions = record.state === 'queued' ? await queuePositions(sql, [record]) : new Map<string, number>();
    return toJobView(record, { viewer, queuePosition: positions.get(record.id) ?? null });
  }

  function baseJob(prepared: PreparedJob, kind: JobKind, principal: JobPrincipal, correlationId: string | null | undefined): NewJob {
    return {
      // The account workspace of the request or MCP call; the runtime executes the job there.
      workspaceId: workspaceId(),
      kind,
      topicId: prepared.topicId,
      topicCode: prepared.topicCode,
      sceneNumber: prepared.sceneNumber,
      fingerprint: jobFingerprint(kind, prepared.topicCode, prepared.fingerprintInputs),
      serialKey: prepared.serialKey,
      forced: false,
      paid: prepared.paid,
      provider: prepared.provider,
      params: prepared.params,
      steps: prepared.steps,
      maxAttempts: config.retry.maxAttempts,
      dependsOn: null,
      createdBy: principal.userId,
      createdByLabel: principal.label,
      createdVia: principal.via,
      correlationId: correlationId ?? null,
    };
  }

  async function enqueueWith(handler: JobHandler, job: NewJob, onCreated?: (tx: TxSql, created: JobRecord) => Promise<void>): Promise<EnqueueResult> {
    const result = await enqueueJob(sql, job, { reuseSucceeded: (existing) => handler.reuseSucceeded(existing), onCreated });
    if (result.status === 'created') currentJobRuntime()?.kick(job.kind);
    return result;
  }

  /** A copy of a job that will run again; `resume` keeps the provider task it already paid for. */
  function copyOf(old: JobRecord, principal: JobPrincipal, correlationId: string | null | undefined, resume: boolean): NewJob {
    return {
      chainId: old.chainId, workspaceId: old.workspaceId, kind: old.kind, topicId: old.topicId, topicCode: old.topicCode, sceneNumber: old.sceneNumber, fingerprint: old.fingerprint,
      serialKey: old.serialKey, forced: false, paid: old.paid, provider: old.provider, params: old.params, steps: old.steps,
      maxAttempts: config.retry.maxAttempts, dependsOn: null, createdBy: principal.userId, createdByLabel: principal.label,
      createdVia: principal.via, correlationId: correlationId ?? null, providerTaskId: resume ? old.providerTaskId : null,
      providerUploads: resume ? old.providerUploads : [],
    };
  }

  /** Queues a step behind another. An earlier success never answers for it: what it needs is only known when it starts. */
  async function enqueueDeferred(job: NewJob): Promise<JobRecord> {
    const result = await enqueueJob(sql, job, { reuseSucceeded: () => false });
    if (result.status === 'created') currentJobRuntime()?.kick(job.kind);
    return result.job;
  }

  /** Retrying a step also queues the later steps that never started because of it. */
  async function requeueDependents(old: JobRecord, replacement: JobRecord, principal: JobPrincipal, correlationId: string | null | undefined): Promise<JobRecord | null> {
    let first: JobRecord | null = null;
    for (const blocked of await blockedDependents(sql, old)) {
      const fingerprint = jobFingerprint(blocked.kind, blocked.topicCode, { after: replacement.id, params: blocked.params });
      const job = await enqueueDeferred({ ...copyOf(blocked, principal, correlationId, false), fingerprint, dependsOn: replacement.id });
      await requeueDependents(blocked, job, principal, correlationId);
      first ??= job;
    }
    return first;
  }

  return {
    async planVideo(raw) {
      return (await planGenerateVideo(planDeps, parseGenerateRequest(raw))).plan;
    },

    async generateVideo(raw, principal, opts = {}) {
      const input = parseGenerateSubmit(raw);
      const { topicId, picture } = input;
      const { plan, topicCode, run } = await planGenerateVideo(planDeps, input);
      if (plan.problem) throw jobError(400, 'VALIDATION', plan.problem);
      if (picture === 'drawn' && config.renderEngine === 'canvas' && run.stage3?.scenes.some(s=>s.panel)) {
        throw jobError(400, 'VALIDATION', 'The canvas renderer cannot show storyboard illustrations. Ask an administrator to remove RENDER_ENGINE=canvas.');
      }
      if (run.stage4?.pictureKind !== picture) throw jobError(409, 'RUN_CHANGED', 'The picture choice was not saved yet. Try again.');
      const costsMore = plan.maxUsd === null ? input.maxUsd !== null : input.maxUsd !== null && plan.maxUsd > input.maxUsd;
      if (costsMore || (input.maxUsd === null && plan.maxUsd !== null && plan.maxUsd > 0)) {
        throw jobError(409, 'RUN_CHANGED', 'The price changed since it was shown. Check it, then confirm again.');
      }
      // A failed retry may have finished just before its queued dependencies were swept.
      await cancelBlockedDependents(sql);
      const active = (await listJobs(sql, { workspaceId: workspaceId(), scope: 'active', topicId })).jobs.filter((j) => j.kind !== 'scene_clip');
      if (active.length > 0) throw jobError(409, 'RUN_CHANGED', 'A video is already being generated for this topic. Wait for it, or cancel it first.');
      await assertEncoderReady(config.renderEngine, 'pending');

      const chainId = randomUUID();
      const jobs: JobRecord[] = [];
      if (plan.voiceover.action === 'new') {
        const handler = handlerFor('tts');
        const prepared = await handler.prepare({ kind: 'tts', topicId }, principal);
        const made = await enqueueWith(handler, { ...baseJob(prepared, 'tts', principal, opts.correlationId), chainId });
        if (made.status === 'existing_succeeded') {
          // That take is the one that cannot time the video, or it would have been reused.
          const again = await enqueueWith(handler, { ...baseJob(prepared, 'tts', principal, opts.correlationId), chainId, forced: true });
          jobs.push(again.job);
        } else {
          jobs.push(made.job);
        }
      }
      const later = (kind: 'video' | 'render', deferred: DeferredInputs, job: Partial<PreparedJob>): NewJob => {
        const after = jobs.at(-1)?.id ?? null;
        const params = { ...job.params, deferred };
        return {
          ...baseJob({
            topicId, topicCode, sceneNumber: null, fingerprintInputs: { after, params }, serialKey: `${kind}:${topicCode}`,
            paid: false, provider: null, steps: [...JOB_STEPS[kind]], ...job, params,
          }, kind, principal, opts.correlationId),
          chainId, forced: deferred.fresh, dependsOn: after,
        };
      };
      const { action, model } = plan.film;
      if (model && (action === 'new' || action === 'reuse-if-fits')) {
        jobs.push(await enqueueDeferred(later('video', { maxUsd: input.maxUsd, fresh: input.newPicture === true }, {
          params: { model }, paid: true, provider: VIDEO_MODELS[model].provider,
        })));
      }
      jobs.push(await enqueueDeferred(later('render', { maxUsd: null, fresh: true }, {})));
      // A first step that failed before the later ones were queued would leave them waiting for the next sweep.
      await cancelBlockedDependents(sql);
      return { jobs: await Promise.all(jobs.map((job) => view(job, principal))) };
    },

    async submit(raw, principal, opts = {}) {
      const input = parseInput(raw);
      const handler = handlerFor(input.kind);
      const prepared = await handler.prepare(input, principal);
      const job = { ...baseJob(prepared, input.kind, principal, opts.correlationId), forced: Boolean(input.force) };
      const onCreated = input.force
        ? (tx: TxSql, created: JobRecord) =>
            recordAudit(tx, {
              action: 'job.new_take',
              outcome: 'success',
              actor: actorOf(principal),
              target: { type: 'job', id: created.id, label: `${created.kind} ${created.topicCode}` },
              correlationId: opts.correlationId ?? null,
              details: { kind: created.kind, jobId: created.id },
            })
        : undefined;
      const renderHandler = input.then === 'render' ? handlerFor('render') : null;
      const prepareRender = (afterVoiceover: { fingerprint: string } | undefined): Promise<PreparedJob> =>
        (renderHandler!.prepare as PrepareFn).call(renderHandler, { kind: 'render', topicId: input.topicId }, principal, afterVoiceover ? { afterVoiceover } : undefined);
      // WR-06: validate the render (approved, valid storyboard) before the paid voiceover is queued, so a refused chain
      // never leaves a voiceover job behind that runs and charges while the client was told the submission failed.
      const pendingRender = renderHandler ? await prepareRender({ fingerprint: job.fingerprint }) : null;
      const first = fromEnqueue(await enqueueWith(handler, job, onCreated));
      let chained: JobRecord | null = null;
      if (renderHandler && pendingRender) {
        // A voiceover that is already current needs no wait; otherwise the render waits for it and never runs if it fails (D-15).
        const voiceoverPending = first.deduplicated !== 'succeeded';
        const renderPrepared = voiceoverPending ? pendingRender : await prepareRender(undefined);
        const renderJob = baseJob(renderPrepared, 'render', principal, opts.correlationId);
        if (voiceoverPending) {
          renderJob.dependsOn = first.job.id;
          renderJob.step = 'waiting_dependency';
        }
        chained = (await enqueueWith(renderHandler, renderJob)).job;
      }
      return {
        job: await view(first.job, principal),
        deduplicated: first.deduplicated,
        chained: chained ? await view(chained, principal) : null,
      };
    },

    async cancel(jobId, principal, opts = {}) {
      const scope = workspaceId();
      const found = await getJob(sql, jobId, scope);
      if (!found) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
      if (TERMINAL.has(found.state)) throw jobError(409, 'JOB_ALREADY_FINISHED', 'This job already finished, so there was nothing to cancel.');
      const owner = principal.userId !== null && principal.userId === found.createdBy;
      const serviceOwner = principal.role === 'service' && found.createdBy === null && found.createdVia === 'mcp';
      if (principal.role !== 'admin' && !owner && !serviceOwner) {
        throw jobError(403, 'JOB_CANCEL_FORBIDDEN', 'Only the person who started this job or an admin can cancel it.');
      }
      // The canceller's label is stored in cancel_requested_by and surfaces as JobView.cancelledBy.
      const result = await requestCancel(sql, jobId, scope, principal.label, (tx, job, effect) =>
        recordAudit(tx, {
          action: 'job.cancelled',
          outcome: 'success',
          actor: actorOf(principal),
          target: { type: 'job', id: job.id, label: `${job.kind} ${job.topicCode}` },
          correlationId: opts.correlationId ?? null,
          details: { kind: job.kind, topicCode: job.topicCode, effect, providerAccepted: job.providerTaskId !== null || job.spentAt !== null },
        }),
      );
      if (!result) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
      if (result.effect === 'already_finished') throw jobError(409, 'JOB_ALREADY_FINISHED', 'This job already finished, so there was nothing to cancel.');
      if (result.effect === 'requested') currentJobRuntime()?.cancelLocal(jobId);
      else await cancelBlockedDependents(sql);
      return { job: await view(result.job, principal), effect: result.effect };
    },

    async retry(jobId, principal, body, opts = {}) {
      const old = await getJob(sql, jobId, workspaceId());
      if (!old) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
      if (old.state !== 'failed' && old.state !== 'interrupted') throw jobError(409, 'JOB_NOT_RETRYABLE', 'Only failed or interrupted jobs can be retried.');
      // A known provider task is resumed (polled/downloaded), never submitted again.
      const resume = old.providerTaskId !== null && old.artifactVersionId === null;
      // Any retry that submits paid work again after the provider may have started or charged it (interrupted, spent_at
      // recorded, or a task id that will not be resumed) is a deliberate, warned and audited action (D-06, D-07; WR-05).
      const handler = handlerFor(old.kind);
      const paysAgain = !resume || handler.chargesOnResume?.(old) === true;
      const needsConfirm = old.paid && paysAgain && (old.state === 'interrupted' || old.spentAt !== null || old.providerTaskId !== null);
      if (needsConfirm && !body.confirmPaid) {
        throw jobError(409, 'JOB_RETRY_CONFIRM_REQUIRED', 'Retrying could charge twice because the provider may already have started this work. Confirm to retry.');
      }
      const job = copyOf(old, principal, opts.correlationId, resume);
      const onCreated = needsConfirm
        ? (tx: TxSql, created: JobRecord) =>
            recordAudit(tx, {
              action: 'job.retried',
              outcome: 'success',
              actor: actorOf(principal),
              target: { type: 'job', id: created.id, label: `${created.kind} ${created.topicCode}` },
              correlationId: opts.correlationId ?? null,
              details: { kind: created.kind, jobId: created.id, retriedJobId: old.id },
            })
        : undefined;
      const r = fromEnqueue(await enqueueWith(handler, job, onCreated));
      const next = await requeueDependents(old, r.job, principal, opts.correlationId);
      return { job: await view(r.job, principal), deduplicated: r.deduplicated, chained: next ? await view(next, principal) : null };
    },

    async get(jobId, viewer) {
      const found = await getJob(sql, jobId, workspaceId());
      if (!found) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
      return view(found, viewer);
    },

    async list(viewer, opts = {}) {
      const scope = workspaceId();
      const [active, recent] = await Promise.all([
        listJobs(sql, { workspaceId: scope, scope: 'active', topicId: opts.topicId }),
        listJobs(sql, { workspaceId: scope, scope: 'recent', topicId: opts.topicId, before: opts.before }),
      ]);
      const positions = await queuePositions(sql, active.jobs);
      return {
        active: active.jobs.map((j) => toJobView(j, { viewer, queuePosition: positions.get(j.id) ?? null })),
        recent: recent.jobs.map((j) => toJobView(j, { viewer, queuePosition: null })),
        olderCursor: recent.olderCursor,
      };
    },

    async wait(jobId, timeoutMs, viewer, signal) {
      const deadline = Date.now() + Math.max(0, timeoutMs);
      const interval = Math.min(500, Math.max(20, Math.floor(timeoutMs / 8)));
      const scope = workspaceId();
      for (;;) {
        const found = await getJob(sql, jobId, scope);
        if (!found) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
        const remaining = deadline - Date.now();
        if (TERMINAL.has(found.state) || remaining <= 0 || signal?.aborted) return view(found, viewer);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, Math.min(interval, remaining));
          function done(): void {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
          }
          signal?.addEventListener('abort', done, { once: true });
        });
      }
    },
  };
}

const services = new WeakMap<Sql, JobService>();

export function jobServiceFor(sql: Sql, dataDir?: string): JobService {
  let svc = services.get(sql);
  if (!svc) {
    const config = jobConfig();
    svc = createJobService({ sql, handlers: createJobHandlers({ sql, dataDir, config }), config, dataDir });
    services.set(sql, svc);
  }
  return svc;
}
