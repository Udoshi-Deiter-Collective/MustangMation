import { z } from 'zod';
import {
  assetUsesValid, campaignChecks, campaignSchema, kitSchema, projectAssets, templateContent,
  type Asset, type BrandKit, type Campaign, type Project, type Kit,
} from '../../src/campaign/model';
import type { Sql, TxSql } from '../db/pool';

export function issue(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode, safeMessage: true });
}
export function read<T>(schema: z.ZodType<T>, source: unknown): T {
  const parsed = schema.safeParse(source);
  if (!parsed.success) issue(400, 'Check ' + (parsed.error.issues[0]?.path.join(' / ') || 'the submitted details') + ' and try again.');
  return parsed.data;
}
const documentBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('campaign'), revision: z.number().int().nonnegative(), content: campaignSchema }).strict(),
  z.object({ kind: z.literal('template'), revision:z.literal(0), content:campaignSchema.transform(templateContent).refine(c=>!!c.title) }).strict(),
  z.object({ kind: z.literal('brand'), revision: z.number().int().nonnegative(), content: kitSchema }).strict(),
]);
type RecordRow = (Project & { kind:'campaign' }) | (Project & { kind:'template' }) | (Kit & { kind:'brand' });
const MAX_VERSIONS = 20;
const MAX_MEDIA = 1024 * 1024 * 1024 * 2;
const conflict = () => issue(409, 'A newer version exists. Reload or save your changes as a copy.');
const absent = () => issue(404, 'This item is no longer available.');

// Serialize changes only inside this account. A media delete must not race a new
// document reference or a review being accepted.
async function lock(tx: TxSql, owner: string) {
  await tx`select id from studio.users where id = ${owner} for update`;
}

export async function library(sql: Sql, owner: string) {
  const [docs, assets] = await Promise.all([
    sql<RecordRow[]>`select id, kind, content, revision, updated_at as updated, approved_at as approved
      from studio.creative_documents where owner_id = ${owner} order by updated_at desc`,
    sql<Asset[]>`select id, name, mime, origin, created_at as created, octet_length(payload) as bytes
      from studio.creative_assets where owner_id = ${owner} order by created_at desc`,
  ]);
  return { campaigns: docs.filter(d => d.kind === 'campaign'), templates:docs.filter(d=>d.kind==='template'), brands: docs.filter(d => d.kind === 'brand'), assets };
}

async function current(tx: TxSql, owner: string, id: string) {
  const [row] = await tx<RecordRow[]>`select id, kind, content, revision, updated_at as updated, approved_at as approved
    from studio.creative_documents where owner_id = ${owner} and id = ${id} for update`;
  return row;
}

export async function saveDocument(sql: Sql, owner: string, id: string, body: unknown) {
  const next = read(documentBody, body);
  if (Buffer.byteLength(JSON.stringify(next.content)) > 160_000) issue(413, 'Reduce the number or length of variants in this campaign.');
  return sql.begin(async tx => {
    await lock(tx, owner);
    const old = await current(tx, owner, id);
    if ((old?.revision ?? 0) !== next.revision || (old && old.kind !== next.kind)) return conflict();
    const ids = projectAssets(next.content);
    const assets = ids.length ? await tx<Pick<Asset,'id'|'mime'>[]>`select id, mime from studio.creative_assets
      where owner_id = ${owner} and id in ${tx(ids)}` : [];
    if (!assetUsesValid(next.content, assets)) issue(400, 'A referenced asset is unavailable or has the wrong format. Replace it and save again.');
    if (old) {
      await tx`insert into studio.creative_versions (owner_id, document_id, revision, content, updated_at, approved_at)
        select owner_id, id, revision, content, updated_at, approved_at from studio.creative_documents
        where owner_id = ${owner} and id = ${id}`;
      await tx`delete from studio.creative_versions where owner_id = ${owner} and document_id = ${id}
        and revision <= ${old.revision - MAX_VERSIONS}`;
    }
    const [doc] = await tx<RecordRow[]>`insert into studio.creative_documents (owner_id, id, kind, content)
      values (${owner}, ${id}, ${next.kind}, ${tx.json(next.content)})
      on conflict (owner_id, id) do update set content = excluded.content, updated_at = now(),
        revision = studio.creative_documents.revision + 1, approved_at = null, master_digest = null
      returning id, kind, content, revision, updated_at as updated, approved_at as approved`;
    return doc;
  });
}

export async function versions(sql: Sql, owner: string, id: string) {
  return sql<Project[]>`select document_id as id, revision, content, updated_at as updated, approved_at as approved
    from studio.creative_versions where owner_id = ${owner} and document_id = ${id} order by revision desc`;
}

export async function removeDocument(sql: Sql, owner: string, id: string, revision: number) {
  const rows = await sql`delete from studio.creative_documents where owner_id = ${owner} and id = ${id} and revision = ${revision} returning id`;
  if (!rows.length) conflict();
}

export async function addAsset(sql: Sql, owner: string, name: string, mime: string, payload: Buffer, origin = 'Upload') {
  const label = name.replace(/[\u0000-\u001f\\/]/g, '').trim().slice(0, 180) || 'Untitled asset';
  if (!payload.length || payload.length > 64 * 1024 * 1024) issue(413, 'Choose a non-empty asset up to 64 MiB.');
  return sql.begin(async tx => {
    await lock(tx, owner);
    const [usage] = await tx`select coalesce(sum(octet_length(payload)),0) as size, count(*) as count
      from studio.creative_assets where owner_id = ${owner}`;
    if (Number(usage.size) + payload.length > MAX_MEDIA || Number(usage.count) >= 2000) issue(413, 'Your 2 GiB or 2,000 asset library is full. Remove unused files first.');
    const [asset] = await tx<Asset[]>`insert into studio.creative_assets (owner_id, name, mime, payload, origin)
      values (${owner}, ${label}, ${mime}, ${payload}, ${origin.slice(0, 240)})
      returning id, name, mime, origin, created_at as created, octet_length(payload) as bytes`;
    return asset;
  });
}

export async function getAsset(sql: Sql, owner: string, id: string) {
  const [asset] = await sql<{ payload: Buffer; mime: string }[]>`select payload, mime from studio.creative_assets
    where owner_id = ${owner} and id = ${id}`;
  return asset ?? absent();
}

export async function removeAsset(sql: Sql, owner: string, id: string) {
  return sql.begin(async tx => {
    await lock(tx, owner);
    const [used] = await tx`select 1 from (
      select content from studio.creative_documents where owner_id = ${owner}
      union all select content from studio.creative_versions where owner_id = ${owner}
    ) docs where position(${id} in content::text) > 0 limit 1`;
    if (used) issue(409, 'This media belongs to a campaign, a brand kit or a saved revision. It must remain available for that work.');
    const deleted = await tx`delete from studio.creative_assets where id = ${id} and owner_id = ${owner} returning id`;
    if (!deleted.length) absent();
  });
}

function requireApprovable(content: Campaign | BrandKit) {
  if (!('shots' in content)) issue(400, 'Choose a campaign.');
  const warnings = campaignChecks(content);
  if (warnings.length) issue(422, warnings[0]);
}

export async function approve(sql: Sql, owner: string, id: string, revision: number) {
  return sql.begin(async tx => {
    await lock(tx, owner);
    const old = await current(tx, owner, id);
    if (!old || old.revision !== revision) return conflict();
    if (old.kind !== 'campaign') issue(400, 'Choose a campaign.');
    requireApprovable(old.content);
    const [pending] = await tx`select id from studio.creative_reviews where owner_id = ${owner}
      and document_id = ${id} and revision = ${revision} and decision is distinct from 'approve' limit 1`;
    if (pending) issue(409, 'Resolve outstanding reviews before signing off.');
    const [doc] = await tx<Project[]>`update studio.creative_documents set approved_at = now()
      where owner_id = ${owner} and id = ${id} returning id, content, revision, updated_at as updated, approved_at as approved`;
    return doc;
  });
}

export async function askForReview(sql: Sql, owner: string, id: string, revision: number, email: string) {
  return sql.begin(async tx => {
    await lock(tx, owner);
    const doc = await current(tx, owner, id);
    if (!doc || doc.kind !== 'campaign' || doc.revision !== revision) return conflict();
    requireApprovable(doc.content);
    const [user] = await tx`select id from studio.users where email = ${email.toLowerCase()} and status = 'active' and id <> ${owner}`;
    if (!user) issue(404, 'Choose another active account on this installation.');
    const [row] = await tx`insert into studio.creative_reviews (owner_id, document_id, revision, reviewer_id)
      values (${owner}, ${id}, ${revision}, ${user.id}) on conflict do nothing returning id`;
    if (!row) issue(409, 'This person already has a review for this version.');
    await tx`update studio.creative_documents set approved_at = null, master_digest = null where owner_id = ${owner} and id = ${id}`;
    return { id: row.id };
  });
}

export function listReviews(sql: Sql, user: string) {
  return sql`select r.id, r.document_id as "documentId", r.revision, r.requested_at as requested, r.decision, r.feedback,
    r.owner_id = ${user} as outgoing, d.content->>'title' as title, u.display_name as person, d.revision <> r.revision as outdated
    from studio.creative_reviews r join studio.creative_documents d on d.owner_id = r.owner_id and d.id = r.document_id
    join studio.users u on u.id = case when r.owner_id = ${user} then r.reviewer_id else r.owner_id end
    where r.owner_id = ${user} or (r.reviewer_id = ${user} and d.revision = r.revision)
    order by r.requested_at desc limit 250`;
}

export async function reviewAccess(sql: Sql, user: string, reviewId: string) {
  const [row] = await sql<{owner: string; content: Campaign; revision: number}[]>`
    select d.owner_id as owner, d.content, d.revision from studio.creative_reviews r
    join studio.creative_documents d on d.owner_id = r.owner_id and d.id = r.document_id and r.revision = d.revision
    where r.id = ${reviewId} and r.reviewer_id = ${user}`;
  if (!row) return absent();
  // Never share private production IDs, business metrics, past versions or internal notes.
  const visible = { ...row.content, results: [], notes: '', stageTopic: null };
  const ids = projectAssets(visible);
  const assets = ids.length ? await sql<Asset[]>`select id, name, mime, octet_length(payload) as bytes, created_at as created, origin
    from studio.creative_assets where owner_id = ${row.owner} and id in ${sql(ids)}` : [];
  return { owner: row.owner, content: visible, assets, revision: row.revision };
}

export async function respond(sql: Sql, user: string, reviewId: string, decision: 'approve' | 'changes', feedback: string) {
  const [row] = await sql`update studio.creative_reviews r set decision = ${decision}, feedback = ${feedback}, answered_at = now()
    from studio.creative_documents d where r.id = ${reviewId} and r.reviewer_id = ${user} and r.decision is null
      and d.owner_id = r.owner_id and d.id = r.document_id and d.revision = r.revision returning r.id`;
  if (!row) issue(409, 'This version is no longer waiting for review.');
}

export async function revoke(sql: Sql, owner: string, reviewId: string) {
  const [row] = await sql`delete from studio.creative_reviews where owner_id = ${owner} and id = ${reviewId} returning id`;
  if (!row) absent();
}
