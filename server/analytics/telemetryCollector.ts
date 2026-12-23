import type { ProductionRun, PublishReceipt } from '../../src/types/pipeline';
import {
  emptyTelemetryRow, isRetentionReported, mergeCollected, RETENTION_METRICS, TELEMETRY_PLATFORM,
  type CollectedCounts, type CollectedRetention,
} from '../../src/utils/telemetryRows';
import type { Sql } from '../db/pool';
import { readItem, updateRunTelemetry } from '../db/workspaceRepository';
import { getLogger, logSwallowedError } from '../logger';
import type { FetchLike } from '../publishers/types';
import type { ZernioConnection } from '../publishers/zernioClient';
import { newCorrelationId, runWithContext } from '../requestContext';
import { getZernioConnection } from '../userZernio';
import { fetchPostAnalytics, fetchYouTubeRetention, mapCounts, mapRetention } from './zernioAnalytics';

const HOUR_MS = 3_600_000;
const COUNTS_AFTER_MS = 48 * HOUR_MS;
/** Later figures are not 48 h figures. A post that missed this window is left for manual entry. */
const COUNTS_UNTIL_MS = 96 * HOUR_MS;
const RETENTION_AFTER_MS = 72 * HOUR_MS;
/** Later than this, a metric that is still missing is treated as not reported. */
const GIVE_UP_AFTER_MS = 7 * 24 * HOUR_MS;
const WINDOW_DAYS = 10;
const POLL_MS = 30 * 60_000;
/** Counts need the 48 h sync; retention changes slowly, so it is re-read only every 3 hours. */
const RETENTION_EVERY_POLLS = 6;
const FIRST_RUN_DELAY_MS = 60_000;

export interface TelemetrySweepResult { checked: number; updated: number; failed: number }

interface Candidate { user_id: string; workspace_id: string; topic_id: number; receipt: PublishReceipt }

/**
 * The newest Zernio post per topic and platform, only in libraries whose owner is active and connected.
 * Dates are ISO strings compared as text: a cast would let one malformed imported receipt fail the whole sweep.
 */
async function dueCandidates(sql: Sql, now: number): Promise<Candidate[]> {
  return sql<Candidate[]>`
    select * from (
      select distinct on (p.workspace_id, p.topic_id, p.platform_id)
        w.user_id, p.workspace_id, p.topic_id, p.value as receipt
      from studio.publish_receipts p
      join studio.account_workspaces w on w.workspace_id = p.workspace_id
      join studio.users u on u.id = w.user_id and u.status = 'active'
      join studio.user_zernio_connections z on z.user_id = w.user_id
      where p.deleted_at is null and p.receipt_id like 'zn\\_%' and p.status <> 'failed'
      order by p.workspace_id, p.topic_id, p.platform_id, p.value ->> 'publishedAt' collate "C" desc
    ) latest
    where receipt ->> 'publishedAt' collate "C"
      between ${new Date(now - WINDOW_DAYS * 24 * HOUR_MS).toISOString()} and ${new Date(now - COUNTS_AFTER_MS).toISOString()}
    order by user_id, receipt ->> 'publishedAt'`;
}

async function collectOne(sql: Sql, c: Candidate, connection: ZernioConnection, fetchFn: FetchLike, now: number): Promise<boolean> {
  const { receipt } = c;
  const platform = TELEMETRY_PLATFORM[receipt.platformId];
  const stored = await readItem(sql, 'run', c.topic_id);
  const run = stored && !stored.deleted ? (stored.value as ProductionRun) : null;
  if (!run?.stage5) return false;
  const current = run.stage5.telemetry.find((r) => r.platform === platform);
  const mine = current?.sourceReceiptId === receipt.id ? current : undefined;
  const needsCounts = !mine?.countsCollectedAt;
  const receiptAge = now - Date.parse(receipt.publishedAt);
  if (needsCounts) {
    // Only a draft can have gone live later than its receipt says.
    if (receiptAge > COUNTS_UNTIL_MS && receipt.status !== 'draft') return false;
  } else if (mine?.retentionCollectedAt || receiptAge < RETENTION_AFTER_MS || Math.floor(now / POLL_MS) % RETENTION_EVERY_POLLS !== 0) {
    return false;
  }

  const key = connection.apiKey;
  const post = await fetchPostAnalytics(fetchFn, key, receipt.zernioPostId ?? receipt.externalPostId, receipt.platformId);
  if (!post) return false;
  // A TikTok inbox draft goes live later than its receipt; the clock starts when the post does.
  const publishedAt = Math.max(Date.parse(receipt.publishedAt), Date.parse(post.publishedAt ?? '') || 0);
  const age = now - publishedAt;
  if (age < COUNTS_AFTER_MS) return false;

  let counts: CollectedCounts | undefined;
  if (needsCounts) {
    // The sync itself must fall in the window; the next one is at most ~90 minutes away.
    const syncedAge = Date.parse(post.lastUpdated ?? '') - publishedAt;
    if (!(syncedAge >= COUNTS_AFTER_MS && syncedAge <= COUNTS_UNTIL_MS)) return false;
    counts = mapCounts(receipt.platformId, post.metrics) ?? undefined;
    if (!counts) return false;
  }

  let retention: CollectedRetention | undefined;
  let retentionFinal = false;
  if (age >= RETENTION_AFTER_MS) {
    const durationSec = run.stage4?.masterRender?.report?.durationSec ?? run.stage4?.manifest?.duration_sec ?? null;
    let provisional = false;
    try {
      if (receipt.platformId === 'youtube') {
        if (post.platformPostId && post.accountId) {
          ({ retention, provisional } = await fetchYouTubeRetention(
            fetchFn, key, { videoId: post.platformPostId, accountId: post.accountId, publishedAt }, durationSec,
          ));
        }
      } else {
        retention = mapRetention(receipt.platformId, post.metrics, durationSec);
      }
    } catch (err) {
      // Only a rate limit ends the sweep: a detail report can fail for this post alone (missing permission, deleted
      // video), and that must neither lose the counts nor hold up the user's other posts.
      if (!counts && (err as { statusCode?: number }).statusCode === 429) throw err;
      logSwallowedError(err, 'reading post retention failed', { topicId: c.topic_id, platformId: receipt.platformId });
    }
    const complete = RETENTION_METRICS.every((m) => !isRetentionReported(platform, m) || (retention?.[m] ?? null) !== null);
    retentionFinal = (complete && !provisional) || age >= GIVE_UP_AFTER_MS;
  }
  if (!counts && !retention && !retentionFinal) return false;

  const at = new Date(now).toISOString();
  return updateRunTelemetry(sql, c.topic_id, (rows) => {
    const merge = (row = emptyTelemetryRow(platform)) => mergeCollected(row, { receiptId: receipt.id, at, counts, retention, retentionFinal });
    return rows.some((r) => r.platform === platform)
      ? rows.map((r) => (r.platform === platform ? merge(r) : r))
      : [...rows, merge()];
  });
}

export async function runTelemetrySweep(
  sql: Sql, deps: { fetchFn?: FetchLike; now?: () => number } = {},
): Promise<TelemetrySweepResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.now ?? Date.now)();
  const summary: TelemetrySweepResult = { checked: 0, updated: 0, failed: 0 };
  const stopped = new Set<string>();
  for (const c of await dueCandidates(sql, now)) {
    if (stopped.has(c.user_id)) continue;
    await runWithContext({ correlationId: newCorrelationId(), user: null, workspaceId: c.workspace_id }, async () => {
      try {
        // Read per post, so a key replaced or an account disabled mid-sweep takes effect at once.
        const connection = await getZernioConnection(c.user_id, sql);
        if (!connection) return;
        summary.checked += 1;
        if (await collectOne(sql, c, connection, fetchFn, now)) summary.updated += 1;
      } catch (err) {
        summary.failed += 1;
        const status = (err as { statusCode?: number }).statusCode;
        // Plan, quota or rate limits hit every request with this key; try again next sweep.
        if (status === 403 || status === 429) stopped.add(c.user_id);
        logSwallowedError(err, 'collecting post telemetry failed', { topicId: c.topic_id, platformId: c.receipt.platformId });
      }
    });
  }
  return summary;
}

export function startTelemetryCollector(sql: Sql): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runTelemetrySweep(sql)
      .then((res) => { if (res.updated > 0 || res.failed > 0) getLogger().info(res, 'telemetry sweep finished'); })
      .catch((err: unknown) => logSwallowedError(err, 'telemetry sweep failed'))
      .finally(() => { running = false; });
  };
  const first = setTimeout(tick, FIRST_RUN_DELAY_MS);
  const timer = setInterval(tick, POLL_MS);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
