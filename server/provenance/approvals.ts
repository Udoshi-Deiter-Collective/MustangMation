/**
 * Append-only approval records (D-13, D-18, PROV-01).
 *
 * A row says "this person approved this stage against this exact revision". Rows are never updated or deleted
 * (the database refuses both); whether an approval still holds is computed by comparing its revision with the
 * current one (chain.ts), so a later edit never needs to touch history.
 */
import { APPROVAL_STAGES, type ApprovalStage } from '../../src/types/provenance';
import { principalToActor, recordAudit } from '../auth/audit';
import type { Principal } from '../auth/context';
import { json } from '../db/runRows';
import { toStorageError } from '../db/errors';
import type { Sql, TxSql } from '../db/pool';

export interface ApprovalRecord {
  id: number;
  topicId: number;
  stage: ApprovalStage;
  revision: string;
  artifactVersionId: number | null;
  approvedBy: string | null;
  approvedByLabel: string;
  source: 'user' | 'mcp' | 'migrated';
  details: Record<string, unknown>;
  approvedAt: Date;
}

interface Row {
  id: string | number;
  topic_id: number;
  stage: ApprovalStage;
  revision: string;
  artifact_version_id: string | number | null;
  approved_by: string | null;
  approved_by_label: string;
  source: 'user' | 'mcp' | 'migrated';
  details: Record<string, unknown>;
  approved_at: Date;
}

function toRecord(r: Row): ApprovalRecord {
  return {
    id: Number(r.id), topicId: r.topic_id, stage: r.stage, revision: r.revision,
    artifactVersionId: r.artifact_version_id === null ? null : Number(r.artifact_version_id),
    approvedBy: r.approved_by, approvedByLabel: r.approved_by_label, source: r.source,
    details: r.details ?? {}, approvedAt: r.approved_at,
  };
}

export interface GrantApprovalInput {
  topicId: number;
  topicCode: string;
  stage: ApprovalStage;
  revision: string;
  artifactVersionId: number | null;
  details: Record<string, unknown>;
  principal: Principal | null;
  source: 'user' | 'mcp';
  correlationId: string | null;
}

/** The approval row and its audit event commit together: an audit failure rolls the approval back (fail closed). */
export async function grantApproval(sql: Sql, input: GrantApprovalInput): Promise<ApprovalRecord> {
  const userId = input.principal?.kind === 'user' ? input.principal.userId : null;
  const label = (input.principal?.displayName ?? 'Service').slice(0, 120) || 'Service';
  try {
    return await sql.begin(async (tx) => {
      const [row] = await tx<Row[]>`insert into studio.approvals
        (topic_id, stage, revision, artifact_version_id, approved_by, approved_by_label, source, details)
        values (${input.topicId}, ${input.stage}, ${input.revision}, ${input.artifactVersionId}, ${userId}, ${label},
          ${input.source}, ${json(tx, input.details)})
        returning *`;
      await recordAudit(tx, {
        action: 'approval.granted', outcome: 'success', actor: principalToActor(input.principal),
        target: { type: 'topic', id: String(input.topicId), label: input.topicCode },
        method: input.principal?.method ?? null, correlationId: input.correlationId,
        details: { stage: input.stage, revision: input.revision.slice(0, 8), source: input.source, versionId: input.artifactVersionId },
      });
      return toRecord(row);
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function latestApprovals(sql: Sql | TxSql, topicId: number): Promise<Record<ApprovalStage, ApprovalRecord | null>> {
  const out = Object.fromEntries(APPROVAL_STAGES.map((s) => [s, null])) as Record<ApprovalStage, ApprovalRecord | null>;
  try {
    const rows = await sql<Row[]>`select distinct on (stage) * from studio.approvals
      where topic_id = ${topicId} order by stage, approved_at desc, id desc`;
    for (const row of rows) if (row.stage in out) out[row.stage] = toRecord(row);
    return out;
  } catch (err) {
    throw toStorageError(err);
  }
}
