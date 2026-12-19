import { z } from 'zod';
import type { CaptionTimingsSaveRequest, CaptionTimingsView } from '../types/pipeline';
import type { RequalifyResult } from '../types/media';
import { StudioApiError } from './apiError';
import { newIdempotencyKey, studioRequest, type StudioRequestOptions } from './studioRequest';

type CallOptions = Pick<StudioRequestOptions, 'fetchImpl' | 'signal'>;

const captionWordSchema = z.object({ text: z.string(), start: z.number(), end: z.number() });
const baselineSource = z.enum(['flite', 'provider', 'estimated']);

export const captionTimingsViewSchema = z.object({
  topicId: z.number().int(),
  basis: z.string(),
  available: z.boolean(),
  unavailableReason: z.enum(['no_storyboard', 'no_narration', 'provider_pending']).nullable(),
  source: z.enum(['flite', 'provider', 'estimated', 'editor']),
  baselineSource,
  provider: z.enum(['deepgram', 'elevenlabs']).nullable(),
  words: z.array(captionWordSchema),
  baseline: z.array(captionWordSchema),
  durationSec: z.number(),
});

export const qaCheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  passed: z.boolean(),
  measured: z.string(),
  requirement: z.string(),
  group: z.enum(['format', 'measured']).optional(),
  status: z.enum(['pass', 'fail', 'not_measured', 'not_assessed']).optional(),
  detail: z.string().optional(),
  secondary: z.string().optional(),
});

export const mediaProbeReportSchema = z.object({
  filename: z.string(),
  sizeBytes: z.number(),
  durationSec: z.number(),
  width: z.number(),
  height: z.number(),
  fps: z.number(),
  videoCodec: z.string(),
  audioCodec: z.string().nullable(),
  videoBitrateMbps: z.number(),
  maxSilenceSec: z.number(),
  qaChecks: z.array(qaCheckSchema),
  qaSchema: z.literal('measured-1').optional(),
  passedAllHardChecks: z.boolean(),
});

export const requalifyResultSchema = z.object({
  report: mediaProbeReportSchema,
  versionId: z.number().int().nullable(),
});

function assertTopicId(topicId: number): void {
  if (!Number.isInteger(topicId)) throw new TypeError('topicId must be an integer');
}

function parseOrThrow<T>(schema: z.ZodType<unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new StudioApiError('The studio returned an unexpected media QA response.', { status: 502 });
  return result.data as T;
}

export async function fetchCaptionTimings(topicId: number, options: CallOptions = {}): Promise<CaptionTimingsView> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/caption-timings`, 'GET', undefined, options);
  return parseOrThrow<CaptionTimingsView>(captionTimingsViewSchema, data);
}

export async function saveCaptionTimings(
  topicId: number,
  request: CaptionTimingsSaveRequest,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<CaptionTimingsView> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/caption-timings`, 'PUT', request, { ...options, idempotencyKey });
  return parseOrThrow<CaptionTimingsView>(captionTimingsViewSchema, data);
}

/** Re-measures the existing master file locally (no provider cost). */
export async function requalifyMaster(
  topicId: number,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<RequalifyResult> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/master/requalify`, 'POST', {}, { ...options, idempotencyKey });
  return parseOrThrow<RequalifyResult>(requalifyResultSchema, data);
}
