/**
 * Provenance read and approval routes (PROV-01..03, D-13, D-18).
 *
 * The approver always comes from the authenticated principal, never from the body, and the revision must equal the
 * one the server computes now, so an editor can only approve exactly what they were shown.
 */
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { principalToActor } from '../auth/audit';
import { getPrincipal } from '../auth/context';
import type { Sql } from '../db/pool';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { formatApiError } from '../pipelineService';
import { getCorrelationId } from '../requestContext';
import { panelProblem } from '../panelAssets';
import { grantApproval, grantApprovalIn } from './approvals';
import { computeProvenance } from './chain';
import { claimsWarningsRevision, coveredWarnings } from './claims';
import { deleteMasterVersion } from './deleteVersion';
import { selectVideoTake } from './wholeVideo';
import { REVISION_RE, storyboardApprovalRevision } from './revisions';
import type { ProductionRun } from '../../src/types/pipeline';
import type { FieldChange } from '../../src/types/storage';

const bodySchema = z.strictObject({
  stage: z.literal('storyboard'),
  revision: z.string().regex(REVISION_RE),
});

const claimsBodySchema = z.strictObject({ revision: z.string().regex(REVISION_RE) });

const STALE_MESSAGE = 'This changed since you looked at it. Review the latest version, then approve again.';

export function httpError(statusCode: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

export function fail(res: Response, err: unknown): void {
  const { status, ...body } = formatApiError(err);
  res.status(status).json(body);
}

export function topicIdOf(req: Request): number {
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

  app.delete('/api/topics/:topicId/versions/:versionId', async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      if (!/^\d{1,15}$/.test(req.params.versionId ?? '')) throw httpError(400, 'Choose a valid version.');
      const principal = getPrincipal(res);
      await deleteMasterVersion(sql, {
        topicId, versionId: Number(req.params.versionId), actor: principalToActor(principal),
        method: principal?.method ?? null, correlationId: getCorrelationId() ?? null, dataDir,
      });
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/video-takes/:versionId/select', async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      if (!/^\d{1,15}$/.test(req.params.versionId ?? '')) throw httpError(400, 'Choose a valid video.');
      await selectVideoTake(sql, topicId, Number(req.params.versionId), dataDir);
      const provenance = await computeProvenance(sql, topicId, { dataDir });
      if (!provenance) throw httpError(404, NO_RUN);
      res.json({ provenance });
    } catch (err) {
      fail(res, err);
    }
  });

  // The optional claims check. Both answers are only recorded: neither one opens or closes a publish gate.
  for (const [action, skipped] of [['review', false], ['skip', true]] as const) {
    app.post(`/api/topics/:topicId/claims/${action}`, idempotent(`claims.${action}`), async (req, res) => {
      try {
        const topicId = topicIdOf(req);
        const parsed = claimsBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) throw httpError(400, 'Choose the claim warnings to answer.');
        const topic = await readItem(sql, 'topic', topicId);
        const stored = await readItem(sql, 'run', topicId);
        if (!topic?.value || topic.deleted || !stored?.value || stored.deleted) throw httpError(404, NO_RUN);
        const run = stored.value as ProductionRun;
        if (claimsWarningsRevision(run) !== parsed.data.revision) {
          throw httpError(409, 'The claim warnings changed since you looked at them. Check the latest ones, then try again.', 'APPROVAL_STALE');
        }
        await grantApproval(sql, {
          topicId, topicCode: (topic.value as { topicCode: string }).topicCode, stage: 'claims', revision: parsed.data.revision,
          artifactVersionId: null, details: { skipped, warnings: coveredWarnings(run) },
          principal: getPrincipal(res), source: 'user', correlationId: getCorrelationId() ?? null,
        });
        res.status(201).json({ provenance: await computeProvenance(sql, topicId, { dataDir }) });
      } catch (err) {
        fail(res, err);
      }
    });
  }

  app.post('/api/topics/:topicId/approvals', idempotent('provenance.approve', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose a stage and revision to approve.');
      const { stage, revision } = parsed.data;

      const current = await computeProvenance(sql, topicId, { dataDir });
      if (!current) throw httpError(404, NO_RUN);
      const node = current.chain.find((n) => n.stage === stage);
      if (!node) throw httpError(400, 'Choose a stage and revision to approve.');
      if (!node.canApprove) throw httpError(409, node.blockedReason ?? 'This cannot be approved yet.', 'APPROVAL_BLOCKED');
      if (revision !== node.currentRevision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');

      const stored = await readItem(sql, 'run', topicId);
      const run = stored?.value as ProductionRun | null;
      if (!stored || !run) throw httpError(404, NO_RUN);

      const problem = await panelProblem(current.topicCode, run.stage3?.scenes ?? [],dataDir);
      if (problem) throw httpError(409,problem,'APPROVAL_BLOCKED');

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
      }], { atomic: true, onCommit: async (tx) => { await grantApprovalIn(tx, {
        topicId, topicCode: current.topicCode, stage, revision, artifactVersionId: null, details: {},
        principal: getPrincipal(res), source: 'user', correlationId: getCorrelationId() ?? null,
      }); } });
      const outcome = result.results[0];
      if (outcome.status === 'conflict' || outcome.status === 'rejected') {
        throw httpError(409, 'The storyboard changed while you were approving it. Review the latest version, then approve again.', 'RUN_CHANGED');
      }
      res.status(201).json({ provenance: await computeProvenance(sql, topicId, { dataDir }) });
    } catch (err) {
      fail(res, err);
    }
  });
}
