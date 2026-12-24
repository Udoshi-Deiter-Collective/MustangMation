import type { AdminSettings, PublishPlatformId } from '../types/admin';
import type {
  ActualPublishSource,
  AdminCalendarStatus,
  CalendarConnectionSummary,
  CalendarFeedTokenCreated,
  CalendarFeedTokenSummary,
  CalendarProviderReadiness,
  CalendarSyncDirection,
  ExternalCalendarEvent,
  OAuthCalendarProviderId,
  PublicationScheduleSlot,
  RemoteCalendarOption,
  SchedulePublishMode,
  ScheduleStatus,
  SchedulingConfig,
  TimelinessReport,
} from '../types/calendar';
import { studioRequest } from './studioRequest';

export async function saveSchedulingConfig(config: Partial<SchedulingConfig>): Promise<AdminSettings> {
  return studioRequest<AdminSettings>('/api/admin/scheduling', 'PUT', config);
}

export async function fetchAdminCalendarStatus(): Promise<AdminCalendarStatus> {
  return studioRequest<AdminCalendarStatus>('/api/admin/calendar/status');
}

export async function fetchScheduleSlots(params?: {
  from?: string;
  to?: string;
  topicId?: number;
  includeCancelled?: boolean;
}): Promise<{ slots: PublicationScheduleSlot[]; config: SchedulingConfig }> {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.topicId !== undefined) qs.set('topicId', String(params.topicId));
  if (params?.includeCancelled) qs.set('includeCancelled', 'true');
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return studioRequest<{ slots: PublicationScheduleSlot[]; config: SchedulingConfig }>(`/api/schedule${query}`);
}

export interface CreateScheduleInput {
  topicId: number;
  platformId?: PublishPlatformId | null;
  estimatedPublishAt: string;
  actualPublishedAt?: string | null;
  actualSource?: ActualPublishSource | null;
  actualNote?: string | null;
  autoPublish?: boolean;
  /** The person agreed that this posts by itself. The server refuses a new auto-publish slot without it. */
  confirmAutoPublish?: boolean;
  publishMode?: SchedulePublishMode;
  timezone?: string;
  notes?: string;
  reminderMinutes?: number[];
}

export async function createScheduleSlot(
  input: CreateScheduleInput,
): Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }> {
  return studioRequest<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>(
    '/api/schedule',
    'POST',
    input,
  );
}

export interface UpdateScheduleInput {
  estimatedPublishAt?: string;
  actualPublishedAt?: string | null;
  actualSource?: ActualPublishSource | null;
  actualNote?: string | null;
  status?: Exclude<ScheduleStatus, 'publishing' | 'blocked' | 'failed'>;
  autoPublish?: boolean;
  /** The person agreed that this posts by itself. The server refuses a new auto-publish slot without it. */
  confirmAutoPublish?: boolean;
  publishMode?: SchedulePublishMode;
  timezone?: string;
  notes?: string;
  reminderMinutes?: number[];
}

export async function updateScheduleSlot(
  scheduleId: string,
  patch: UpdateScheduleInput,
): Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }> {
  return studioRequest<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>(
    `/api/schedule/${encodeURIComponent(scheduleId)}`,
    'PATCH',
    patch,
  );
}

export async function deleteScheduleSlot(scheduleId: string): Promise<{ deleted: boolean }> {
  return studioRequest<{ deleted: boolean }>(`/api/schedule/${encodeURIComponent(scheduleId)}`, 'DELETE');
}

export async function markTopicSchedulePublished(
  topicId: number,
  publishedAt?: string,
): Promise<{ updatedIds: string[] }> {
  return studioRequest<{ updatedIds: string[] }>('/api/schedule/mark-published', 'POST', {
    topicId,
    ...(publishedAt ? { publishedAt } : {}),
  });
}

export async function fetchTimelinessAnalytics(params?: {
  from?: string;
  to?: string;
  platform?: PublishPlatformId | 'topic' | 'all';
  pillarId?: number;
}): Promise<{ report: TimelinessReport; config: SchedulingConfig }> {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.platform && params.platform !== 'all') qs.set('platform', params.platform);
  if (params?.pillarId !== undefined) qs.set('pillarId', String(params.pillarId));
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return studioRequest<{ report: TimelinessReport; config: SchedulingConfig }>(`/api/schedule/analytics${query}`);
}

export async function fetchCalendarConnections(): Promise<{
  connections: CalendarConnectionSummary[];
  providerReadiness: CalendarProviderReadiness;
}> {
  return studioRequest<{
    connections: CalendarConnectionSummary[];
    providerReadiness: CalendarProviderReadiness;
  }>('/api/calendar/connections');
}

export async function addInboundIcalConnection(input: {
  label: string;
  feedUrl: string;
  color?: string;
}): Promise<{
  connection: CalendarConnectionSummary;
  sync: { pulledCount: number; error: string | null };
}> {
  return studioRequest('/api/calendar/connections/ical', 'POST', input);
}

export async function updateCalendarConnection(
  connectionId: string,
  patch: {
    label?: string;
    externalCalendarId?: string;
    externalCalendarName?: string | null;
    syncDirection?: CalendarSyncDirection;
    color?: string;
    enabled?: boolean;
  },
): Promise<{ connection: CalendarConnectionSummary }> {
  return studioRequest(`/api/calendar/connections/${encodeURIComponent(connectionId)}`, 'PATCH', patch);
}

export async function disconnectCalendar(connectionId: string): Promise<{ deleted: boolean }> {
  return studioRequest(`/api/calendar/connections/${encodeURIComponent(connectionId)}`, 'DELETE');
}

export async function listConnectionRemoteCalendars(
  connectionId: string,
): Promise<{ calendars: RemoteCalendarOption[] }> {
  return studioRequest(`/api/calendar/connections/${encodeURIComponent(connectionId)}/calendars`);
}

export async function triggerCalendarSync(
  connectionId: string,
): Promise<{
  sync: { connectionId: string; pulledCount: number; pushedCount: number; conflictsDetected: number; error: string | null };
}> {
  return studioRequest(`/api/calendar/connections/${encodeURIComponent(connectionId)}/sync`, 'POST');
}

export async function resolveCalendarConflictApi(
  scheduleId: string,
  resolution: 'keep_studio' | 'accept_calendar',
): Promise<{ resolved: boolean; slot: PublicationScheduleSlot | null }> {
  return studioRequest(`/api/calendar/conflicts/${encodeURIComponent(scheduleId)}/resolve`, 'POST', { resolution });
}

export async function fetchExternalCalendarEvents(params?: {
  from?: string;
  to?: string;
}): Promise<{ events: ExternalCalendarEvent[] }> {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return studioRequest<{ events: ExternalCalendarEvent[] }>(`/api/calendar/events${query}`);
}

export async function fetchCalendarFeeds(): Promise<{
  feeds: CalendarFeedTokenSummary[];
  icalFeedEnabled: boolean;
}> {
  return studioRequest('/api/calendar/feeds');
}

export async function createCalendarFeed(input?: {
  name?: string;
  includeCompleted?: boolean;
  platforms?: PublishPlatformId[] | null;
}): Promise<CalendarFeedTokenCreated> {
  return studioRequest('/api/calendar/feeds', 'POST', input ?? {});
}

export async function revokeCalendarFeed(feedId: string): Promise<{ revoked: boolean }> {
  return studioRequest(`/api/calendar/feeds/${encodeURIComponent(feedId)}`, 'DELETE');
}

export function calendarOAuthStartUrl(provider: OAuthCalendarProviderId, returnTo: 'calendar' | 'admin' = 'calendar'): string {
  return `/api/calendar/oauth/${provider}/start?returnTo=${returnTo}`;
}

export function scheduleExportIcsUrl(): string {
  return '/api/schedule/export.ics';
}
