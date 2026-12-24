/**
 * "Find citations" in Stage 2: searches the web for sources behind the research stats and stores the ones that check out.
 * Sources are notes for the editor. They never gate a render or a publish.
 */
import type { Express } from 'express';
import { z } from 'zod';
import type { ProductionRun, TopicItem } from '../src/types/pipeline';
import type { FindCitationsResponse } from '../src/utils/citationsApi';
import { principalToActor, recordAudit } from './auth/audit';
import { getPrincipal } from './auth/context';
import { findCitationsForStats, type CitationFinderInput, type CitationFinderResult } from './citationFinder';
import type { Sql } from './db/pool';
import { mergeStatCitations, readItem } from './db/workspaceRepository';
import { workspaceId } from './db/workspaceScope';
import { idempotent } from './idempotency';
import { markIdempotencySpent } from './idempotencySpend';
import { fail, httpError, topicIdOf } from './provenance/routes';
import { getCorrelationId } from './requestContext';

const bodySchema = z.strictObject({ mode: z.enum(['unsourced', 'all']) });

export type CitationFinder = (input: CitationFinderInput) => Promise<CitationFinderResult>;

export function registerCitationRoutes(app: Express, deps: { sql: Sql; finder?: CitationFinder }): void {
  const { sql } = deps;
  const finder = deps.finder ?? findCitationsForStats;

  app.post('/api/topics/:topicId/citations/find', idempotent('citations.find', { settings: { lockSeconds: 60 } }), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Choose which stats to search for.');
      const { mode } = parsed.data;
      const topicRow = await readItem(sql, 'topic', topicId);
      const runRow = await readItem(sql, 'run', topicId);
      if (!topicRow?.value || topicRow.deleted || !runRow?.value || runRow.deleted) {
        throw httpError(404, 'No production run found for this topic.');
      }
      const topic = topicRow.value as TopicItem;
      const stats = (runRow.value as ProductionRun).stage2?.researchStats ?? [];
      if (stats.length === 0) throw httpError(409, 'Write a script with research stats first.', 'NO_RESEARCH_STATS');

      const targets = stats
        .map((stat, index) => ({ index, value: stat.value, label: stat.label, existingUrls: (stat.citations ?? []).map((c) => c.url) }))
        .filter((stat) => mode === 'all' || stat.existingUrls.length === 0);
      // Nothing to look for: answer without a paid search.
      if (targets.length === 0) {
        res.json({ addedCount: 0, matchedStats: 0, totalTargetStats: 0 } satisfies FindCitationsResponse);
        return;
      }

      // The search and link checks take seconds, so they run outside any database transaction.
      const result = await finder({ workspaceId: workspaceId(), topic, stats: targets });
      markIdempotencySpent();
      const merged = await mergeStatCitations(sql, topicId, {
        targets,
        byStatIndex: result.byStatIndex,
        grounding: { status: result.groundingStatus, provider: result.provider, queriedAt: result.queriedAt, sources: result.sources },
      });

      const principal = getPrincipal(res);
      await recordAudit(sql, {
        action: 'citations.found',
        outcome: 'success',
        actor: principalToActor(principal),
        target: { type: 'topic', id: String(topicId), label: topic.topicCode },
        method: principal?.method ?? null,
        correlationId: getCorrelationId() ?? null,
        details: { provider: result.provider, mode, totalTargetStats: targets.length, matchedStats: merged.matchedStats, addedCount: merged.addedCount },
      });
      res.json({
        addedCount: merged.addedCount, matchedStats: merged.matchedStats, totalTargetStats: targets.length,
      } satisfies FindCitationsResponse);
    } catch (err) {
      fail(res, err);
    }
  });
}
