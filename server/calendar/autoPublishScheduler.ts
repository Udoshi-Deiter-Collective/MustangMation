import type { PublishPlatformId } from '../../src/types/admin';
import type { ProductionRun, PublishReceipt, TopicItem } from '../../src/types/pipeline';
import { getPublishingConfig, getSchedulingConfig } from '../adminSettings';
import { recordAuditBestEffort } from '../auth/audit';
import { SCHEDULE_PUBLISH_LOCK } from '../db/locks';
import type { Sql } from '../db/pool';
import { readItem, recordPublishReceipts } from '../db/workspaceRepository';
import { getLogger, logSwallowedError } from '../logger';
import { publishClaimedMaster } from '../provenance/publishClaim';
import { assertMasterPublishable } from '../provenance/publishGate';
import {
  PUBLISH_PLATFORM_IDS,
  publishEpisodeToAll,
  publishEpisodeToPlatform,
  type FetchLike,
  type PlatformPublishInput,
  type PublishAllOutcome,
} from '../publishers';
import { getRequestContext, newCorrelationId, runWithContext } from '../requestContext';
import { assertSafeFilename, assertSafeTopicCode, resolveArtifactFilePath } from '../storage';
import { getZernioConnection, platformReadinessFor, platformsNeedingAttention, refreshZernioConnection } from '../userZernio';
import type { ScheduleRow } from './scheduleRepository';
import { pushScheduleToConnectedCalendars } from './syncService';

export interface AutoPublishSweepResult {
  checked: number;
  published: number;
  blocked: number;
  failed: number;
}

export interface AutoPublishDeps {
  assertMasterPublishable?: typeof assertMasterPublishable;
  publishEpisodeToPlatform?: typeof publishEpisodeToPlatform;
  publishEpisodeToAll?: typeof publishEpisodeToAll;
  zernioFetch?: FetchLike;
  pushCalendarUpdate?: (sql: Sql, workspaceId: string, scheduleId: string) => Promise<void>;
}

const DEFAULT_POLL_MS = 30_000;
const FIRST_RUN_DELAY_MS = 15_000;

/** Every library belongs to one account; created_by can be empty or someone else, so it is not used here. */
async function activeLibraryOwner(sql: Sql, workspaceId: string): Promise<string | null> {
  const [row] = await sql<{ id: string }[]>`
    select u.id from studio.account_workspaces w join studio.users u on u.id = w.user_id
    where w.workspace_id = ${workspaceId} and u.status = 'active'`;
  return row?.id ?? null;
}

/** Runs `fn` with the owner's publishing connection while the acting identity stays the scheduler. */
function asPublisher<T>(userId: string | null, fn: () => T): T {
  const ctx = getRequestContext();
  return ctx && userId ? runWithContext({ ...ctx, publisherUserId: userId }, fn) : fn();
}

async function markBlocked(sql: Sql, slot: ScheduleRow, reason: string): Promise<void> {
  const safeReason = reason.slice(0, 950);
  await sql`
    update studio.publication_schedules
    set status = 'blocked', auto_publish_error = ${safeReason}, updated_at = now()
    where id = ${slot.id}`;
  void recordAuditBestEffort({
    action: 'schedule.auto_publish_blocked',
    outcome: 'denied',
    actor: { kind: 'service' },
    method: 'service',
    target: { type: 'schedule', id: slot.id, label: `Topic ${slot.topic_id}${slot.platform_id ? ` (${slot.platform_id})` : ''}` },
    details: { topicId: slot.topic_id, platformId: slot.platform_id, reason: safeReason },
  });
}

async function markFailed(sql: Sql, slot: ScheduleRow, reason: string): Promise<void> {
  const safeReason = reason.slice(0, 950);
  await sql`
    update studio.publication_schedules
    set status = 'failed', auto_publish_error = ${safeReason}, updated_at = now()
    where id = ${slot.id}`;
  void recordAuditBestEffort({
    action: 'schedule.auto_publish_failed',
    outcome: 'failure',
    actor: { kind: 'service' },
    method: 'service',
    target: { type: 'schedule', id: slot.id, label: `Topic ${slot.topic_id}${slot.platform_id ? ` (${slot.platform_id})` : ''}` },
    details: { topicId: slot.topic_id, platformId: slot.platform_id, reason: safeReason },
  });
}

export async function runAutoPublishSweep(
  sql: Sql,
  dataDir: string,
  deps: AutoPublishDeps = {},
): Promise<AutoPublishSweepResult> {
  const config = getSchedulingConfig();
  if (!config.autoPublishEnabled) {
    return { checked: 0, published: 0, blocked: 0, failed: 0 };
  }

  const checkGate = deps.assertMasterPublishable ?? assertMasterPublishable;
  const pubSingle = deps.publishEpisodeToPlatform ?? publishEpisodeToPlatform;
  const pubAll = deps.publishEpisodeToAll ?? publishEpisodeToAll;
  const pushCal = deps.pushCalendarUpdate ?? ((s, wsId, id) => pushScheduleToConnectedCalendars(s, wsId, id));

  // Claim up to 5 due slots atomically under the advisory lock + FOR UPDATE SKIP LOCKED
  const claimed = await sql.begin(async (tx) => {
    const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${SCHEDULE_PUBLISH_LOCK}) as locked`;
    if (!locked) return [] as ScheduleRow[];
    return tx<ScheduleRow[]>`
      with due as (
        select id from studio.publication_schedules
        where deleted_at is null
          and auto_publish = true
          and status = 'scheduled'
          and estimated_publish_at <= now()
        order by estimated_publish_at asc
        limit 5
        for update skip locked
      )
      update studio.publication_schedules s
      set status = 'publishing',
          auto_publish_attempted_at = now(),
          auto_publish_error = null,
          updated_at = now()
      from due
      where s.id = due.id
      returning s.*`;
  });

  const summary: AutoPublishSweepResult = { checked: claimed.length, published: 0, blocked: 0, failed: 0 };

  for (const slot of claimed) {
    await runWithContext(
      { correlationId: newCorrelationId(), user: null, workspaceId: slot.workspace_id },
      async () => {
        try {
          const [topicRow, runRow] = await Promise.all([
            readItem(sql, 'topic', slot.topic_id),
            readItem(sql, 'run', slot.topic_id),
          ]);
          const topic = topicRow && !topicRow.deleted ? (topicRow.value as TopicItem) : null;
          const run = runRow && !runRow.deleted ? (runRow.value as ProductionRun) : null;
          if (!topic || !run) {
            await markBlocked(sql, slot, 'Topic or production run no longer exists in this workspace.');
            summary.blocked += 1;
            return;
          }
          const masterFilename = run.stage4?.masterRender?.filename;
          const pkg = run.stage5?.package;
          if (!masterFilename || !pkg) {
            await markBlocked(
              sql,
              slot,
              !masterFilename
                ? 'No rendered or uploaded master MP4 exists for this topic yet.'
                : 'Stage 5 publishing package metadata has not been generated yet.',
            );
            summary.blocked += 1;
            return;
          }

          const safeCode = assertSafeTopicCode(topic.topicCode);
          const safeFilename = assertSafeFilename(masterFilename);

          // Fail-closed server publish gate: the active, current master with passing measured QA
          try {
            await checkGate(sql, {
              topicCode: safeCode,
              filename: safeFilename,
              topicId: slot.topic_id,
              pkg, platforms: slot.platform_id ? [slot.platform_id] : undefined,
              dataDir,
            });
          } catch (gateErr) {
            const msg = gateErr instanceof Error ? gateErr.message : 'The master is not ready to publish.';
            await markBlocked(sql, slot, msg);
            summary.blocked += 1;
            return;
          }

          const filePath = resolveArtifactFilePath(safeCode, safeFilename, dataDir);
          const publishInput: PlatformPublishInput = {
            topicCode: safeCode,
            filename: safeFilename,
            filePath,
            pkg,
            durationSec: run.stage4?.manifest?.duration_sec,
            mode: slot.publish_mode,
          };

          let ownerId: string | null = null;
          const viaZernio = getPublishingConfig().transport === 'zernio';
          if (viaZernio) {
            ownerId = await activeLibraryOwner(sql, slot.workspace_id);
            const problem = !ownerId
              ? 'This library has no active owner, so there is no Zernio account to publish with.'
              : !(await getZernioConnection(ownerId, sql))
                ? 'The library owner has not connected a Zernio account (Account → Zernio).'
                : null;
            if (!ownerId || problem) {
              await markFailed(sql, slot, problem ?? 'No Zernio account is available.');
              summary.failed += 1;
              return;
            }
            // Accounts may have changed since the owner last checked; if Zernio is unreachable the last known list stands.
            await refreshZernioConnection(ownerId, deps.zernioFetch ?? fetch).catch((err) =>
              logSwallowedError(err, 'refreshing Zernio accounts before auto-publish failed', { scheduleId: slot.id }),
            );
          }

          const readiness = await platformReadinessFor(ownerId);
          let receipts: PublishReceipt[] = [];
          let failures: string[] = [];

          if (slot.platform_id) {
            if (!readiness[slot.platform_id]) {
              await markBlocked(sql, slot, viaZernio
                ? `No usable ${slot.platform_id} account in the owner's Zernio connection. Check it in Account → Zernio.`
                : `Publishing platform "${slot.platform_id}" is not configured in Admin → Publishing Platforms.`);
              summary.blocked += 1;
              return;
            }
            const platformId = slot.platform_id;
            const receipt = await publishClaimedMaster(sql, safeCode, safeFilename,
              () => asPublisher(ownerId, () => pubSingle(platformId, publishInput)), (r) => [r]);
            receipts = [receipt];
          } else {
            // Exclude platforms that already have their own dedicated active staggered slot for this topic
            const staggered = await sql<{ platform_id: PublishPlatformId }[]>`
              select platform_id from studio.publication_schedules
              where workspace_id = ${slot.workspace_id} and topic_id = ${slot.topic_id}
                and platform_id is not null and deleted_at is null and status <> 'cancelled'`;
            const staggeredSet = new Set(staggered.map((r) => r.platform_id));
            const targetPlatforms = PUBLISH_PLATFORM_IDS.filter((p) => readiness[p] && !staggeredSet.has(p));
            if (targetPlatforms.length === 0) {
              await markBlocked(sql, slot, 'No connected publishing platforms are ready for this topic slot.');
              summary.blocked += 1;
              return;
            }
            const receiptsOf = (all: PublishAllOutcome[]) => all.flatMap((o) => (o.ok && o.receipt ? [o.receipt] : []));
            const outcomes = await publishClaimedMaster(sql, safeCode, safeFilename,
              () => asPublisher(ownerId, () => pubAll({ ...publishInput, platforms: targetPlatforms })), receiptsOf);
            receipts = receiptsOf(outcomes);
            // A platform the owner uses but that is not ready (account gone, or several with none chosen) must be visible.
            const skipped = ownerId ? (await platformsNeedingAttention(ownerId)).filter((p) => !staggeredSet.has(p)) : [];
            failures = [
              ...outcomes.filter((o) => !o.ok).map((o) => `${o.platformId}: ${o.error ?? 'failed'}`),
              ...skipped.map((p) => `${p}: skipped, choose a connected account in Account → Zernio`),
            ];
          }

          if (receipts.length === 0) {
            await markFailed(sql, slot, failures.join('; ') || 'Publishing returned no receipts.');
            summary.failed += 1;
            return;
          }

          await recordPublishReceipts(sql, slot.topic_id, receipts);
          const primaryReceipt = receipts[0];
          const actualAt = primaryReceipt.publishedAt || new Date().toISOString();
          const partialNote = failures.length > 0 ? `Partial auto-publish; failed: ${failures.join('; ')}` : null;

          await sql`
            update studio.publication_schedules
            set status = 'published',
                actual_published_at = ${actualAt}::timestamptz,
                actual_source = 'auto_publish',
                receipt_id = ${primaryReceipt.id},
                auto_publish_error = ${partialNote},
                updated_at = now()
            where id = ${slot.id}`;

          void recordAuditBestEffort({
            action: 'schedule.auto_published',
            outcome: 'success',
            actor: { kind: 'service' },
            method: 'service',
            target: { type: 'schedule', id: slot.id, label: `#${safeCode}${slot.platform_id ? ` (${slot.platform_id})` : ''}` },
            details: {
              topicId: slot.topic_id,
              platformId: slot.platform_id,
              receiptIds: receipts.map((r) => r.id).join(','),
              actualPublishedAt: actualAt,
            },
          });

          await pushCal(sql, slot.workspace_id, slot.id).catch((err) =>
            logSwallowedError(err, 'updating calendar after auto-publish failed', { scheduleId: slot.id }),
          );
          summary.published += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Auto-publish failed due to an unexpected error.';
          logSwallowedError(err, 'auto-publish slot execution failed', { scheduleId: slot.id });
          await markFailed(sql, slot, msg);
          summary.failed += 1;
        }
      },
    );
  }

  return summary;
}

export function startAutoPublishScheduler(sql: Sql, dataDir: string): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runAutoPublishSweep(sql, dataDir)
      .then((res) => {
        if (res.checked > 0) {
          getLogger().info(res, 'auto-publish scheduler sweep finished');
        }
      })
      .catch((err: unknown) => logSwallowedError(err, 'auto-publish scheduler sweep failed'))
      .finally(() => { running = false; });
  };
  const first = setTimeout(tick, FIRST_RUN_DELAY_MS);
  const timer = setInterval(tick, DEFAULT_POLL_MS);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
