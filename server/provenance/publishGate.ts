/**
 * Server-side publish gate (P3 CR-02, D-13, PROV-02; Phase 5 D-06, D-16, D-18): a master reaches a platform only when it is the topic's active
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
 * This is the only publish gate (D-06). After the master checks it also requires a measured QA report (qaSchema
 * 'measured-1'; older masters fail closed, D-18) and a claims sign-off whose revision matches the copy being posted
 * (D-16). External runs do not skip these: an upload is held to the same claims and measured-QA bar.
 */
import type { ProductionRun, PublishingPackage } from '../../src/types/pipeline';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { readItem } from '../db/workspaceRepository';
import { assertSafeFilename, assertSafeTopicCode } from '../storage';
import { MEASURED_QA_SCHEMA } from '../../src/types/media';
import { latestApprovals } from './approvals';
import { adoptTopicIfNeeded } from './adoption';
import { activeVersion, type ArtifactVersionRecord } from './artifacts';
import { computeProvenance } from './chain';
import { claimsApprovalCurrent, claimsRevision, evaluateClaims } from './claims';

export const MASTER_NOT_CURRENT_CODE = 'MASTER_NOT_CURRENT';
export const CLAIMS_NOT_APPROVED_CODE = 'CLAIMS_NOT_APPROVED';
export const CLAIMS_NOT_CURRENT_CODE = 'CLAIMS_NOT_CURRENT';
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

/** Server-owned: the source recorded when the version was written (as mediaQaRoutes.sourceOf), never the run's fields. */
function isUploadedVersion(version: ArtifactVersionRecord): boolean {
  return (version.details.source ?? version.provider) === 'external-upload';
}

/** Client-writable, so it only chooses the wording of a refusal; it never lets a file through. */
function runClaimsUpload(run: ProductionRun): boolean {
  return run.origin === 'external' || run.stage4?.masterRender?.source === 'external-upload';
}

/** Throws 409 unless `filename` is the topic's current, measured, passing master with current claims sign-off. Never calls a provider. */
export async function assertMasterPublishable(
  sql: Sql, input: { topicCode: string; filename: string; topicId?: number; dataDir?: string; postedPackage?: PublishingPackage },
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

  const latest = await latestApprovals(sql, topicId);
  if (!latest.claims) {
    throw refuseWith(CLAIMS_NOT_APPROVED_CODE, 'Claims haven\'t been signed off. A named editor needs to review the sources and wording first.');
  }
  if (latest.claims.revision !== claimsRevision(run, { postedPackage: input.postedPackage })) {
    throw refuseWith(CLAIMS_NOT_CURRENT_CODE, 'Claims need re-sign-off: the content changed after sign-off.');
  }
  // The revision hashes content, not flags: a flag that opened after sign-off must be fixed, or acknowledged and
  // signed off again so the record carries it (WR-03, D-08). The revision matched, so the posted copy equals the
  // stored copy these flags were read from.
  const evaluation = evaluateClaims(run);
  if (!claimsApprovalCurrent(evaluation, latest.claims)) {
    throw refuseWith(CLAIMS_NOT_CURRENT_CODE, evaluation.openFlagCount > 0
      ? `New claim flags need review before publishing: resolve ${evaluation.openFlagCount} claim flag(s), then sign off the claims again.`
      : 'A claim flag was acknowledged after sign-off. Sign off the claims again so the approval records it.');
  }
}
