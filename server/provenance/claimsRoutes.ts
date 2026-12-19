/**
 * Claims review, link check and flag acknowledgement routes (EDIT-01, EDIT-02, D-03, D-04, D-08).
 *
 * Everything shown is recomputed from the stored run. Acknowledgements are written only here, attributed to the
 * authenticated principal, and the link check runs outside any transaction and never blocks a sign-off.
 */
import type { Express } from 'express';
import { z } from 'zod';
import type { ClaimsReview, ClaimsSignOffDetails, LinkCheckResponse, LinkCheckView } from '../../src/types/claims';
import type { ClaimAcknowledgement, ProductionRun } from '../../src/types/pipeline';
import { getPrincipal, requireUserPrincipal } from '../auth/context';
import { principalToActor, recordAudit } from '../auth/audit';
import type { Sql } from '../db/pool';
import { workspaceId } from '../db/workspaceScope';
import { readItem, recordClaimAcknowledgement } from '../db/workspaceRepository';
import { idempotent } from '../idempotency';
import { linkChecker, type LinkChecker } from '../linkCheck';
import { getCorrelationId } from '../requestContext';
import { latestApprovals, type ApprovalRecord } from './approvals';
import { citationUrls, claimsApprovalCurrent, evaluateClaims, type ClaimsEvaluation } from './claims';
import { fail, httpError, topicIdOf } from './routes';

export const LINK_CHECK_COOLDOWN_MS = 10_000;
const KEY_RE = /^[a-f0-9]{16}$/;
const NO_RUN = 'No production run found for this topic.';

const ackSchema = z.strictObject({ key: z.string().regex(KEY_RE), reason: z.string().trim().min(10).max(300) });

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

async function loadTopic(sql: Sql, topicId: number): Promise<{ topicCode: string; run: ProductionRun; version: number }> {
  const topic = await readItem(sql, 'topic', topicId);
  const run = await readItem(sql, 'run', topicId);
  if (!topic?.value || topic.deleted || !run?.value || run.deleted) throw httpError(404, NO_RUN);
  return { topicCode: (topic.value as { topicCode: string }).topicCode, run: run.value as ProductionRun, version: run.version };
}

export function registerClaimsRoutes(app: Express, deps: { sql: Sql; checker?: LinkChecker; now?: () => number }): void {
  const { sql } = deps;
  const checker = deps.checker ?? linkChecker;
  const now = deps.now ?? Date.now;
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
