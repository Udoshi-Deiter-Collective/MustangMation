import type { PublishPlatformId } from '../../src/types/admin';
import type { PublicationScheduleSlot } from '../../src/types/calendar';
import type { ContentPillar, TopicItem } from '../../src/types/pipeline';
import { getSchedulingConfig } from '../adminSettings';
import { recordAuditBestEffort } from '../auth/audit';
import { CALENDAR_SYNC_LOCK } from '../db/locks';
import type { Sql } from '../db/pool';
import { getLogger, logSwallowedError } from '../logger';
import type { FetchLike } from '../publishers/types';
import { fetchInboundIcalFeed, type DnsLookupFn } from './ical';
import {
  deleteRemoteCalendarEvent,
  listRemoteCalendars,
  pullRemoteCalendarEvents,
  refreshCalendarAccessToken,
  resolveStudioOrigin,
  upsertRemoteCalendarEvent,
  type OutboundCalendarEvent,
} from './providers';
import {
  decryptCalendarToken,
  encryptCalendarToken,
  getConnectionRow,
  listSchedules,
  type ConnectionRow,
} from './scheduleRepository';

const PLATFORM_LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};

export interface SyncOutcome {
  connectionId: string;
  pulledCount: number;
  pushedCount: number;
  conflictsDetected: number;
  error: string | null;
}

export async function ensureValidAccessToken(
  sql: Sql,
  conn: ConnectionRow,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  if (conn.provider === 'ical_inbound') {
    throw Object.assign(new Error('Inbound iCal feeds do not use OAuth tokens.'), { statusCode: 400 });
  }
  const expiresMs = conn.token_expires_at ? conn.token_expires_at.getTime() : 0;
  const stillValid = conn.access_token_ciphertext && expiresMs > Date.now() + 5 * 60_000;
  if (stillValid && conn.access_token_ciphertext) {
    return decryptCalendarToken(conn.id, 'access', conn.access_token_ciphertext);
  }
  if (!conn.refresh_token_ciphertext) {
    if (conn.access_token_ciphertext) {
      return decryptCalendarToken(conn.id, 'access', conn.access_token_ciphertext);
    }
    throw Object.assign(new Error('Calendar authorization expired. Please reconnect this calendar.'), { statusCode: 401 });
  }
  const refreshToken = decryptCalendarToken(conn.id, 'refresh', conn.refresh_token_ciphertext);
  const refreshed = await refreshCalendarAccessToken({
    provider: conn.provider,
    refreshToken,
    fetchFn,
  });
  const nextAccessCipher = encryptCalendarToken(conn.id, 'access', refreshed.accessToken);
  const nextRefreshCipher = refreshed.refreshToken
    ? encryptCalendarToken(conn.id, 'refresh', refreshed.refreshToken)
    : conn.refresh_token_ciphertext;

  await sql`
    update studio.calendar_connections
    set access_token_ciphertext = ${nextAccessCipher},
        refresh_token_ciphertext = ${nextRefreshCipher},
        token_expires_at = ${refreshed.expiresAt},
        updated_at = now()
    where id = ${conn.id}`;

  return refreshed.accessToken;
}

export async function listCalendarsForConnection(
  sql: Sql,
  connectionId: string,
  workspaceId: string,
  fetchFn: FetchLike = fetch,
) {
  const conn = await getConnectionRow(sql, connectionId, workspaceId);
  if (!conn) throw Object.assign(new Error('Calendar connection not found.'), { statusCode: 404 });
  if (conn.provider === 'ical_inbound') return [];
  const accessToken = await ensureValidAccessToken(sql, conn, fetchFn);
  return listRemoteCalendars(conn.provider, accessToken, fetchFn);
}

async function loadTopicMetaMap(
  sql: Sql,
  workspaceId: string,
): Promise<{ topics: Map<number, TopicItem>; pillars: Map<number, ContentPillar> }> {
  const [topicRows, pillarRows] = await Promise.all([
    sql<{ id: number; value: TopicItem }[]>`
      select id, value from studio.topics where workspace_id = ${workspaceId} and deleted_at is null`,
    sql<{ id: number; value: ContentPillar }[]>`
      select id, value from studio.pillars where workspace_id = ${workspaceId} and deleted_at is null`,
  ]);
  return {
    topics: new Map(topicRows.map((r) => [r.id, r.value])),
    pillars: new Map(pillarRows.map((r) => [r.id, r.value])),
  };
}

function buildOutboundEvent(
  slot: PublicationScheduleSlot,
  topic: TopicItem | undefined,
  pillar: ContentPillar | undefined,
): OutboundCalendarEvent {
  const code = topic?.topicCode ?? String(slot.topicId).padStart(3, '0');
  const titleText = topic?.title ?? `Topic #${slot.topicId}`;
  const platformLabel = slot.platformId ? PLATFORM_LABELS[slot.platformId] : 'All Platforms';
  const prefix = slot.status === 'published' ? '[Published] ' : slot.status === 'blocked' ? '[Blocked] ' : '';
  const start = new Date(slot.estimatedPublishAt);
  const end = new Date(start.getTime() + 30 * 60_000);
  const lines = [
    `MustangMation Studio — Publication Slot`,
    `Topic: #${code} · ${titleText}`,
    `Platform: ${platformLabel}`,
    `Status: ${slot.status.toUpperCase()}${slot.autoPublish ? ' (Auto-Publish enabled)' : ''}`,
    `Estimated Publish: ${start.toISOString()}`,
  ];
  if (slot.actualPublishedAt) lines.push(`Actual Published: ${slot.actualPublishedAt}`);
  if (pillar) lines.push(`Pillar: ${pillar.code} · ${pillar.name}`);
  if (slot.notes.trim()) lines.push(`Notes: ${slot.notes.trim()}`);
  lines.push(`Open Studio: ${resolveStudioOrigin()}`);

  return {
    scheduleId: slot.id,
    title: `${prefix}#${code} (${platformLabel}): ${titleText}`.slice(0, 200),
    description: lines.join('\n'),
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    timezone: slot.timezone || getSchedulingConfig().defaultTimezone || 'UTC',
    reminderMinutes: slot.status === 'scheduled' ? slot.reminderMinutes : [],
    status: slot.status === 'cancelled' ? 'cancelled' : 'confirmed',
  };
}

/** Pushes a single schedule slot (create, update, or cancel/delete) to all enabled writable connections in the workspace. */
export async function pushScheduleToConnectedCalendars(
  sql: Sql,
  workspaceId: string,
  scheduleId: string,
  opts: { fetchFn?: FetchLike } = {},
): Promise<void> {
  const fetchFn = opts.fetchFn ?? fetch;
  const [rawSlot] = await sql<{
    id: string;
    topic_id: number;
    platform_id: PublishPlatformId | null;
    estimated_publish_at: Date;
    actual_published_at: Date | null;
    actual_source: PublicationScheduleSlot['actualSource'];
    actual_note: string | null;
    status: PublicationScheduleSlot['status'];
    auto_publish: boolean;
    publish_mode: PublicationScheduleSlot['publishMode'];
    auto_publish_error: string | null;
    auto_publish_attempted_at: Date | null;
    receipt_id: string | null;
    timezone: string;
    notes: string;
    reminder_minutes: number[];
    created_at: Date;
    updated_at: Date;
    deleted_at: Date | null;
  }[]>`select * from studio.publication_schedules where id = ${scheduleId}::uuid and workspace_id = ${workspaceId}`;
  if (!rawSlot) return;

  const connections = await sql<ConnectionRow[]>`
    select * from studio.calendar_connections
    where workspace_id = ${workspaceId}
      and enabled = true
      and provider in ('google', 'outlook')
      and sync_direction in ('two_way', 'push_only')`;
  if (connections.length === 0) return;

  const existingLinks = await sql<{ connection_id: string; external_event_id: string }[]>`
    select connection_id, external_event_id from studio.calendar_event_links where schedule_id = ${scheduleId}::uuid`;
  const linkByConn = new Map(existingLinks.map((l) => [l.connection_id, l.external_event_id]));

  const isRemoved = rawSlot.deleted_at !== null || rawSlot.status === 'cancelled';
  const meta = isRemoved ? null : await loadTopicMetaMap(sql, workspaceId);
  const slotView: PublicationScheduleSlot = {
    id: rawSlot.id,
    topicId: rawSlot.topic_id,
    platformId: rawSlot.platform_id,
    estimatedPublishAt: rawSlot.estimated_publish_at.toISOString(),
    actualPublishedAt: rawSlot.actual_published_at?.toISOString() ?? null,
    actualSource: rawSlot.actual_source,
    actualNote: rawSlot.actual_note,
    status: rawSlot.status,
    autoPublish: rawSlot.auto_publish,
    publishMode: rawSlot.publish_mode,
    autoPublishError: rawSlot.auto_publish_error,
    autoPublishAttemptedAt: rawSlot.auto_publish_attempted_at?.toISOString() ?? null,
    receiptId: rawSlot.receipt_id,
    timezone: rawSlot.timezone,
    notes: rawSlot.notes,
    reminderMinutes: rawSlot.reminder_minutes ?? [],
    createdAt: rawSlot.created_at.toISOString(),
    updatedAt: rawSlot.updated_at.toISOString(),
    calendarLinks: [],
  };
  const topic = meta?.topics.get(slotView.topicId);
  const pillar = topic ? meta?.pillars.get(topic.pillarId) : undefined;

  for (const conn of connections) {
    if (conn.provider === 'ical_inbound') continue;
    const existingEventId = linkByConn.get(conn.id);
    try {
      const accessToken = await ensureValidAccessToken(sql, conn, fetchFn);
      if (isRemoved) {
        if (existingEventId) {
          await deleteRemoteCalendarEvent({
            provider: conn.provider,
            accessToken,
            calendarId: conn.external_calendar_id,
            externalEventId: existingEventId,
            fetchFn,
          });
          await sql`delete from studio.calendar_event_links where schedule_id = ${scheduleId}::uuid and connection_id = ${conn.id}`;
        }
        continue;
      }
      const event = buildOutboundEvent(slotView, topic, pillar);
      const { externalEventId, etag } = await upsertRemoteCalendarEvent({
        provider: conn.provider,
        accessToken,
        calendarId: conn.external_calendar_id,
        existingEventId,
        event,
        fetchFn,
      });
      await sql`
        insert into studio.calendar_event_links (
          schedule_id, connection_id, external_event_id, external_etag,
          last_pushed_at, remote_proposed_at, sync_state, last_error
        ) values (
          ${scheduleId}::uuid, ${conn.id}, ${externalEventId}, ${etag},
          now(), null, 'synced', null
        )
        on conflict (schedule_id, connection_id) do update
        set external_event_id = excluded.external_event_id,
            external_etag = excluded.external_etag,
            last_pushed_at = now(),
            remote_proposed_at = null,
            sync_state = 'synced',
            last_error = null`;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 500) : 'Calendar sync failed.';
      logSwallowedError(err, 'pushing schedule slot to external calendar failed', { connectionId: conn.id, scheduleId });
      if (existingEventId) {
        await sql`
          update studio.calendar_event_links
          set sync_state = 'error', last_error = ${msg}
          where schedule_id = ${scheduleId}::uuid and connection_id = ${conn.id}`;
      }
    }
  }
}

export async function syncCalendarConnection(
  sql: Sql,
  connectionId: string,
  opts: { workspaceId?: string; fetchFn?: FetchLike; lookupFn?: DnsLookupFn; now?: Date } = {},
): Promise<SyncOutcome> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? new Date();
  const conn = await getConnectionRow(sql, connectionId, opts.workspaceId);
  if (!conn) throw Object.assign(new Error('Calendar connection not found.'), { statusCode: 404 });

  try {
    if (conn.provider === 'ical_inbound') {
      const { events, etag } = await fetchInboundIcalFeed(conn.external_calendar_id, {
        fetchFn,
        lookupFn: opts.lookupFn,
      });
      await sql.begin(async (tx) => {
        await tx`delete from studio.external_calendar_events where connection_id = ${conn.id}`;
        for (const ev of events) {
          await tx`
            insert into studio.external_calendar_events (
              workspace_id, connection_id, external_event_id, title,
              starts_at, ends_at, all_day, status, html_link, managed_by_studio, updated_at
            ) values (
              ${conn.workspace_id}, ${conn.id}, ${ev.uid}, ${ev.title},
              ${ev.startsAt}::timestamptz, ${ev.endsAt}::timestamptz, ${ev.allDay},
              ${ev.status}, ${ev.htmlLink}, false, now()
            )
            on conflict (connection_id, external_event_id) do update
            set title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
                all_day = excluded.all_day, status = excluded.status, html_link = excluded.html_link, updated_at = now()`;
        }
        await tx`
          update studio.calendar_connections
          set sync_cursor = ${etag}, last_synced_at = now(), last_error = null, updated_at = now()
          where id = ${conn.id}`;
      });
      return { connectionId: conn.id, pulledCount: events.length, pushedCount: 0, conflictsDetected: 0, error: null };
    }

    const accessToken = await ensureValidAccessToken(sql, conn, fetchFn);
    const config = getSchedulingConfig();
    const timeMin = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const timeMax = new Date(now.getTime() + 90 * 86_400_000).toISOString();

    let pulledCount = 0;
    let pushedCount = 0;
    let conflictsDetected = 0;

    // 1. Pull external events & detect two-way remote edits
    if (conn.sync_direction !== 'push_only') {
      const remoteEvents = await pullRemoteCalendarEvents({
        provider: conn.provider,
        accessToken,
        calendarId: conn.external_calendar_id,
        timeMin,
        timeMax,
        fetchFn,
      });
      pulledCount = remoteEvents.length;

      const links = await sql<{
        schedule_id: string;
        external_event_id: string;
        last_pushed_at: Date | null;
        estimated_publish_at: Date;
        status: string;
      }[]>`
        select l.schedule_id, l.external_event_id, l.last_pushed_at,
               s.estimated_publish_at, s.status
        from studio.calendar_event_links l
        join studio.publication_schedules s on s.id = l.schedule_id
        where l.connection_id = ${conn.id} and s.deleted_at is null`;
      const linkByExtId = new Map(links.map((l) => [l.external_event_id, l]));
      const linkBySchedId = new Map(links.map((l) => [l.schedule_id, l]));

      await sql.begin(async (tx) => {
        await tx`delete from studio.external_calendar_events where connection_id = ${conn.id}`;
        for (const ev of remoteEvents) {
          const link = linkByExtId.get(ev.externalEventId) ?? (ev.studioScheduleId ? linkBySchedId.get(ev.studioScheduleId) : undefined);
          const managed = Boolean(link);

          await tx`
            insert into studio.external_calendar_events (
              workspace_id, connection_id, external_event_id, title,
              starts_at, ends_at, all_day, status, html_link, managed_by_studio, updated_at
            ) values (
              ${conn.workspace_id}, ${conn.id}, ${ev.externalEventId}, ${ev.title},
              ${ev.startsAt}::timestamptz, ${ev.endsAt}::timestamptz, ${ev.allDay},
              ${ev.status}, ${ev.htmlLink}, ${managed}, now()
            )
            on conflict (connection_id, external_event_id) do update
            set title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
                all_day = excluded.all_day, status = excluded.status, html_link = excluded.html_link,
                managed_by_studio = excluded.managed_by_studio, updated_at = now()`;

          if (link && link.status !== 'published' && link.status !== 'cancelled') {
            const remoteStartMs = Date.parse(ev.startsAt);
            const studioStartMs = link.estimated_publish_at.getTime();
            const movedRemotely = Number.isFinite(remoteStartMs) && Math.abs(remoteStartMs - studioStartMs) >= 60_000;
            const remoteIsNewer = !link.last_pushed_at
              || !ev.updatedAt
              || Date.parse(ev.updatedAt) > link.last_pushed_at.getTime() + 5_000;

            if (movedRemotely && remoteIsNewer) {
              if (config.calendarConflictStrategy === 'calendar_wins') {
                await tx`
                  update studio.publication_schedules
                  set estimated_publish_at = ${ev.startsAt}::timestamptz, updated_at = now()
                  where id = ${link.schedule_id}::uuid`;
                await tx`
                  update studio.calendar_event_links
                  set external_etag = ${ev.etag}, last_remote_updated_at = ${ev.updatedAt ?? now.toISOString()}::timestamptz,
                      remote_proposed_at = null, sync_state = 'synced', last_error = null
                  where schedule_id = ${link.schedule_id}::uuid and connection_id = ${conn.id}`;
              } else if (config.calendarConflictStrategy === 'flag_conflict') {
                conflictsDetected += 1;
                await tx`
                  update studio.calendar_event_links
                  set external_etag = ${ev.etag}, last_remote_updated_at = ${ev.updatedAt ?? now.toISOString()}::timestamptz,
                      remote_proposed_at = ${ev.startsAt}::timestamptz, sync_state = 'conflict', last_error = null
                  where schedule_id = ${link.schedule_id}::uuid and connection_id = ${conn.id}`;
              } else {
                // studio_wins: queue push to restore Studio's scheduled time
                await tx`
                  update studio.calendar_event_links
                  set sync_state = 'pending_push', remote_proposed_at = null
                  where schedule_id = ${link.schedule_id}::uuid and connection_id = ${conn.id}`;
              }
            }
          }
        }
      });
    }

    // 2. Push unlinked or pending_push Studio schedule slots to this calendar
    if (conn.sync_direction !== 'pull_only') {
      const slots = await listSchedules(sql, { workspaceId: conn.workspace_id });
      const meta = await loadTopicMetaMap(sql, conn.workspace_id);
      for (const slot of slots) {
        const existingLink = slot.calendarLinks.find((l) => l.connectionId === conn.id);
        if (existingLink && existingLink.syncState === 'synced') continue;
        if (existingLink && existingLink.syncState === 'conflict') continue;
        const topic = meta.topics.get(slot.topicId);
        const pillar = topic ? meta.pillars.get(topic.pillarId) : undefined;
        const event = buildOutboundEvent(slot, topic, pillar);
        const { externalEventId, etag } = await upsertRemoteCalendarEvent({
          provider: conn.provider,
          accessToken,
          calendarId: conn.external_calendar_id,
          existingEventId: existingLink?.externalEventId ?? null,
          event,
          fetchFn,
        });
        await sql`
          insert into studio.calendar_event_links (
            schedule_id, connection_id, external_event_id, external_etag,
            last_pushed_at, remote_proposed_at, sync_state, last_error
          ) values (
            ${slot.id}::uuid, ${conn.id}, ${externalEventId}, ${etag},
            now(), null, 'synced', null
          )
          on conflict (schedule_id, connection_id) do update
          set external_event_id = excluded.external_event_id,
              external_etag = excluded.external_etag,
              last_pushed_at = now(),
              remote_proposed_at = null,
              sync_state = 'synced',
              last_error = null`;
        pushedCount += 1;
      }
    }

    await sql`
      update studio.calendar_connections
      set last_synced_at = now(), last_error = null, updated_at = now()
      where id = ${conn.id}`;

    return { connectionId: conn.id, pulledCount, pushedCount, conflictsDetected, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 500) : 'Calendar sync failed.';
    await sql`
      update studio.calendar_connections
      set last_error = ${msg}, updated_at = now()
      where id = ${conn.id}`.catch(() => undefined);
    return { connectionId: conn.id, pulledCount: 0, pushedCount: 0, conflictsDetected: 0, error: msg };
  }
}

export async function resolveCalendarConflict(
  sql: Sql,
  params: {
    workspaceId: string;
    scheduleId: string;
    userId: string;
    userLabel: string;
    resolution: 'keep_studio' | 'accept_calendar';
    fetchFn?: FetchLike;
  },
): Promise<{ resolved: boolean; estimatedPublishAt?: string }> {
  const links = await sql<{ connection_id: string; remote_proposed_at: Date | null }[]>`
    select l.connection_id, l.remote_proposed_at
    from studio.calendar_event_links l
    join studio.publication_schedules s on s.id = l.schedule_id
    where l.schedule_id = ${params.scheduleId}::uuid
      and s.workspace_id = ${params.workspaceId}
      and l.sync_state = 'conflict'`;
  if (links.length === 0) return { resolved: false };

  let nextIso: string | undefined;
  if (params.resolution === 'accept_calendar') {
    const proposed = links.find((l) => l.remote_proposed_at)?.remote_proposed_at;
    if (!proposed) return { resolved: false };
    nextIso = proposed.toISOString();
    await sql`
      update studio.publication_schedules
      set estimated_publish_at = ${nextIso}::timestamptz, updated_by = ${params.userId}::uuid, updated_at = now()
      where id = ${params.scheduleId}::uuid and workspace_id = ${params.workspaceId}`;
  }

  await sql`
    update studio.calendar_event_links
    set sync_state = 'synced', remote_proposed_at = null, last_error = null
    where schedule_id = ${params.scheduleId}::uuid`;

  await pushScheduleToConnectedCalendars(sql, params.workspaceId, params.scheduleId, { fetchFn: params.fetchFn });
  void recordAuditBestEffort({
    action: 'calendar.conflict_resolved',
    outcome: 'success',
    actor: { kind: 'user', userId: params.userId, displayName: params.userLabel, role: 'editor' },
    method: 'session',
    target: { type: 'schedule', id: params.scheduleId },
    details: { resolution: params.resolution, ...(nextIso ? { estimatedPublishAt: nextIso } : {}) },
  });
  return { resolved: true, ...(nextIso ? { estimatedPublishAt: nextIso } : {}) };
}

export function startCalendarSyncScheduler(sql: Sql): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    const intervalMins = getSchedulingConfig().twoWaySyncIntervalMinutes;
    if (intervalMins <= 0) return;
    running = true;
    try {
      const due = await sql.begin(async (tx) => {
        const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${CALENDAR_SYNC_LOCK}) as locked`;
        if (!locked) return [] as string[];
        const rows = await tx<{ id: string }[]>`
          select id from studio.calendar_connections
          where enabled = true
            and (last_synced_at is null or last_synced_at < now() - make_interval(mins => ${intervalMins}))
          order by last_synced_at asc nulls first
          limit 10`;
        return rows.map((r) => r.id);
      });
      for (const id of due) {
        const res = await syncCalendarConnection(sql, id);
        if (res.error) getLogger().warn({ connectionId: id, err: res.error }, 'periodic calendar sync reported error');
      }
    } catch (err) {
      logSwallowedError(err, 'periodic calendar sync tick failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
