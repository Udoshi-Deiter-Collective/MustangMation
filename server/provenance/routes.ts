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
import type { Sql } from '../db/pool';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { formatApiError } from '../pipelineService';
import { getCorrelationId } from '../requestContext';
import { grantApproval, grantApprovalIn } from './approvals';
import { activeVersion } from './artifacts';
import { computeProvenance } from './chain';
import { REVISION_RE, sceneNarrationHashes } from './revisions';
import type { ProductionRun } from '../../src/types/pipeline';
import type { FieldChange } from '../../src/types/storage';

const bodySchema = z.strictObject({ stage: z.enum(APPROVAL_STAGES as unknown as [string, ...string[]]), revision: z.string().regex(REVISION_RE) });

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
      const { stage, revision } = parsed.data as { stage: (typeof APPROVAL_STAGES)[number]; revision: string };

      const current = await computeProvenance(sql, topicId, { dataDir });
      if (!current) throw httpError(404, NO_RUN);
      const node = current.chain.find((n) => n.stage === stage);
      if (!node) throw httpError(400, 'Choose a stage and revision to approve.');
      if (!node.canApprove) throw httpError(409, node.blockedReason ?? 'This cannot be approved yet.', 'APPROVAL_BLOCKED');
      if (revision !== node.currentRevision) {
        throw httpError(409, 'This changed since you looked at it. Review the latest version, then approve again.', 'APPROVAL_STALE');
      }

      const stored = await readItem(sql, 'run', topicId);
      const run = stored?.value as ProductionRun | null;
      if (!stored || !run) throw httpError(404, NO_RUN);

      const grant = (artifactVersionId: number | null, details: Record<string, unknown>) => ({
        topicId, topicCode: current.topicCode, stage, revision, artifactVersionId, details,
        principal: getPrincipal(res), source: 'user' as const, correlationId: getCorrelationId() ?? null,
      });
      if (stage === 'storyboard') {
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
      } else if (stage === 'voiceover') {
        const vo = await activeVersion(sql, current.topicCode, 'voiceover');
        await grantApproval(sql, grant(vo?.id ?? null, { versionId: vo?.id ?? null, sceneNarration: sceneNarrationHashes(run.stage3?.scenes ?? []) }));
      } else {
        const master = await activeVersion(sql, current.topicCode, 'master');
        await grantApproval(sql, grant(master?.id ?? null, { versionId: master?.id ?? null, inputRevision: master?.inputRevision ?? null }));
      }
      res.status(201).json({ provenance: await computeProvenance(sql, topicId, { dataDir }) });
    } catch (err) {
      fail(res, err);
    }
  });
}
