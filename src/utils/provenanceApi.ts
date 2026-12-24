import { z } from 'zod';
import type { ApprovalRequest, TopicProvenance } from '../types/provenance';
import { StudioApiError } from './apiError';
import { newIdempotencyKey, studioRequest, type StudioRequestOptions } from './studioRequest';

const stageSchema = z.enum(['storyboard', 'voiceover', 'master', 'claims']);

const reasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('narration_changed'), scenes: z.array(z.number().int()) }),
  z.object({ kind: z.literal('captions_changed') }),
  z.object({ kind: z.literal('visuals_changed') }),
  z.object({ kind: z.literal('storyboard_changed') }),
  z.object({ kind: z.literal('voiceover_replaced') }),
  z.object({ kind: z.literal('master_replaced') }),
  z.object({ kind: z.literal('claims_changed'), parts: z.array(z.enum(['research', 'script', 'labels', 'package'])).max(4) }),
]);

const nodeSchema = z.object({
  stage: stageSchema,
  state: z.enum(['approved', 'needs_reapproval', 'not_approved', 'waiting', 'skipped']),
  currentRevision: z.string().nullable(),
  approvedRevision: z.string().nullable(),
  approvedBy: z.object({ userId: z.string().nullable(), label: z.string() }).nullable(),
  approvedAt: z.string().nullable(),
  legacy: z.boolean(),
  reasons: z.array(reasonSchema),
  waitingOn: stageSchema.nullable(),
  canApprove: z.boolean(),
  blockedReason: z.string().nullable(),
});

const versionSchema = z.object({
  id: z.number().int(),
  kind: z.enum(['master', 'voiceover', 'clip', 'video']),
  sceneNumber: z.number().int().nullable(),
  version: z.number().int(),
  filename: z.string(),
  downloadUrl: z.string().nullable(),
  status: z.enum(['pending', 'active', 'superseded', 'failed', 'cancelled', 'purged']),
  legacy: z.boolean(),
  published: z.boolean(),
  passedQa: z.boolean().nullable(),
  createdAt: z.string(),
  createdBy: z.string(),
  jobId: z.string().nullable(),
  fingerprint: z.string().nullable(),
  storyboardRevision: z.string().nullable(),
  voiceoverRevision: z.string().nullable(),
  captionRevision: z.string().nullable(),
  visualRevision: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  supersededAt: z.string().nullable(),
  purgedAt: z.string().nullable(),
  deletedBy: z.string().nullable().optional(),
});

export const topicProvenanceSchema = z.object({
  topicId: z.number().int(),
  topicCode: z.string(),
  chain: z.array(nodeSchema),
  versions: z.array(versionSchema),
  narration: z.object({
    activeVoiceoverVersionId: z.number().int().nullable(),
    current: z.boolean(),
    changedScenes: z.array(z.number().int()),
    legacy: z.boolean(),
  }),
  masterCurrent: z.boolean().nullable(),
  visuals: z.object({
    mode: z.enum(['video', 'clips', 'studio']),
    clips: z.array(z.object({
      sceneNumber: z.number().int(),
      versionId: z.number().int(),
      downloadUrl: z.string().nullable(),
      provider: z.string().nullable(),
      state: z.enum(['current', 'stale', 'preview']),
    })),
    videoTakes: z.array(z.object({
      versionId: z.number().int(),
      version: z.number().int(),
      downloadUrl: z.string().nullable(),
      model: z.string().nullable(),
      createdAt: z.string(),
      selected: z.boolean(),
      state: z.enum(['current', 'stale']),
    })),
    blockedReason: z.string().nullable(),
  }).optional(),
  revisions: z
    .object({
      storyboard: z.string(),
      storyboardApproval: z.string(),
      narration: z.string(),
      captions: z.string(),
      visuals: z.string(),
      voiceoverFingerprint: z.string(),
    })
    .nullable(),
});

const approvalResponseSchema = z.object({ provenance: topicProvenanceSchema });

function assertTopicId(topicId: number): void {
  if (!Number.isInteger(topicId)) throw new TypeError('topicId must be an integer');
}

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new StudioApiError('The studio returned an unexpected provenance response.', { status: 502 });
  }
  return result.data;
}

export async function fetchTopicProvenance(topicId: number, options: StudioRequestOptions = {}): Promise<TopicProvenance> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/provenance`, 'GET', undefined, options);
  return parseOrThrow(topicProvenanceSchema, data);
}

export async function approveStageApi(
  topicId: number,
  request: ApprovalRequest,
  idempotencyKey: string = newIdempotencyKey(),
  options: StudioRequestOptions = {},
): Promise<TopicProvenance> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/approvals`, 'POST', request, { ...options, idempotencyKey });
  return parseOrThrow(approvalResponseSchema, data).provenance;
}

/** Makes an earlier generated video the one the finished video uses. Free. */
export async function selectVideoTakeApi(topicId: number, versionId: number, options: StudioRequestOptions = {}): Promise<TopicProvenance> {
  assertTopicId(topicId);
  if (!Number.isInteger(versionId)) throw new TypeError('versionId must be an integer');
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/video-takes/${versionId}/select`, 'POST', {}, options);
  return parseOrThrow(approvalResponseSchema, data).provenance;
}

/** Deletes one master version's file for good. Its row stays in the version history. */
export async function deleteVersionApi(topicId: number, versionId: number, options: StudioRequestOptions = {}): Promise<void> {
  assertTopicId(topicId);
  if (!Number.isInteger(versionId)) throw new TypeError('versionId must be an integer');
  await studioRequest<unknown>(`/api/topics/${topicId}/versions/${versionId}`, 'DELETE', undefined, options);
}
