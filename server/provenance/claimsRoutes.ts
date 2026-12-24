/**
 * Claims review, link check, automated citation finder, flag acknowledgement and one-click skip routes
 * (EDIT-01, EDIT-02, D-03, D-04, D-08).
 *
 * Everything shown is recomputed from the stored run. Acknowledgements and skips are written only here, attributed
 * to the authenticated principal, and outbound I/O (link checks, citation search) always runs outside any DB transaction.
 */
import type { Express } from 'express';
import { z } from 'zod';
import type { ClaimsReview, ClaimsSignOffDetails, FindCitationsResponse, LinkCheckResponse, LinkCheckView } from '../../src/types/claims';
import type { ClaimAcknowledgement, ProductionRun, TopicItem } from '../../src/types/pipeline';
import { getPrincipal, requireUserPrincipal } from '../auth/context';
import { principalToActor, recordAudit } from '../auth/audit';
import { findCitationsForStats, type CitationFinderDeps, type CitationFinderInput, type CitationFinderResult } from '../citationFinder';
import { toStorageError } from '../db/errors';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { mergeStatCitations, readItem, recordClaimAcknowledgement } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { markIdempotencySpent } from '../idempotencySpend';
import { linkChecker, type LinkChecker } from '../linkCheck';
import { getCorrelationId } from '../requestContext';
import { approverOf, grantApprovalIn, latestApprovals, type ApprovalRecord } from './approvals';
import { computeProvenance } from './chain';
import { acknowledgementRecords, citationUrls, claimsApprovalCurrent, evaluateClaims, type ClaimsEvaluation } from './claims';
import { REVISION_RE } from './revisions';
import { fail, httpError, topicIdOf } from './routes';

export const LINK_CHECK_COOLDOWN_MS = 10_000;
const KEY_RE = /^[a-f0-9]{16}$/;
const NO_RUN = 'No production run found for this topic.';

const ackSchema = z.strictObject({ key: z.string().regex(KEY_RE), reason: z.string().trim().min(10).max(300) });

const findCitationsSchema = z.strictObject({
  mode: z.enum(['unsourced', 'all']).optional(),
  statIndices: z.array(z.number().int().min(0).max(19)).max(20).optional(),
});

const skipClaimsSchema = z.strictObject({
  revision: z.string().regex(REVISION_RE).optional(),
});

export function summariseLinkChecks(results: LinkCheckView[]): LinkCheckResponse['summary'] {
  const ok = results.filter((r) => r.verdict === 'ok').length;
  const notChecked = results.filter((r) => r.verdict === 'not_checked').length;
  return { ok, dead: results.length - ok - notChecked, notChecked };
}

function signedOffOf(latest: ApprovalRecord | null, evaluation: ClaimsEvaluation): ClaimsReview['signedOff'] {
  if (!latest) return null;
  return {
    byLabel: latest.approvedByLabel,
    at: latest.approvedAt.toISOString(),
    revision: latest.revision,
    // Same rule as the chain and the publish gate (WR-03): an open or unrecorded flag un-currents the sign-off.
    current: claimsApprovalCurrent(evaluation, latest),
    details: latest.details as unknown as ClaimsSignOffDetails,
  };
}

export function buildClaimsReview(topicId: number, topicCode: string, run: ProductionRun, latestClaims: ApprovalRecord | null): ClaimsReview {
  const ev = evaluateClaims(run);
  return {
    topicId, topicCode, hasContent: ev.hasContent, revision: ev.revision, stats: ev.stats, flags: ev.flags,
    openFlagCount: ev.openFlagCount, unsourcedCount: ev.unsourcedCount, signedOff: signedOffOf(latestClaims, ev),
  };
}

async function loadTopic(
  sql: Sql,
  topicId: number,
): Promise<{ topic: Pick<TopicItem, 'topicCode' | 'title' | 'learningPearl'>; topicCode: string; run: ProductionRun; version: number }> {
  const topicRow = await readItem(sql, 'topic', topicId);
  const runRow = await readItem(sql, 'run', topicId);
  if (!topicRow?.value || topicRow.deleted || !runRow?.value || runRow.deleted) throw httpError(404, NO_RUN);
  const t = topicRow.value as Pick<TopicItem, 'topicCode' | 'title' | 'learningPearl'>;
  return { topic: t, topicCode: t.topicCode, run: runRow.value as ProductionRun, version: runRow.version };
}

export type CitationFinderFn = (input: CitationFinderInput, deps?: CitationFinderDeps) => Promise<CitationFinderResult>;

export function registerClaimsRoutes(
  app: Express,
  deps: { sql: Sql; dataDir?: string; checker?: LinkChecker; now?: () => number; finder?: CitationFinderFn },
): void {
  const { sql, dataDir } = deps;
  const checker = deps.checker ?? linkChecker;
  const now = deps.now ?? Date.now;
  const finder = deps.finder ?? findCitationsForStats;
  const cooldown = new Map<string, number>();

  const review = async (topicId: number): Promise<ClaimsReview> => {
    const { topicCode, run } = await loadTopic(sql, topicId);
    return buildClaimsReview(topicId, topicCode, run, (await latestApprovals(sql, topicId)).claims);
  };

  app.get('/api/topics/:topicId/claims', async (req, res) => {
    try {
      res.json(await review(topicIdOf(req)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/claims/link-check', async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const { run } = await loadTopic(sql, topicId);
      const principal = getPrincipal(res);
      const t = now();
      for (const [k, until] of cooldown) if (until <= t) cooldown.delete(k);
      const cooldownKey = `${workspaceId()}|${principal?.userId ?? 'service'}|${topicId}`;
      const until = cooldown.get(cooldownKey);
      if (until !== undefined && until > t) {
        res.setHeader('Retry-After', String(Math.ceil((until - t) / 1000)));
        throw httpError(429, 'A link check just ran. Wait a few seconds and try again.', 'LINK_CHECK_COOLDOWN');
      }
      cooldown.set(cooldownKey, t + LINK_CHECK_COOLDOWN_MS);
      const urls = citationUrls(run);
      // Outside any transaction: outbound I/O must not hold a DB connection or lock.
      const results = urls.length === 0 ? [] : await checker.check(workspaceId(), urls);
      const body: LinkCheckResponse = { results, summary: summariseLinkChecks(results) };
      res.json(body);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/claims/find-citations', idempotent('claims.find-citations', { settings: { lockSeconds: 60 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = findCitationsSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose valid citation search options.');
      const mode = parsed.data.mode ?? 'unsourced';
      const { topic, topicCode, run } = await loadTopic(sql, topicId);
      const allStats = run.stage2?.researchStats ?? [];
      if (allStats.length === 0) {
        throw httpError(409, 'Generate a Stage 2 script with research stats before finding citations.', 'NO_RESEARCH_STATS');
      }

      const indexFilter = parsed.data.statIndices ? new Set(parsed.data.statIndices) : null;
      const targets = allStats
        .map((stat, index) => ({
          index,
          value: stat.value,
          label: stat.label,
          existingUrls: (stat.citations ?? []).map((c) => c.url),
        }))
        .filter((s) => {
          if (indexFilter) return indexFilter.has(s.index);
          return mode === 'all' || s.existingUrls.length === 0;
        });

      // Avoid a paid search call when all targeted stats already have sources in unsourced mode.
      if (targets.length === 0) {
        const current = await review(topicId);
        const body: FindCitationsResponse = {
          review: current,
          addedCount: 0,
          matchedStats: 0,
          totalTargetStats: 0,
          provider: run.stage2?.grounding?.provider ?? 'none',
          groundingStatus: 'grounded',
          linkChecks: [],
        };
        res.json(body);
        return;
      }

      // Run outbound search and link verification outside any database transaction.
      const result = await finder(
        { workspaceId: workspaceId(), topic, stats: targets },
        { checker, now },
      );
      markIdempotencySpent();

      const merged = await mergeStatCitations(sql, topicId, {
        targets: targets.map(({ index, value, label }) => ({ index, value, label })),
        byStatIndex: result.byStatIndex,
        grounding: {
          status: result.groundingStatus,
          provider: result.provider,
          queriedAt: result.queriedAt,
          sources: result.sources,
        },
      });

      const principal = getPrincipal(res);
      await recordAudit(sql, {
        action: 'claims.citations_found',
        outcome: 'success',
        actor: principalToActor(principal),
        target: { type: 'topic', id: String(topicId), label: topicCode },
        method: principal?.method ?? null,
        correlationId: getCorrelationId() ?? null,
        details: {
          provider: result.provider,
          mode,
          totalTargetStats: targets.length,
          matchedStats: merged.matchedStats,
          addedCount: merged.addedCount,
        },
      });

      const freshReview = await review(topicId);
      const body: FindCitationsResponse = {
        review: freshReview,
        addedCount: merged.addedCount,
        matchedStats: merged.matchedStats,
        totalTargetStats: targets.length,
        provider: result.provider,
        groundingStatus: result.groundingStatus,
        linkChecks: result.linkChecks,
      };
      res.json(body);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/claims/skip', idempotent('claims.skip', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = skipClaimsSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose a valid revision to skip.');
      const principal = getPrincipal(res);
      approverOf(principal);
      const { topicCode } = await loadTopic(sql, topicId);

      await sql.begin(async (tx) => {
        const locked = await readItem(tx, 'run', topicId, { forUpdate: true });
        const lockedRun = locked && !locked.deleted ? (locked.value as ProductionRun | null) : null;
        if (!lockedRun) throw httpError(404, NO_RUN);
        const fresh = evaluateClaims(lockedRun);
        if (parsed.data.revision && parsed.data.revision !== fresh.contentRevision) {
          throw httpError(409, 'This changed since you looked at it. Review the latest version, then skip again.', 'APPROVAL_STALE');
        }
        const details: ClaimsSignOffDetails = {
          parts: fresh.parts,
          unsourcedStats: fresh.stats.filter((s) => s.unsourced).map((s) => ({ index: s.index, value: s.value, label: s.label })),
          acknowledgements: acknowledgementRecords(lockedRun),
          linkChecks: [],
          citationCount: fresh.stats.reduce((n, s) => n + s.citations.length, 0),
          fixedFlagCount: fresh.flags.filter((f) => f.state === 'fixed').length,
          skipped: true,
        };
        await grantApprovalIn(tx, {
          topicId,
          topicCode,
          stage: 'claims',
          revision: fresh.contentRevision,
          artifactVersionId: null,
          details: details as unknown as Record<string, unknown>,
          principal,
          source: 'user',
          correlationId: getCorrelationId() ?? null,
        });
      }).catch((err: unknown) => { throw toStorageError(err); });

      res.status(201).json({ provenance: await computeProvenance(sql, topicId, { dataDir }) });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/claims/acknowledgements', idempotent('claims.acknowledge'), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = ackSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Give a reason of 10 to 300 characters.');
      const { key, reason } = parsed.data;
      const principal = requireUserPrincipal(res);
      const { topicCode, run } = await loadTopic(sql, topicId);
      const flag = evaluateClaims(run).flags.find((f) => f.key === key && (f.state === 'open' || f.state === 'acknowledged'));
      if (!flag) throw httpError(409, 'That flag is no longer in the script. Reload the review.', 'FLAG_NOT_FOUND');
      const ack: ClaimAcknowledgement = {
        reason, quote: flag.quote, locationLabel: flag.locationLabel, byUserId: principal.userId,
        byLabel: (principal.displayName || principal.email || 'Editor').slice(0, 120), at: new Date(now()).toISOString(),
      };
      // Only acknowledgements of flags that still exist are kept, recomputed under the run lock (WR-06).
      await recordClaimAcknowledgement(sql, topicId, key, ack, (locked) => evaluateClaims(locked).flags.map((f) => f.key));
      await recordAudit(sql, {
        action: 'claims.acknowledged', outcome: 'success', actor: principalToActor(principal),
        target: { type: 'topic', id: String(topicId), label: topicCode }, method: principal.method,
        correlationId: getCorrelationId() ?? null, details: { key },
      });
      res.json(await review(topicId));
    } catch (err) {
      fail(res, err);
    }
  });
}
