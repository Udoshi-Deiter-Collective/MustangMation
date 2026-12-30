import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import type { Sql } from '../db/pool';
import { issue, read } from './repository';
import type { CreativeMaster } from '../../src/types/media';

export const masterTarget = z.object({
  disclosure:z.string().max(220).optional(), id: z.uuid(), revision:z.number().int().positive(), duration:z.number().int().min(3).max(90),
}).strict();

export function campaignRequest(query: Record<string,unknown>) {
  if (query.campaign === undefined && query.revision === undefined) return undefined;
  return read(z.object({
    id:z.uuid(), revision:z.string().regex(/^[1-9]\d{0,8}$/).transform(Number),
  }),{ id:query.campaign, revision:query.revision });
}

async function fileDigest(file:string) {
  const digest = createHash('sha256');
  for await (const part of createReadStream(file)) digest.update(part);
  return digest.digest('hex');
}

// A shorter target is available only to the actual finished file from this
// account's current approved vertical revision. Ordinary uploads never supply
// their own duration, and an edit or review request clears the association.
export async function bindFinishedMaster(
  sql: Sql, owner:string, spec: Pick<CreativeMaster,'id'|'revision'>, file:string,
) {
  const digest = await fileDigest(file);
  const [doc] = await sql`update studio.creative_documents set master_digest = ${digest}
    where owner_id = ${owner} and id = ${spec.id} and revision = ${spec.revision}
      and approved_at is not null and kind='campaign' and content->>'kind' in ('animation','video')
      and content->>'format'='story' returning id`;
  if (!doc) issue(409,'Reopen the current vertical video and confirm its approval before preparing a master.');
}

export async function verifyFinishedMaster(
  sql:Sql,owner:string,spec:Pick<CreativeMaster,'id'|'revision'>,file:string,
): Promise<CreativeMaster> {
  const digest = await fileDigest(file);
  const [doc] = await sql`select id,revision,(content->>'duration')::int as duration, content->'brand'->>'disclosure' as disclosure from studio.creative_documents
    where owner_id = ${owner} and id = ${spec.id} and revision = ${spec.revision}
      and approved_at is not null and kind='campaign' and content->>'kind' in ('animation','video')
      and content->>'format'='story' and master_digest = ${digest}`;
  if (!doc) issue(409,'The approved version or its finished file has changed. Prepare this master again.');
  const {disclosure,...target}=doc;
  return read(masterTarget,disclosure?.trim() ? {...target,disclosure:disclosure.trim()} : target);
}
