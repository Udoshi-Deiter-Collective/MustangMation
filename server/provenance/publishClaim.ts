/**
 * Holds a master while it is being sent to a platform. A post takes minutes and the version is only marked published
 * once the platform answers, so without this a delete in between would remove the file mid-upload, or remove the file
 * of a post that then succeeds. Claims live on the version row: publishing and deleting both lock it.
 */
import { randomUUID } from 'node:crypto';
import type { PublishReceipt } from '../../src/types/pipeline';
import type { Sql } from '../db/pool';
import { json } from '../db/runRows';
import { workspaceId } from '../db/workspaceScope';
import { getLogger, logSwallowedError } from '../logger';
import { getCorrelationId } from '../requestContext';
import { markMasterPublished } from './artifacts';

/** A claim left by a crash stops blocking after this; no publish runs this long. */
const CLAIM_TTL_MS = 2 * 60 * 60 * 1000;

export function hasLivePublishClaim(details: Record<string, unknown>, now = Date.now()): boolean {
  const claims = details.publishClaims;
  if (typeof claims !== 'object' || claims === null) return false;
  return Object.values(claims).some((at) => typeof at === 'string' && now - Date.parse(at) < CLAIM_TTL_MS);
}

/** Runs `publish` with the version held, then marks it published when any receipt did not fail. */
export async function publishClaimedMaster<T>(
  sql: Sql, topicCode: string, filename: string, publish: () => Promise<T>, receiptsOf: (result: T) => PublishReceipt[],
): Promise<T> {
  const id = randomUUID();
  const [row] = await sql<{ id: string; status: string }[]>`update studio.artifact_versions
    set details = case when status = 'purged' then details else details || jsonb_build_object('publishClaims',
      coalesce(details->'publishClaims', '{}'::jsonb) || ${json(sql, { [id]: new Date().toISOString() })}) end
    where workspace_id = ${workspaceId()} and topic_code = ${topicCode} and kind = 'master' and filename = ${filename}
    returning id, status`;
  if (row?.status === 'purged') {
    throw Object.assign(new Error('This version was deleted, so it cannot be published.'), { statusCode: 409, code: 'MASTER_NOT_CURRENT' });
  }
  let release = true;
  try {
    const result = await publish();
    if (receiptsOf(result).some((r) => r.status !== 'failed')) {
      try {
        await markMasterPublished(sql, topicCode, filename);
      } catch (err) {
        // The post is already live; losing the mark must never fail the publish. The claim stays until it expires, and
        // the receipt protects the file after that.
        release = false;
        getLogger().error({ correlationId: getCorrelationId(), topicCode, code: (err as { code?: unknown }).code }, 'published master could not be marked for retention');
      }
    }
    return result;
  } finally {
    if (row && release) {
      await sql`update studio.artifact_versions set details = details #- ${['publishClaims', id]}::text[] where id = ${row.id}`
        .catch((err: unknown) => logSwallowedError(err, 'a publish claim was not released; it will expire'));
    }
  }
}
