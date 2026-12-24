import { z } from 'zod';
import type { ClaimsReview, FindCitationsRequest, FindCitationsResponse, LinkCheckResponse } from '../types/claims';
import type { TopicProvenance } from '../types/provenance';
import { StudioApiError } from './apiError';
import { topicProvenanceSchema } from './provenanceApi';
import { newIdempotencyKey, studioRequest, type StudioRequestOptions } from './studioRequest';
import { citationSchema } from './workspaceSchema';

type CallOptions = Pick<StudioRequestOptions, 'fetchImpl' | 'signal'>;

const claimPart = z.enum(['research', 'script', 'labels', 'package']);
const linkVerdict = z.enum([
  'ok', 'http_error', 'timeout', 'dns', 'blocked', 'tls', 'too_many_redirects', 'invalid', 'not_checked',
]);

const linkCheckViewSchema = z.object({
  url: z.string(),
  verdict: linkVerdict,
  status: z.number().nullable(),
  checkedAt: z.string().nullable(),
});

const claimFlagViewSchema = z.object({
  key: z.string(),
  source: z.enum(['lint', 'critic', 'package']),
  location: z.object({ kind: z.enum(['stat', 'script', 'beat', 'scene', 'label', 'package']), ref: z.string() }),
  locationLabel: z.string(),
  quote: z.string(),
  issue: z.string(),
  suggestion: z.string().nullable(),
  state: z.enum(['open', 'fixed', 'acknowledged']),
  acknowledgement: z.object({ reason: z.string(), byLabel: z.string(), at: z.string() }).nullable(),
});

// Citation urls come from the server but are rendered as links, so they are re-validated as http(s) here; one bad
// url rejects the whole response rather than reaching an href.
const claimsStatViewSchema = z.object({
  index: z.number().int(),
  value: z.string(),
  label: z.string(),
  citations: z.array(citationSchema),
  unsourced: z.boolean(),
});

const signOffDetailsSchema = z.object({
  parts: z.record(claimPart, z.string()),
  unsourcedStats: z.array(z.object({ index: z.number().int(), value: z.string(), label: z.string() })),
  acknowledgements: z.array(z.object({ key: z.string(), quote: z.string(), locationLabel: z.string(), reason: z.string() })),
  linkChecks: z.array(linkCheckViewSchema),
  citationCount: z.number().int(),
  fixedFlagCount: z.number().int(),
  skipped: z.boolean().optional(),
});

export const claimsReviewSchema = z.object({
  topicId: z.number().int(),
  topicCode: z.string(),
  hasContent: z.boolean(),
  revision: z.string().nullable(),
  stats: z.array(claimsStatViewSchema),
  flags: z.array(claimFlagViewSchema),
  openFlagCount: z.number().int(),
  unsourcedCount: z.number().int(),
  signedOff: z
    .object({ byLabel: z.string(), at: z.string(), revision: z.string(), current: z.boolean(), details: signOffDetailsSchema })
    .nullable(),
});

export const linkCheckResponseSchema = z.object({
  results: z.array(linkCheckViewSchema),
  summary: z.object({ ok: z.number().int(), dead: z.number().int(), notChecked: z.number().int() }),
});

export const findCitationsResponseSchema = z.object({
  review: claimsReviewSchema,
  addedCount: z.number().int().nonnegative(),
  matchedStats: z.number().int().nonnegative(),
  totalTargetStats: z.number().int().nonnegative(),
  provider: z.string().min(1),
  groundingStatus: z.enum(['grounded', 'no_sources']),
  linkChecks: z.array(linkCheckViewSchema),
});

const approvalResponseSchema = z.object({ provenance: topicProvenanceSchema });

function assertTopicId(topicId: number): void {
  if (!Number.isInteger(topicId)) throw new TypeError('topicId must be an integer');
}

function parseOrThrow<T>(schema: z.ZodType<unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new StudioApiError('The studio returned an unexpected claims response.', { status: 502 });
  return result.data as T;
}

export async function fetchClaimsReview(topicId: number, options: CallOptions = {}): Promise<ClaimsReview> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/claims`, 'GET', undefined, options);
  return parseOrThrow<ClaimsReview>(claimsReviewSchema, data);
}

/** A 429 with code LINK_CHECK_COOLDOWN surfaces as a StudioApiError; the caller shows the cooldown copy. */
export async function runLinkCheck(
  topicId: number,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<LinkCheckResponse> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/claims/link-check`, 'POST', {}, { ...options, idempotencyKey });
  return parseOrThrow<LinkCheckResponse>(linkCheckResponseSchema, data);
}

export async function saveClaimAcknowledgement(
  topicId: number,
  input: { key: string; reason: string },
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<ClaimsReview> {
  assertTopicId(topicId);
  // Only the two fields the server's strict schema accepts are sent, whatever the caller passes.
  const body = { key: input.key, reason: input.reason };
  const data = await studioRequest<unknown>(`/api/topics/${topicId}/claims/acknowledgements`, 'POST', body, { ...options, idempotencyKey });
  return parseOrThrow<ClaimsReview>(claimsReviewSchema, data);
}

export async function signOffClaims(
  topicId: number,
  revision: string,
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<TopicProvenance> {
  assertTopicId(topicId);
  const data = await studioRequest<unknown>(
    `/api/topics/${topicId}/approvals`, 'POST', { stage: 'claims', revision }, { ...options, idempotencyKey },
  );
  return parseOrThrow<{ provenance: TopicProvenance }>(approvalResponseSchema, data).provenance;
}

export async function findCitations(
  topicId: number,
  input: FindCitationsRequest = {},
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<FindCitationsResponse> {
  assertTopicId(topicId);
  const body: FindCitationsRequest = {};
  if (input.mode === 'unsourced' || input.mode === 'all') body.mode = input.mode;
  if (Array.isArray(input.statIndices) && input.statIndices.length > 0) body.statIndices = input.statIndices;
  const data = await studioRequest<unknown>(
    `/api/topics/${topicId}/claims/find-citations`,
    'POST',
    body,
    { ...options, idempotencyKey },
  );
  return parseOrThrow<FindCitationsResponse>(findCitationsResponseSchema, data);
}

export async function skipClaims(
  topicId: number,
  input: { revision?: string } = {},
  idempotencyKey: string = newIdempotencyKey(),
  options: CallOptions = {},
): Promise<TopicProvenance> {
  assertTopicId(topicId);
  const body = input.revision ? { revision: input.revision } : {};
  const data = await studioRequest<unknown>(
    `/api/topics/${topicId}/claims/skip`,
    'POST',
    body,
    { ...options, idempotencyKey },
  );
  return parseOrThrow<{ provenance: TopicProvenance }>(approvalResponseSchema, data).provenance;
}
