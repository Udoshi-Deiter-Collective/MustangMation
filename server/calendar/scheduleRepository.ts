import { randomBytes } from 'node:crypto';
import type { PublishPlatformId } from '../../src/types/admin';
import type {
  ActualPublishSource,
  CalendarConnectionSummary,
  CalendarEventLinkSummary,
  CalendarFeedTokenSummary,
  CalendarProviderId,
  CalendarSyncDirection,
  ExternalCalendarEvent,
  PublicationScheduleSlot,
  SchedulePublishMode,
  ScheduleStatus,
} from '../../src/types/calendar';
import type { PublishReceipt } from '../../src/types/pipeline';
import { currentSettingsKey, decryptCredential, encryptCredential } from '../adminSettings';
import { hashToken } from '../auth/tokens';
import type { Sql } from '../db/pool';
import { workspaceId as currentWorkspaceId } from '../db/workspaceScope';

export interface ScheduleRow {
  id: string;
  workspace_id: string;
  topic_id: number;
  platform_id: PublishPlatformId | null;
  estimated_publish_at: Date;
  actual_published_at: Date | null;
  actual_source: ActualPublishSource | null;
  actual_note: string | null;
  status: ScheduleStatus;
  auto_publish: boolean;
  publish_mode: SchedulePublishMode;
  auto_publish_error: string | null;
  auto_publish_attempted_at: Date | null;
  receipt_id: string | null;
  timezone: string;
  notes: string;
  reminder_minutes: number[];
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface ConnectionRow {
  id: string;
  workspace_id: string;
  user_id: string;
  provider: CalendarProviderId;
  label: string;
  account_email: string | null;
  external_calendar_id: string;
  external_calendar_name: string | null;
  sync_direction: CalendarSyncDirection;
  color: string;
  enabled: boolean;
  access_token_ciphertext: string | null;
  refresh_token_ciphertext: string | null;
  token_expires_at: Date | null;
  sync_cursor: string | null;
  last_synced_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

interface EventLinkJoinedRow {
  schedule_id: string;
  connection_id: string;
  connection_label: string;
  provider: CalendarProviderId;
  external_event_id: string;
  sync_state: 'synced' | 'pending_push' | 'conflict' | 'error';
  last_pushed_at: Date | null;
  remote_proposed_at: Date | null;
  last_error: string | null;
}

function toIso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

export function mapScheduleRow(
  row: ScheduleRow,
  links: CalendarEventLinkSummary[] = [],
): PublicationScheduleSlot {
  return {
    id: row.id,
    topicId: row.topic_id,
    platformId: row.platform_id,
    estimatedPublishAt: toIso(row.estimated_publish_at)!,
    actualPublishedAt: toIso(row.actual_published_at),
    actualSource: row.actual_source,
    actualNote: row.actual_note,
    status: row.status,
    autoPublish: row.auto_publish,
    publishMode: row.publish_mode,
    autoPublishError: row.auto_publish_error,
    autoPublishAttemptedAt: toIso(row.auto_publish_attempted_at),
    receiptId: row.receipt_id,
    timezone: row.timezone,
    notes: row.notes,
    reminderMinutes: Array.isArray(row.reminder_minutes) ? row.reminder_minutes : [],
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
    calendarLinks: links,
  };
}

export function mapConnectionRow(row: ConnectionRow): CalendarConnectionSummary {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    accountEmail: row.account_email,
    externalCalendarId: row.external_calendar_id,
    externalCalendarName: row.external_calendar_name,
    syncDirection: row.sync_direction,
    color: row.color,
    enabled: row.enabled,
    lastSyncedAt: toIso(row.last_synced_at),
    lastError: row.last_error,
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

export function encryptCalendarToken(connectionId: string, field: 'access' | 'refresh', value: string): string {
  return encryptCredential(`cal:${connectionId}:${field}`, value, currentSettingsKey());
}

export function decryptCalendarToken(connectionId: string, field: 'access' | 'refresh', ciphertext: string): string {
  return decryptCredential(`cal:${connectionId}:${field}`, ciphertext, currentSettingsKey());
}

async function loadLinksForSchedules(
  sql: Sql,
  scheduleIds: string[],
): Promise<Map<string, CalendarEventLinkSummary[]>> {
  const map = new Map<string, CalendarEventLinkSummary[]>();
  if (scheduleIds.length === 0) return map;
  const rows = await sql<EventLinkJoinedRow[]>`
    select l.schedule_id, l.connection_id, c.label as connection_label, c.provider,
           l.external_event_id, l.sync_state, l.last_pushed_at, l.remote_proposed_at, l.last_error
    from studio.calendar_event_links l
    join studio.calendar_connections c on c.id = l.connection_id
    where l.schedule_id = any(${scheduleIds}::uuid[])`;
  for (const r of rows) {
    const arr = map.get(r.schedule_id) ?? [];
    arr.push({
      connectionId: r.connection_id,
      connectionLabel: r.connection_label,
      provider: r.provider,
      externalEventId: r.external_event_id,
      syncState: r.sync_state,
      lastPushedAt: toIso(r.last_pushed_at),
      remoteProposedAt: toIso(r.remote_proposed_at),
      lastError: r.last_error,
    });
    map.set(r.schedule_id, arr);
  }
  return map;
}

export async function listSchedules(
  sql: Sql,
  opts: { workspaceId?: string; from?: string; to?: string; topicId?: number; includeCancelled?: boolean } = {},
): Promise<PublicationScheduleSlot[]> {
  const wsId = opts.workspaceId ?? currentWorkspaceId();
  const rows = await sql<ScheduleRow[]>`
    select * from studio.publication_schedules
    where workspace_id = ${wsId}
      and deleted_at is null
      ${opts.includeCancelled ? sql`` : sql`and status <> 'cancelled'`}
      ${opts.topicId !== undefined ? sql`and topic_id = ${opts.topicId}` : sql``}
      ${opts.from ? sql`and estimated_publish_at >= ${opts.from}::timestamptz` : sql``}
      ${opts.to ? sql`and estimated_publish_at <= ${opts.to}::timestamptz` : sql``}
    order by estimated_publish_at asc, created_at asc`;
  const linksMap = await loadLinksForSchedules(sql, rows.map((r) => r.id));
  return rows.map((r) => mapScheduleRow(r, linksMap.get(r.id) ?? []));
}

export async function getScheduleById(
  sql: Sql,
  scheduleId: string,
  wsId: string = currentWorkspaceId(),
): Promise<PublicationScheduleSlot | null> {
  const [row] = await sql<ScheduleRow[]>`
    select * from studio.publication_schedules
    where id = ${scheduleId}::uuid and workspace_id = ${wsId} and deleted_at is null`;
  if (!row) return null;
  const linksMap = await loadLinksForSchedules(sql, [row.id]);
  return mapScheduleRow(row, linksMap.get(row.id) ?? []);
}

export async function createOrUpsertSchedule(
  sql: Sql,
  input: {
    workspaceId?: string;
    userId: string;
    topicId: number;
    platformId: PublishPlatformId | null;
    estimatedPublishAt: string;
    actualPublishedAt?: string | null;
    actualSource?: ActualPublishSource | null;
    actualNote?: string | null;
    autoPublish?: boolean;
    publishMode?: SchedulePublishMode;
    timezone: string;
    notes?: string;
    reminderMinutes?: number[];
  },
): Promise<PublicationScheduleSlot> {
  const wsId = input.workspaceId ?? currentWorkspaceId();
  const status: ScheduleStatus = input.actualPublishedAt ? 'published' : 'scheduled';
  const actualSource: ActualPublishSource | null = input.actualPublishedAt ? (input.actualSource ?? 'manual') : null;
  const reminders = input.reminderMinutes ?? [1440, 30];

  // Check if an active slot already exists for this (workspace, topic, platform) — update in place if so
  const existing = input.platformId === null
    ? await sql<ScheduleRow[]>`
        select * from studio.publication_schedules
        where workspace_id = ${wsId} and topic_id = ${input.topicId}
          and platform_id is null and deleted_at is null and status <> 'cancelled'
        limit 1`
    : await sql<ScheduleRow[]>`
        select * from studio.publication_schedules
        where workspace_id = ${wsId} and topic_id = ${input.topicId}
          and platform_id = ${input.platformId} and deleted_at is null and status <> 'cancelled'
        limit 1`;

  if (existing[0]) {
    const [updated] = await sql<ScheduleRow[]>`
      update studio.publication_schedules
      set estimated_publish_at = ${input.estimatedPublishAt}::timestamptz,
          actual_published_at = ${input.actualPublishedAt ?? existing[0].actual_published_at},
          actual_source = ${input.actualPublishedAt !== undefined ? actualSource : existing[0].actual_source},
          actual_note = ${input.actualNote !== undefined ? input.actualNote : existing[0].actual_note},
          status = ${input.actualPublishedAt ? 'published' : (existing[0].status === 'blocked' || existing[0].status === 'failed' ? 'scheduled' : existing[0].status)},
          auto_publish = ${input.autoPublish ?? existing[0].auto_publish},
          publish_mode = ${input.publishMode ?? existing[0].publish_mode},
          auto_publish_error = ${input.actualPublishedAt ? null : (existing[0].status === 'blocked' || existing[0].status === 'failed' ? null : existing[0].auto_publish_error)},
          timezone = ${input.timezone},
          notes = ${input.notes ?? existing[0].notes},
          reminder_minutes = ${reminders}::integer[],
          updated_by = ${input.userId}::uuid,
          updated_at = now()
      where id = ${existing[0].id}
      returning *`;
    const linksMap = await loadLinksForSchedules(sql, [updated.id]);
    return mapScheduleRow(updated, linksMap.get(updated.id) ?? []);
  }

  const [created] = await sql<ScheduleRow[]>`
    insert into studio.publication_schedules (
      workspace_id, topic_id, platform_id, estimated_publish_at,
      actual_published_at, actual_source, actual_note, status,
      auto_publish, publish_mode, timezone, notes, reminder_minutes,
      created_by, updated_by
    ) values (
      ${wsId}, ${input.topicId}, ${input.platformId}, ${input.estimatedPublishAt}::timestamptz,
      ${input.actualPublishedAt ?? null}, ${actualSource}, ${input.actualNote ?? null}, ${status},
      ${input.autoPublish ?? false}, ${input.publishMode ?? 'default'}, ${input.timezone},
      ${input.notes ?? ''}, ${reminders}::integer[],
      ${input.userId}::uuid, ${input.userId}::uuid
    )
    returning *`;
  return mapScheduleRow(created, []);
}

export async function updateSchedule(
  sql: Sql,
  scheduleId: string,
  patch: {
    workspaceId?: string;
    userId: string;
    estimatedPublishAt?: string;
    actualPublishedAt?: string | null;
    actualSource?: ActualPublishSource | null;
    actualNote?: string | null;
    status?: ScheduleStatus;
    autoPublish?: boolean;
    publishMode?: SchedulePublishMode;
    timezone?: string;
    notes?: string;
    reminderMinutes?: number[];
  },
): Promise<PublicationScheduleSlot | null> {
  const wsId = patch.workspaceId ?? currentWorkspaceId();
  const [existing] = await sql<ScheduleRow[]>`
    select * from studio.publication_schedules
    where id = ${scheduleId}::uuid and workspace_id = ${wsId} and deleted_at is null`;
  if (!existing) return null;

  const nextActual = patch.actualPublishedAt !== undefined ? patch.actualPublishedAt : toIso(existing.actual_published_at);
  let nextStatus = patch.status ?? existing.status;
  let nextSource = patch.actualSource !== undefined ? patch.actualSource : existing.actual_source;
  let nextAutoError = existing.auto_publish_error;

  if (patch.actualPublishedAt !== undefined) {
    if (patch.actualPublishedAt) {
      nextStatus = 'published';
      nextSource = patch.actualSource ?? 'manual';
      nextAutoError = null;
    } else if (nextStatus === 'published') {
      nextStatus = 'scheduled';
      nextSource = null;
    }
  } else if (patch.estimatedPublishAt && (existing.status === 'blocked' || existing.status === 'failed')) {
    // Rescheduling a blocked/failed slot resets it to scheduled so it can be retried cleanly.
    nextStatus = 'scheduled';
    nextAutoError = null;
  }

  const [updated] = await sql<ScheduleRow[]>`
    update studio.publication_schedules
    set estimated_publish_at = ${patch.estimatedPublishAt ?? toIso(existing.estimated_publish_at)!}::timestamptz,
        actual_published_at = ${nextActual},
        actual_source = ${nextSource},
        actual_note = ${patch.actualNote !== undefined ? patch.actualNote : existing.actual_note},
        status = ${nextStatus},
        auto_publish = ${patch.autoPublish ?? existing.auto_publish},
        publish_mode = ${patch.publishMode ?? existing.publish_mode},
        auto_publish_error = ${nextAutoError},
        timezone = ${patch.timezone ?? existing.timezone},
        notes = ${patch.notes ?? existing.notes},
        reminder_minutes = ${(patch.reminderMinutes ?? existing.reminder_minutes)}::integer[],
        updated_by = ${patch.userId}::uuid,
        updated_at = now()
    where id = ${existing.id}
    returning *`;

  const linksMap = await loadLinksForSchedules(sql, [updated.id]);
  return mapScheduleRow(updated, linksMap.get(updated.id) ?? []);
}

export async function softDeleteSchedule(
  sql: Sql,
  scheduleId: string,
  userId: string,
  wsId: string = currentWorkspaceId(),
): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    update studio.publication_schedules
    set status = 'cancelled', deleted_at = now(), updated_by = ${userId}::uuid, updated_at = now()
    where id = ${scheduleId}::uuid and workspace_id = ${wsId} and deleted_at is null
    returning id`;
  return rows.length > 0;
}

/**
 * Automatically captures actual publication timestamps on matching schedule slots whenever Stage 5,
 * Catalogue Quick Publish, or Mark Published records a publication.
 */
export async function recordActualPublishForTopic(
  sql: Sql,
  params: {
    workspaceId?: string;
    topicId: number;
    receipts: PublishReceipt[];
    source: ActualPublishSource;
    publishedAt?: string;
  },
): Promise<string[]> {
  const wsId = params.workspaceId ?? currentWorkspaceId();
  const updatedIds: string[] = [];

  if (params.receipts.length > 0) {
    for (const receipt of params.receipts) {
      if (receipt.status === 'failed') continue;
      const actualAt = receipt.publishedAt || params.publishedAt || new Date().toISOString();
      // First look for a platform-specific slot
      const platRows = await sql<{ id: string }[]>`
        update studio.publication_schedules
        set status = 'published',
            actual_published_at = coalesce(actual_published_at, ${actualAt}::timestamptz),
            actual_source = coalesce(actual_source, ${params.source}),
            receipt_id = coalesce(receipt_id, ${receipt.id}),
            auto_publish_error = null,
            updated_at = now()
        where workspace_id = ${wsId} and topic_id = ${params.topicId}
          and platform_id = ${receipt.platformId}
          and deleted_at is null and status <> 'cancelled'
        returning id`;
      for (const r of platRows) updatedIds.push(r.id);

      // Also update primary topic target if it has no actual_published_at yet
      const topicRows = await sql<{ id: string }[]>`
        update studio.publication_schedules
        set status = 'published',
            actual_published_at = coalesce(actual_published_at, ${actualAt}::timestamptz),
            actual_source = coalesce(actual_source, ${params.source}),
            receipt_id = coalesce(receipt_id, ${receipt.id}),
            auto_publish_error = null,
            updated_at = now()
        where workspace_id = ${wsId} and topic_id = ${params.topicId}
          and platform_id is null
          and deleted_at is null and status <> 'cancelled'
          and actual_published_at is null
        returning id`;
      for (const r of topicRows) updatedIds.push(r.id);
    }
  } else {
    const actualAt = params.publishedAt || new Date().toISOString();
    const topicRows = await sql<{ id: string }[]>`
      update studio.publication_schedules
      set status = 'published',
          actual_published_at = coalesce(actual_published_at, ${actualAt}::timestamptz),
          actual_source = coalesce(actual_source, ${params.source}),
          auto_publish_error = null,
          updated_at = now()
      where workspace_id = ${wsId} and topic_id = ${params.topicId}
        and platform_id is null
        and deleted_at is null and status <> 'cancelled'
        and actual_published_at is null
      returning id`;
    for (const r of topicRows) updatedIds.push(r.id);
  }

  return Array.from(new Set(updatedIds));
}

// ── Calendar Connections ─────────────────────────────────

export async function listConnections(
  sql: Sql,
  wsId: string = currentWorkspaceId(),
): Promise<CalendarConnectionSummary[]> {
  const rows = await sql<ConnectionRow[]>`
    select * from studio.calendar_connections
    where workspace_id = ${wsId}
    order by created_at asc`;
  return rows.map(mapConnectionRow);
}

export async function getConnectionRow(
  sql: Sql,
  connectionId: string,
  wsId?: string,
): Promise<ConnectionRow | null> {
  const rows = wsId
    ? await sql<ConnectionRow[]>`select * from studio.calendar_connections where id = ${connectionId}::uuid and workspace_id = ${wsId}`
    : await sql<ConnectionRow[]>`select * from studio.calendar_connections where id = ${connectionId}::uuid`;
  return rows[0] ?? null;
}

export async function upsertOAuthConnection(
  sql: Sql,
  input: {
    workspaceId: string;
    userId: string;
    provider: 'google' | 'outlook';
    label: string;
    accountEmail: string | null;
    accessToken: string;
    refreshToken: string | null;
    tokenExpiresAt: Date;
    color?: string;
  },
): Promise<ConnectionRow> {
  // Reuse existing connection for the same workspace + provider + email if present
  const existing = input.accountEmail
    ? await sql<ConnectionRow[]>`
        select * from studio.calendar_connections
        where workspace_id = ${input.workspaceId} and provider = ${input.provider} and account_email = ${input.accountEmail}
        limit 1`
    : [];

  if (existing[0]) {
    const id = existing[0].id;
    const accessCipher = encryptCalendarToken(id, 'access', input.accessToken);
    const refreshCipher = input.refreshToken
      ? encryptCalendarToken(id, 'refresh', input.refreshToken)
      : existing[0].refresh_token_ciphertext;
    const [updated] = await sql<ConnectionRow[]>`
      update studio.calendar_connections
      set access_token_ciphertext = ${accessCipher},
          refresh_token_ciphertext = ${refreshCipher},
          token_expires_at = ${input.tokenExpiresAt},
          enabled = true,
          last_error = null,
          updated_at = now()
      where id = ${id}
      returning *`;
    return updated;
  }

  const defaultColor = input.provider === 'google' ? '#1D4ED8' : '#0E7490';
  const [placeholder] = await sql<ConnectionRow[]>`
    insert into studio.calendar_connections (
      workspace_id, user_id, provider, label, account_email,
      external_calendar_id, sync_direction, color, enabled, token_expires_at
    ) values (
      ${input.workspaceId}, ${input.userId}::uuid, ${input.provider}, ${input.label}, ${input.accountEmail},
      'primary', 'two_way', ${input.color ?? defaultColor}, true, ${input.tokenExpiresAt}
    )
    returning *`;

  const accessCipher = encryptCalendarToken(placeholder.id, 'access', input.accessToken);
  const refreshCipher = input.refreshToken ? encryptCalendarToken(placeholder.id, 'refresh', input.refreshToken) : null;
  const [finalRow] = await sql<ConnectionRow[]>`
    update studio.calendar_connections
    set access_token_ciphertext = ${accessCipher},
        refresh_token_ciphertext = ${refreshCipher},
        updated_at = now()
    where id = ${placeholder.id}
    returning *`;
  return finalRow;
}

export async function createInboundIcalConnection(
  sql: Sql,
  input: {
    workspaceId?: string;
    userId: string;
    label: string;
    feedUrl: string;
    color?: string;
  },
): Promise<ConnectionRow> {
  const wsId = input.workspaceId ?? currentWorkspaceId();
  const [row] = await sql<ConnectionRow[]>`
    insert into studio.calendar_connections (
      workspace_id, user_id, provider, label, account_email,
      external_calendar_id, external_calendar_name, sync_direction, color, enabled
    ) values (
      ${wsId}, ${input.userId}::uuid, 'ical_inbound', ${input.label}, null,
      ${input.feedUrl}, ${input.label}, 'pull_only', ${input.color ?? '#6B645E'}, true
    )
    returning *`;
  return row;
}

export async function updateConnection(
  sql: Sql,
  connectionId: string,
  patch: {
    workspaceId?: string;
    label?: string;
    externalCalendarId?: string;
    externalCalendarName?: string | null;
    syncDirection?: CalendarSyncDirection;
    color?: string;
    enabled?: boolean;
  },
): Promise<CalendarConnectionSummary | null> {
  const wsId = patch.workspaceId ?? currentWorkspaceId();
  const existing = await getConnectionRow(sql, connectionId, wsId);
  if (!existing) return null;
  const nextDirection = existing.provider === 'ical_inbound' ? 'pull_only' : (patch.syncDirection ?? existing.sync_direction);
  const [updated] = await sql<ConnectionRow[]>`
    update studio.calendar_connections
    set label = ${patch.label ?? existing.label},
        external_calendar_id = ${existing.provider === 'ical_inbound' ? existing.external_calendar_id : (patch.externalCalendarId ?? existing.external_calendar_id)},
        external_calendar_name = ${patch.externalCalendarName !== undefined ? patch.externalCalendarName : existing.external_calendar_name},
        sync_direction = ${nextDirection},
        color = ${patch.color ?? existing.color},
        enabled = ${patch.enabled ?? existing.enabled},
        updated_at = now()
    where id = ${existing.id}
    returning *`;
  return mapConnectionRow(updated);
}

export async function deleteConnection(
  sql: Sql,
  connectionId: string,
  wsId: string = currentWorkspaceId(),
): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    delete from studio.calendar_connections
    where id = ${connectionId}::uuid and workspace_id = ${wsId}
    returning id`;
  return rows.length > 0;
}

// ── External Overlay Events ──────────────────────────────

export async function listExternalEvents(
  sql: Sql,
  opts: { workspaceId?: string; from?: string; to?: string; includeManaged?: boolean } = {},
): Promise<ExternalCalendarEvent[]> {
  const wsId = opts.workspaceId ?? currentWorkspaceId();
  const rows = await sql<{
    id: string;
    connection_id: string;
    provider: CalendarProviderId;
    connection_label: string;
    color: string;
    external_event_id: string;
    title: string;
    starts_at: Date;
    ends_at: Date;
    all_day: boolean;
    status: string;
    html_link: string | null;
    managed_by_studio: boolean;
  }[]>`
    select e.id, e.connection_id, c.provider, c.label as connection_label, c.color,
           e.external_event_id, e.title, e.starts_at, e.ends_at, e.all_day, e.status,
           e.html_link, e.managed_by_studio
    from studio.external_calendar_events e
    join studio.calendar_connections c on c.id = e.connection_id
    where e.workspace_id = ${wsId}
      and c.enabled = true
      ${opts.includeManaged ? sql`` : sql`and e.managed_by_studio = false`}
      ${opts.from ? sql`and e.ends_at >= ${opts.from}::timestamptz` : sql``}
      ${opts.to ? sql`and e.starts_at <= ${opts.to}::timestamptz` : sql``}
    order by e.starts_at asc`;
  return rows.map((r) => ({
    id: r.id,
    connectionId: r.connection_id,
    provider: r.provider,
    connectionLabel: r.connection_label,
    color: r.color,
    externalEventId: r.external_event_id,
    title: r.title,
    startsAt: toIso(r.starts_at)!,
    endsAt: toIso(r.ends_at)!,
    allDay: r.all_day,
    status: r.status,
    htmlLink: r.html_link,
    managedByStudio: r.managed_by_studio,
  }));
}

// ── Outbound iCal Feed Tokens ────────────────────────────

export async function listFeedTokens(
  sql: Sql,
  wsId: string = currentWorkspaceId(),
): Promise<CalendarFeedTokenSummary[]> {
  const rows = await sql<{
    id: string;
    name: string;
    prefix: string;
    include_completed: boolean;
    platforms: PublishPlatformId[] | null;
    created_at: Date;
    last_accessed_at: Date | null;
  }[]>`
    select id, name, prefix, include_completed, platforms, created_at, last_accessed_at
    from studio.calendar_feed_tokens
    where workspace_id = ${wsId} and revoked_at is null
    order by created_at desc`;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    includeCompleted: r.include_completed,
    platforms: r.platforms,
    createdAt: toIso(r.created_at)!,
    lastAccessedAt: toIso(r.last_accessed_at),
  }));
}

export async function createFeedToken(
  sql: Sql,
  input: {
    workspaceId?: string;
    userId: string;
    name: string;
    includeCompleted?: boolean;
    platforms?: PublishPlatformId[] | null;
  },
): Promise<{ feed: CalendarFeedTokenSummary; rawToken: string }> {
  const wsId = input.workspaceId ?? currentWorkspaceId();
  const secretPart = randomBytes(24).toString('base64url');
  const rawToken = `mmcal_${secretPart}`;
  const prefix = rawToken.slice(0, 12); // mmcal_ + 6 chars
  const tokenHash = hashToken(rawToken);
  const platformsJson = input.platforms && input.platforms.length > 0 ? input.platforms : null;

  const [row] = await sql<{
    id: string;
    name: string;
    prefix: string;
    include_completed: boolean;
    platforms: PublishPlatformId[] | null;
    created_at: Date;
    last_accessed_at: Date | null;
  }[]>`
    insert into studio.calendar_feed_tokens (
      workspace_id, user_id, name, prefix, token_hash, include_completed, platforms
    ) values (
      ${wsId}, ${input.userId}::uuid, ${input.name}, ${prefix}, ${tokenHash},
      ${input.includeCompleted ?? true}, ${platformsJson ? sql.json(platformsJson) : null}
    )
    returning id, name, prefix, include_completed, platforms, created_at, last_accessed_at`;

  return {
    rawToken,
    feed: {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      includeCompleted: row.include_completed,
      platforms: row.platforms,
      createdAt: toIso(row.created_at)!,
      lastAccessedAt: toIso(row.last_accessed_at),
    },
  };
}

export async function revokeFeedToken(
  sql: Sql,
  feedId: string,
  wsId: string = currentWorkspaceId(),
): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    update studio.calendar_feed_tokens
    set revoked_at = now()
    where id = ${feedId}::uuid and workspace_id = ${wsId} and revoked_at is null
    returning id`;
  return rows.length > 0;
}

export async function resolveFeedToken(
  sql: Sql,
  rawToken: string,
): Promise<{
  id: string;
  workspaceId: string;
  name: string;
  includeCompleted: boolean;
  platforms: PublishPlatformId[] | null;
} | null> {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 128) return null;
  const tokenHash = hashToken(rawToken);
  const [row] = await sql<{
    id: string;
    workspace_id: string;
    name: string;
    include_completed: boolean;
    platforms: PublishPlatformId[] | null;
  }[]>`
    update studio.calendar_feed_tokens
    set last_accessed_at = now()
    where token_hash = ${tokenHash} and revoked_at is null
    returning id, workspace_id, name, include_completed, platforms`;
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    includeCompleted: row.include_completed,
    platforms: row.platforms,
  };
}
