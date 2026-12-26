/**
 * The one "Generate video" action: voiceover, picture and master as a single request with one price limit.
 *
 * Shared by Stage 3 and the server, so the page shows exactly what the server will do.
 */
import { z } from 'zod';
import type { JobView } from '../types/jobs';
import type { PictureKind } from '../types/pipeline';
import { isVideoModelId, type VideoModelId } from './wholeVideo';

export interface GenerateVideoRequest {
  topicId: number;
  picture: PictureKind;
  /** Left out: the best connected model. Ignored for drawn graphics. */
  model?: VideoModelId;
  /** Buys a new picture even when the current one still fits. */
  newPicture?: boolean;
}

export interface GenerateVideoSubmit extends GenerateVideoRequest {
  /** The most the picture may cost, as shown to the editor; null when only the provider knows its price. */
  maxUsd: number | null;
}

export const generatePlanSchema = z.object({
  picture: z.enum(['illustrated', 'presenter', 'drawn']),
  voiceover: z.object({ action: z.enum(['reuse', 'new']), provider: z.string() }),
  /** `reuse-if-fits`: the current picture is kept when it still matches the new voiceover, and bought again otherwise. */
  film: z.object({
    action: z.enum(['none', 'reuse', 'reuse-if-fits', 'new']),
    model: z.custom<VideoModelId>(isVideoModelId).nullable(),
    seconds: z.number().nullable(),
  }),
  /** The most the picture can cost: 0 when none is bought, null when only the provider knows. */
  maxUsd: z.number().nullable(),
  /** The length is the finished voiceover's; otherwise the longest one this format allows. */
  exact: z.boolean(),
  /** Why nothing can be generated, in words for the editor. */
  problem: z.string().nullable(),
});
export type GenerateVideoPlan = z.infer<typeof generatePlanSchema>;

export interface GenerateVideoResponse { jobs: JobView[] }
