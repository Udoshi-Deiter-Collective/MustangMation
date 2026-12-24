/**
 * Provenance read and approval routes (PROV-01..03, D-13, D-18).
 *
 * The approver always comes from the authenticated principal, never from the body, and the revision must equal the
 * one the server computes now, so an editor can only approve exactly what they were shown.
 */
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { APPROVAL_STAGES } from '../../src/types/provenance';
import { principalToActor } from '../auth/audit';
import { getPrincipal } from '../auth/context';
import { toStorageError } from '../db/errors';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { formatApiError } from '../pipelineService';
import { getCorrelationId } from '../requestContext';
import { approverOf, grantApprovalIn } from './approvals';
import { activeVersion } from './artifacts';
import { computeProvenance, masterApprovalRevision, voiceoverApprovalRevision } from './chain';
import { acknowledgementRecords, citationUrls, evaluateClaims, type ClaimsEvaluation } from './claims';
import { deleteMasterVersion } from './deleteVersion';
import { selectVideoTake } from './wholeVideo';
import { linkChecker, type LinkChecker } from '../linkCheck';
import { getLogger } from '../logger';
import { REVISION_RE, sceneNarrationHashes, storyboardApprovalRevision } from './revisions';
import type { ClaimsSignOffDetails, LinkCheckView } from '../../src/types/claims';
import type { ProductionRun } from '../../src/types/pipeline';
import type { FieldChange } from '../../src/types/storage';

const bodySchema = z.strictObject({
  stage: z.enum(['storyboard', 'voiceover', 'master', 'claims']),
  revision: z.string().regex(REVISION_RE),
  // The voiceover or master version the editor was shown (P2/P3 WR-02); checked against the version approved.
  versionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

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

function throwIfFlagsOpen(evaluation: ClaimsEvaluation): void {
  const open = evaluation.flags.filter((f) => f.state === 'open');
  if (open.length > 0) {
    throw Object.assign(httpError(409, `Resolve ${open.length} claim flag(s) before signing off.`, 'CLAIM_FLAGS_OPEN'), { details: { keys: open.map((f) => f.key) } });
  }
}

export function registerProvenanceRoutes(app: Express, deps: { sql: Sql; dataDir?: string; checker?: LinkChecker }): void {
  const { sql, dataDir } = deps;
  const checker = deps.checker ?? linkChecker;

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

  app.post('/api/topics/:topicId/approvals', idempotent('provenance.approve', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose a stage and revision to approve.');
      const { stage, revision, versionId } = parsed.data as { stage: (typeof APPROVAL_STAGES)[number]; revision: string; versionId?: number };

      if (stage === 'claims' && versionId !== undefined) throw httpError(400, 'Choose a stage and revision to approve.');
      const current = await computeProvenance(sql, topicId, { dataDir });
      if (!current) throw httpError(404, NO_RUN);
      const node = current.chain.find((n) => n.stage === stage);
      if (!node) throw httpError(400, 'Choose a stage and revision to approve.');
      // Claims are gated by the locked recompute below (CLAIM_FLAGS_OPEN / APPROVAL_STALE), not this snapshot.
      if (stage !== 'claims' && !node.canApprove) throw httpError(409, node.blockedReason ?? 'This cannot be approved yet.', 'APPROVAL_BLOCKED');
      if (stage !== 'claims' && revision !== node.currentRevision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');

      const stored = await readItem(sql, 'run', topicId);
      const run = stored?.value as ProductionRun | null;
      if (!stored || !run) throw httpError(404, NO_RUN);

      const grant = (artifactVersionId: number | null, details: Record<string, unknown>) => ({
        topicId, topicCode: current.topicCode, stage, revision, artifactVersionId, details,
        principal: getPrincipal(res), source: 'user' as const, correlationId: getCorrelationId() ?? null,
      });
      if (stage === 'claims') {
        // Every refusal that needs no I/O comes before the outbound link checks (WR-04): the legacy token (D-05) and a
        // sign-off with open flags must never trigger fetches. The locked recompute below still decides the race.
        approverOf(getPrincipal(res));
        const evaluation = evaluateClaims(run);
        if (!evaluation.hasContent) throw httpError(409, 'Write the script and run research first.', 'APPROVAL_BLOCKED');
        if (revision !== evaluation.revision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
        throwIfFlagsOpen(evaluation);
        // Link checks inform the sign-off but never block it (D-04); run them outside any transaction.
        let linkChecks: LinkCheckView[] = [];
        const urls = citationUrls(run);
        if (urls.length > 0) {
          try { linkChecks = await checker.check(workspaceId(), urls); } catch (err) {
            getLogger().warn({ err, topicId }, 'claims sign-off link check failed; recording none');
          }
        }
        await sql.begin(async (tx) => {
          const locked = await readItem(tx, 'run', topicId, { forUpdate: true });
          const lockedRun = locked?.value as ProductionRun | null;
          if (!locked || !lockedRun) throw httpError(404, NO_RUN);
          const fresh = evaluateClaims(lockedRun);
          if (fresh.revision !== revision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
          throwIfFlagsOpen(fresh);
          const details: ClaimsSignOffDetails = {
            parts: fresh.parts,
            unsourcedStats: fresh.stats.filter((s) => s.unsourced).map((s) => ({ index: s.index, value: s.value, label: s.label })),
            acknowledgements: acknowledgementRecords(lockedRun),
            linkChecks,
            citationCount: fresh.stats.reduce((n, s) => n + s.citations.length, 0),
            fixedFlagCount: fresh.flags.filter((f) => f.state === 'fixed').length,
          };
          await grantApprovalIn(tx, grant(null, details as unknown as Record<string, unknown>));
        }).catch((err: unknown) => { throw toStorageError(err); });
      } else if (stage === 'storyboard') {
        // Claim flags live in stage3.claimFlags and are deliberately NOT resolved here; only critic flags are.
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
