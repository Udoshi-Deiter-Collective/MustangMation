/**
 * Provenance read and approval routes (PROV-01..03, D-13, D-18).
 *
 * The approver always comes from the authenticated principal, never from the body, and the revision must equal the
 * one the server computes now, so an editor can only approve exactly what they were shown.
 */
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { APPROVAL_STAGES } from '../../src/types/provenance';
import { getPrincipal } from '../auth/context';
import { toStorageError } from '../db/errors';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { formatApiError } from '../pipelineService';
import { getCorrelationId } from '../requestContext';
import { grantApprovalIn } from './approvals';
import { activeVersion } from './artifacts';
import { computeProvenance, masterApprovalRevision, voiceoverApprovalRevision } from './chain';
import { REVISION_RE, sceneNarrationHashes, storyboardApprovalRevision } from './revisions';
import type { ProductionRun } from '../../src/types/pipeline';
import type { FieldChange } from '../../src/types/storage';

const bodySchema = z.strictObject({
  // 'claims' has its own branch (05-09); until then it must not reach the voiceover/master path.
  stage: z.enum(['storyboard', 'voiceover', 'master']),
  revision: z.string().regex(REVISION_RE),
  // The voiceover or master version the editor was shown (P2/P3 WR-02); checked against the version approved.
  versionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

const STALE_MESSAGE = 'This changed since you looked at it. Review the latest version, then approve again.';

function httpError(statusCode: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

function fail(res: Response, err: unknown): void {
  const { status, ...body } = formatApiError(err);
  res.status(status).json(body);
}

function topicIdOf(req: Request): number {
  if (!/^\d{1,9}$/.test(req.params.topicId ?? '')) throw httpError(400, 'Choose a valid topic.');
  return Number(req.params.topicId);
}

const NO_RUN = 'No production run found for this topic.';

export function registerProvenanceRoutes(app: Express, deps: { sql: Sql; dataDir?: string }): void {
  const { sql, dataDir } = deps;

  app.get('/api/topics/:topicId/provenance', async (req, res) => {
    try {
      const provenance = await computeProvenance(sql, topicIdOf(req), { dataDir });
      if (!provenance) throw httpError(404, NO_RUN);
      res.json(provenance);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/approvals', idempotent('provenance.approve', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose a stage and revision to approve.');
      const { stage, revision, versionId } = parsed.data as { stage: (typeof APPROVAL_STAGES)[number]; revision: string; versionId?: number };

      const current = await computeProvenance(sql, topicId, { dataDir });
      if (!current) throw httpError(404, NO_RUN);
      const node = current.chain.find((n) => n.stage === stage);
      if (!node) throw httpError(400, 'Choose a stage and revision to approve.');
      if (!node.canApprove) throw httpError(409, node.blockedReason ?? 'This cannot be approved yet.', 'APPROVAL_BLOCKED');
      if (revision !== node.currentRevision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');

      const stored = await readItem(sql, 'run', topicId);
      const run = stored?.value as ProductionRun | null;
      if (!stored || !run) throw httpError(404, NO_RUN);

      const grant = (artifactVersionId: number | null, details: Record<string, unknown>) => ({
        topicId, topicCode: current.topicCode, stage, revision, artifactVersionId, details,
        principal: getPrincipal(res), source: 'user' as const, correlationId: getCorrelationId() ?? null,
      });
      if (stage === 'storyboard') {
        // The run re-read here is the one written below; it must still be the revision the editor approved.
        if (storyboardApprovalRevision(run.format, run.stage3?.scenes ?? []) !== revision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
        // The server alone writes "approved" (P2/P3 CR-01): the client no longer sets it optimistically. Approving
        // resolves the critic flags too, as the Stage 3 approve action always has.
        const flags = run.stage3?.criticFlags ?? [];
        const resolved = flags.map((f) => (f.resolved ? f : { ...f, resolved: true }));
        const changes: FieldChange[] = [{ field: 'stage3.verificationStatus', base: run.stage3?.verificationStatus, next: 'approved' }];
        if (resolved.some((f, i) => f !== flags[i])) changes.push({ field: 'stage3.criticFlags', base: flags, next: resolved });
        // The run's status and the approval row commit in one transaction (P2 WR-03): if the row or its audit event
        // cannot be written, the run is not left saying "approved" without one.
        const result = await applyWriteBatch(sql, [{
          op: 'update', kind: 'run', id: topicId, baseVersion: stored.version,
          changes,
          expect: [{ field: 'stage3.scenes', base: run.stage3?.scenes }, { field: 'format', base: run.format }],
        }], { atomic: true, onCommit: async (tx) => { await grantApprovalIn(tx, grant(null, {})); } });
        const outcome = result.results[0];
        if (outcome.status === 'conflict' || outcome.status === 'rejected') {
          throw httpError(409, 'The storyboard changed while you were approving it. Review the latest version, then approve again.', 'RUN_CHANGED');
        }
      } else {
        // Approve exactly the version whose revision was checked (P2 WR-02): the active version is re-read and locked
        // in the approval's own transaction, its revision recomputed from it, and the row records that version. A
        // TTS or render job activating a newer version in between makes this a 409, never a row naming a version
        // the editor did not see.
        const kind = stage === 'voiceover' ? 'voiceover' : 'master';
        await sql.begin(async (tx) => {
          const active = await activeVersion(tx, current.topicCode, kind);
          const locked = active
            ? await tx`select id from studio.artifact_versions
                where id = ${active.id} and workspace_id = ${workspaceId()} and status = 'active' for share`
            : [];
          if (!active || locked.length === 0) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
          const expected = kind === 'voiceover' ? voiceoverApprovalRevision(active, run) : masterApprovalRevision(active);
          if (expected !== revision || (versionId !== undefined && versionId !== active.id)) {
            throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
          }
          const details = kind === 'voiceover'
            ? { versionId: active.id, sceneNarration: sceneNarrationHashes(run.stage3?.scenes ?? []) }
            : { versionId: active.id, inputRevision: active.inputRevision };
          await grantApprovalIn(tx, grant(active.id, details));
        }).catch((err: unknown) => { throw toStorageError(err); });
      }
      res.status(201).json({ provenance: await computeProvenance(sql, topicId, { dataDir }) });
    } catch (err) {
      fail(res, err);
    }
  });
}
