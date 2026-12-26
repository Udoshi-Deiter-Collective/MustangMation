import { z } from 'zod';
import { StudioApiError } from './apiError';
import { IDEMPOTENCY_HEADER } from '../types/storage';
import { newIdempotencyKey, studioRequest, studioUserHeaders, type StudioRequestOptions } from './studioRequest';
import {
  generatePlanSchema, type GenerateVideoPlan, type GenerateVideoRequest, type GenerateVideoResponse, type GenerateVideoSubmit,
} from './generateVideo';
import type {
  JobListResponse,
  JobResult,
  JobRetryRequest,
  JobSubmitRequest,
  JobSubmitResponse,
  JobView,
} from '../types/jobs';

type CallOptions = Pick<StudioRequestOptions, 'fetchImpl' | 'signal'>;

const jobKind = z.enum(['render', 'tts', 'scene_clip', 'video']);
const jobState = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
const jobStep = z.enum([
  'waiting_dependency',
  'queued',
  'narration',
  'captions',
  'encoding',
  'qa_checks',
  'synthesizing',
  'fitting',
  'saving',
  'submitted',
  'processing',
  'downloading',
]);

const jobErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  status: z.number().nullable(),
  retryable: z.boolean(),
  correlationId: z.string().nullable(),
  attempts: z.number(),
});

// The result payload is produced by the server from typed media results; only its discriminant is checked here.
const jobResultSchema = z.custom<JobResult>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    ['render', 'tts', 'scene_clip', 'video'].includes((value as { kind?: unknown }).kind as string),
  'invalid job result',
);

export const jobViewSchema = z.object({
  id: z.string(),
  kind: jobKind,
  topicId: z.number(),
  topicCode: z.string(),
  sceneNumber: z.number().nullable(),
  state: jobState,
  step: jobStep,
  steps: z.array(jobStep),
  progressPct: z.number().nullable(),
  queuePosition: z.number().nullable(),
  attempt: z.number(),
  maxAttempts: z.number(),
  provider: z.string().nullable(),
  paid: z.boolean(),
  providerAccepted: z.boolean(),
  forced: z.boolean(),
  dependsOn: z.string().nullable(),
  resumedAfterRestart: z.boolean(),
  cancelRequested: z.boolean(),
  canCancel: z.boolean(),
  createdBy: z.object({ userId: z.string().nullable(), label: z.string() }),
  cancelledBy: z.object({ userId: z.string().nullable(), label: z.string() }).nullable(),
  createdVia: z.enum(['ui', 'mcp', 'api', 'adoption']),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  updatedAt: z.string(),
  params: z.object({
    durationSec: z.number().optional(),
    voice: z.string().optional(),
    prompt: z.string().optional(),
  }),
  result: jobResultSchema.nullable(),
  error: jobErrorSchema.nullable(),
  artifactVersionId: z.number().nullable(),
});

export const jobListSchema = z.object({
  active: z.array(jobViewSchema),
  recent: z.array(jobViewSchema),
  olderCursor: z.string().nullable(),
});

export const jobSubmitSchema = z.object({
  job: jobViewSchema,
  deduplicated: z.enum(['running', 'succeeded']).nullable(),
  chained: jobViewSchema.nullable(),
});

const jobEnvelopeSchema = z.object({ job: jobViewSchema });
const jobCancelSchema = z.object({ job: jobViewSchema, effect: z.enum(['cancelled_queued', 'requested']) });

function parse<T>(schema: z.ZodType<unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new StudioApiError('The studio returned an unexpected job response.', { status: 502 });
  return result.data as T;
}

export async function listJobsApi(
  opts: { before?: string; topicId?: number } = {},
  options: CallOptions = {},
): Promise<JobListResponse> {
  const query = new URLSearchParams();
  if (opts.before !== undefined) query.set('before', opts.before);
  if (opts.topicId !== undefined) query.set('topicId', String(opts.topicId));
  const qs = query.toString();
  const data = await studioRequest<unknown>(qs ? `/api/jobs?${qs}` : '/api/jobs', 'GET', undefined, options);
  return parse<JobListResponse>(jobListSchema, data);
}

export async function getJobApi(jobId: string, options: CallOptions = {}): Promise<JobView> {
  const data = await studioRequest<unknown>(`/api/jobs/${encodeURIComponent(jobId)}`, 'GET', undefined, options);
  return parse<{ job: JobView }>(jobEnvelopeSchema, data).job;
}

export async function submitJobApi(
  request: JobSubmitRequest,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<JobSubmitResponse> {
  const data = await studioRequest<unknown>('/api/jobs', 'POST', request, { ...options, idempotencyKey });
  return parse<JobSubmitResponse>(jobSubmitSchema, data);
}

export async function planVideoApi(request: GenerateVideoRequest, options: CallOptions = {}): Promise<GenerateVideoPlan> {
  const data = await studioRequest<unknown>('/api/jobs/generate-video/plan', 'POST', request, options);
  return parse<{ plan: GenerateVideoPlan }>(z.object({ plan: generatePlanSchema }), data).plan;
}

export async function generateVideoApi(
  request: GenerateVideoSubmit, idempotencyKey: string = newIdempotencyKey(), options: CallOptions = {},
): Promise<GenerateVideoResponse> {
  const data = await studioRequest<unknown>('/api/jobs/generate-video', 'POST', request, { ...options, idempotencyKey });
  return parse<GenerateVideoResponse>(z.object({ jobs: z.array(jobViewSchema) }), data);
}

/** The image itself is the body; the server checks what it really is. */
export async function uploadPresenterImageApi(topicCode: string, file: File): Promise<void> {
  const url = `/api/media/presenter-image/${encodeURIComponent(topicCode)}`;
  const response = await fetch(url, {
    method: 'POST', body: file, credentials: 'same-origin',
    headers: { 'X-Studio-Request': '1', ...studioUserHeaders(url), [IDEMPOTENCY_HEADER]: newIdempotencyKey(), 'Content-Type': file.type || 'application/octet-stream' },
  });
  if (response.ok) return;
  const data = await response.json().catch(() => ({})) as { error?: string };
  throw new StudioApiError(data.error ?? 'Could not upload the image.', { status: response.status, correlationId: response.headers.get('X-Correlation-Id') ?? undefined });
}

export async function cancelJobApi(
  jobId: string,
  options: CallOptions = {},
): Promise<{ job: JobView; effect: 'cancelled_queued' | 'requested' }> {
  const data = await studioRequest<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, 'POST', undefined, options);
  return parse<{ job: JobView; effect: 'cancelled_queued' | 'requested' }>(jobCancelSchema, data);
}

export async function retryJobApi(
  jobId: string,
  body: JobRetryRequest,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<JobSubmitResponse> {
  const data = await studioRequest<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, 'POST', body, {
    ...options,
    idempotencyKey,
  });
  return parse<JobSubmitResponse>(jobSubmitSchema, data);
}
