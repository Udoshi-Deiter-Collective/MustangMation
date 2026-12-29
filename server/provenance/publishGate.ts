/**
 * Server-side publish gate (P3 CR-02, D-13, PROV-02; Phase 5 D-18): a master reaches a platform only when it is the topic's active
 * master and, for studio renders, current with the storyboard, narration and captions. The Stage 5 and Catalogue
 * buttons are gated too, but they are only a convenience; this check is what holds for every caller.
 *
 * Uploaded masters carry no input provenance (IN-07), so for them "current" means the file is the topic's active
 * master. Whether a master is an upload, whether it passed and whether its QA was measured are read only from the
 * server-written version row (WR-01): `run.origin` and `run.stage4.masterRender` are workspace fields any editor can
 * write through sync, so they never vouch for a file. A master with no version row is first offered to the one-time
 * legacy adoption (a pre-Phase-4 file on disk becomes a version, which Re-run QA can then measure); otherwise it is
 * refused and the editor uploads it again.
 *
 * This is the only publish gate. After the master checks it also requires a measured QA report (qaSchema 'measured-1';
 * older masters fail closed, D-18), for uploads too. Phase 5 also required a claims sign-off (D-06, D-16); that was
 * removed on 2026-12-24.
 */
import type { ProductionRun, PublishingPackage, TopicItem } from '../../src/types/pipeline';
import type { PublishPlatformId } from '../../src/types/admin';
import { postIssue, POST_CHANNELS } from '../../src/utils/platformCopy';
import { advertisingBrief, requiredLine } from '../../src/campaign/direction';
import { masterTarget } from '../campaign/master';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { readItem } from '../db/workspaceRepository';
import { assertSafeFilename, assertSafeTopicCode } from '../storage';
import { MEASURED_QA_SCHEMA } from '../../src/types/media';
import { adoptTopicIfNeeded } from './adoption';
import { activeVersion, isUploadedVersion } from './artifacts';
import { computeProvenance } from './chain';

export const MASTER_NOT_CURRENT_CODE = 'MASTER_NOT_CURRENT';
export const MASTER_QA_NOT_MEASURED_CODE = 'MASTER_QA_NOT_MEASURED';
export const MASTER_NOT_RECORDED_CODE = 'MASTER_NOT_RECORDED';

function refuseWith(code: string, message: string): Error {
  return Object.assign(new Error(message), { statusCode: 409, code });
}

function refuse(message: string): Error {
  return refuseWith(MASTER_NOT_CURRENT_CODE, message);
}

async function topicIdFor(sql: Sql, topicCode: string, topicId: number | undefined): Promise<number | null> {
  if (topicId !== undefined) {
    const topic = await readItem(sql, 'topic', topicId);
    const code = (topic?.value as { topicCode?: unknown } | null)?.topicCode;
    // A topic id from another topic must not vouch for this topic's file.
    return topic && !topic.deleted && code === topicCode ? topicId : null;
  }
  // The caller's account library only: another account's Topic 013 must never vouch for this one's master.
  const rows = await sql<{ id: number }[]>`select id from studio.topics
    where workspace_id = ${workspaceId()} and value->>'topicCode' = ${topicCode} and deleted_at is null order by id limit 1`;
  return rows[0]?.id ?? null;
}

/** Client-writable, so it only chooses the wording of a refusal; it never lets a file through. */
function runClaimsUpload(run: ProductionRun): boolean {
  return run.origin === 'external' || run.stage4?.masterRender?.source === 'external-upload';
}

export interface MasterPublishInput {
  topicCode: string;
  filename: string;
  topicId?: number;
  dataDir?: string;
  pkg?: PublishingPackage;
  platforms?: readonly PublishPlatformId[];
}

/** Throws 409 unless `filename` is the topic's current, measured, passing master. Never calls a provider. */
export async function assertMasterPublishable(
  sql: Sql, input: MasterPublishInput,
): Promise<void> {
  const code = assertSafeTopicCode(input.topicCode);
  const filename = assertSafeFilename(input.filename);
  const topicId = await topicIdFor(sql, code, input.topicId);
  if (topicId === null) throw refuse('This master does not belong to a topic in the studio, so it cannot be published.');
  const stored = await readItem(sql, 'run', topicId);
  const run = stored && !stored.deleted ? (stored.value as ProductionRun | null) : null;
  if (!run) throw refuse('This topic has no production run, so its master cannot be published.');

  await adoptTopicIfNeeded(sql, topicId, { dataDir: input.dataDir });
  const active = await activeVersion(sql, code, 'master');
  if (!active) {
    if (runClaimsUpload(run)) {
      throw refuseWith(MASTER_NOT_RECORDED_CODE,
        'This upload has no recorded file checks, so it cannot be published. Upload the master again so the server can measure it, then publish.');
    }
    throw refuse('Publish the topic\'s current master: this file is not the active master. Render a current master first.');
  }
  const uploaded = isUploadedVersion(active);
  if (active.filename !== filename) {
    throw refuse(uploaded || runClaimsUpload(run)
      ? 'Publish the topic\'s current master: this file has been replaced.'
      : 'Publish the topic\'s current master: this file is not the active master. Render a current master first.');
  }
  if (uploaded) {
    if (active.details.passedAllHardChecks !== true) throw refuse('This master failed its file checks, so it cannot be published.');
  } else {
    const provenance = await computeProvenance(sql, topicId, { dataDir: input.dataDir });
    if (provenance?.masterCurrent !== true || active.details.passedAllHardChecks !== true) {
      throw refuse('Render a master MP4 from the current storyboard, narration and captions before publishing.');
    }
  }
  const qaSchema: unknown = active.details.qaSchema;
  if (qaSchema !== MEASURED_QA_SCHEMA) {
    throw refuseWith(MASTER_QA_NOT_MEASURED_CODE,
      'This master was checked before measured QA. Run Re-run QA in Stage 4 (no render or provider cost), then publish.');
  }

  // A campaign can be edited or sent back to review after an approved upload but before
  // the scheduled date. Check the version recorded by the server, even if the run was edited.
  let required = '';
  let commercial = false;
  if (uploaded && active.details.campaign != null) {
    const value = masterTarget.safeParse(active.details.campaign);
    if (!value.success) throw refuse('Prepare this campaign master again.');
    const [current] = await sql<{ disclosure: string | null }[]>`
      select d.content->'brand'->>'disclosure' as disclosure
        from studio.creative_documents d
        join studio.account_workspaces a on a.user_id = d.owner_id
       where a.workspace_id = ${workspaceId()} and d.id = ${value.data.id}
         and d.kind = 'campaign' and d.revision = ${value.data.revision}
         and d.approved_at is not null and d.master_digest is not null`;
    if (!current) throw refuse('The campaign changed or is awaiting review. Prepare a new approved master in Campaigns.');
    required = current.disclosure?.trim() ?? '';
    commercial = true;
  } else {
    const topic = await readItem(sql, 'topic', topicId);
    const brief = advertisingBrief(topic?.value as TopicItem | undefined);
    commercial = !!brief;
    required = requiredLine(brief);
  }
  if (commercial) {
    const copy = input.pkg ?? run.stage5?.package;
    if (!copy) throw refuse('Prepare captions for this campaign before publishing.');
    for (const platform of input.platforms?.length ? input.platforms : POST_CHANNELS) {
      const problem = postIssue(copy, platform, required);
      if (problem) throw refuse(problem);
    }
  }
}
