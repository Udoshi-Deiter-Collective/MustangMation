/** Fixes a waiting job's real inputs once the job before it has finished, and never lets it cost more than was confirmed. */
import { z } from 'zod';
import type { Sql } from '../db/pool';
import { jobFingerprint } from '../provenance/revisions';
import { jobError } from './errors';
import { fixDeferredInputs, type JobRecord } from './repository';
import { LeaseLostError, type DeferredInputs, type JobHandler, type JobHandlerResult, type JobPrincipal } from './types';
import { isVideoModelId } from '../../src/utils/wholeVideo';

const deferredSchema: z.ZodType<DeferredInputs> = z.object({ maxUsd: z.number().nullable(), fresh: z.boolean() });

interface Started { job: JobRecord; done: JobHandlerResult | null }

const usd = (amount: number): string => `$${amount.toFixed(2)}`;

export async function startDeferred(input: { sql: Sql; instanceId: string; handler: JobHandler; job: JobRecord }): Promise<Started> {
  const { sql, instanceId, handler, job } = input;
  if (job.params.deferred === undefined) return { job, done: null };
  const { maxUsd, fresh } = deferredSchema.parse(job.params.deferred);
  const done = fresh ? null : await handler.currentResult?.(job) ?? null;
  if (done) return { job, done };

  const principal: JobPrincipal = { userId: job.createdBy, label: job.createdByLabel, role: 'editor', via: job.createdVia };
  const { model } = job.params;
  const prepared = await handler.prepare({ kind: job.kind, topicId: job.topicId, ...(isVideoModelId(model) ? { model } : {}) }, principal);
  const price = prepared.paid ? handler.estimateUsd?.(prepared) ?? null : null;
  if (maxUsd !== null && price !== null && price > maxUsd) {
    throw jobError(409, 'VALIDATION', `This would cost about ${usd(price)}, more than the ${usd(maxUsd)} you confirmed, so nothing was bought. Generate the video again to see the new price.`);
  }
  const fixed = await fixDeferredInputs(sql, job.id, instanceId, {
    fingerprint: jobFingerprint(job.kind, prepared.topicCode, prepared.fingerprintInputs),
    paid: prepared.paid, provider: prepared.provider, params: prepared.params, steps: prepared.steps,
  });
  if (!fixed) throw new LeaseLostError();
  return { job: fixed, done: null };
}
