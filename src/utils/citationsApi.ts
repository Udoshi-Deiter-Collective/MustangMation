import { z } from 'zod';
import { StudioApiError } from './apiError';
import { newIdempotencyKey, studioRequest, type StudioRequestOptions } from './studioRequest';

export type FindCitationsMode = 'unsourced' | 'all';

const findCitationsResponseSchema = z.object({
  addedCount: z.number().int().nonnegative(),
  matchedStats: z.number().int().nonnegative(),
  totalTargetStats: z.number().int().nonnegative(),
});
export type FindCitationsResponse = z.infer<typeof findCitationsResponseSchema>;

export async function findCitations(
  topicId: number, mode: FindCitationsMode, options: StudioRequestOptions = {},
): Promise<FindCitationsResponse> {
  const data = await studioRequest<unknown>(
    `/api/topics/${topicId}/citations/find`, 'POST', { mode }, { idempotencyKey: newIdempotencyKey(), ...options },
  );
  const parsed = findCitationsResponseSchema.safeParse(data);
  if (!parsed.success) throw new StudioApiError('The studio returned an unexpected response.', { status: 0, code: 'BAD_RESPONSE' });
  return parsed.data;
}

export function findCitationsMessage(result: FindCitationsResponse): string {
  if (result.totalTargetStats === 0) return 'Every stat already has a source.';
  if (result.addedCount === 0) return 'No reliable sources were found. You can add one by hand.';
  const sources = `${result.addedCount} source${result.addedCount === 1 ? '' : 's'}`;
  return `Added ${sources} to ${result.matchedStats} of ${result.totalTargetStats} stat${result.totalTargetStats === 1 ? '' : 's'}.`;
}
