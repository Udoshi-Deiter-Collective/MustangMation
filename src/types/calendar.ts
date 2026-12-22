import type { PublishPlatformId } from './admin';

export type CalendarProviderId = 'google' | 'outlook' | 'ical_inbound';
export type OAuthCalendarProviderId = 'google' | 'outlook';
export type CalendarSyncDirection = 'two_way' | 'push_only' | 'pull_only';
export type CalendarConflictStrategy = 'studio_wins' | 'calendar_wins' | 'flag_conflict';
export type OnTimeMode = 'minutes' | 'same_day';

export interface PreferredPublishWindow {
  id: string;
  label: string;
  /** 0 = Sunday .. 6 = Saturday */
  daysOfWeek: number[];
  /** 24-hour local HH:MM */
  startTime: string;
  /** 24-hour local HH:MM */
  endTime: string;
  /** Empty means applies to all platforms */
  platforms: PublishPlatformId[];
}

export interface BlackoutDateRule {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** Optional inclusive end date YYYY-MM-DD */
  endDate?: string;
  reason: string;
  mode: 'warn' | 'block';
}

export interface SchedulingConfig {
  defaultTimezone: string;
  onTimeMode: OnTimeMode;
  onTimeEarlyGraceMinutes: number;
  onTimeLateGraceMinutes: number;
  weeklyCadenceTarget: number;
  defaultReminderMinutes: number[];
  preferredWindows: PreferredPublishWindow[];
  blackoutDates: BlackoutDateRule[];
  autoPublishEnabled: boolean;
  outlookTenantId: string;
  icalFeedEnabled: boolean;
  twoWaySyncIntervalMinutes: number;
  calendarConflictStrategy: CalendarConflictStrategy;
}

export const DEFAULT_SCHEDULING_CONFIG: SchedulingConfig = {
  defaultTimezone: 'America/New_York',
  onTimeMode: 'minutes',
  onTimeEarlyGraceMinutes: 60,
  onTimeLateGraceMinutes: 30,
  weeklyCadenceTarget: 5,
  defaultReminderMinutes: [1440, 30],
  preferredWindows: [
    {
      id: 'win-weekday-lunch',
      label: 'Midday Drop',
      daysOfWeek: [1, 2, 3, 4, 5],
      startTime: '12:00',
      endTime: '13:00',
      platforms: [],
    },
    {
      id: 'win-evening-prime',
      label: 'Evening Prime',
      daysOfWeek: [1, 3, 5, 6],
      startTime: '17:30',
      endTime: '19:00',
      platforms: [],
    },
  ],
  blackoutDates: [],
  autoPublishEnabled: true,
  outlookTenantId: 'common',
  icalFeedEnabled: true,
  twoWaySyncIntervalMinutes: 15,
  calendarConflictStrategy: 'flag_conflict',
};

export interface CalendarProviderReadiness {
  google: boolean;
  outlook: boolean;
}

export type ScheduleStatus = 'scheduled' | 'publishing' | 'published' | 'blocked' | 'failed' | 'cancelled';
export type ActualPublishSource = 'receipt' | 'auto_publish' | 'manual' | 'mark_published';
export type SchedulePublishMode = 'default' | 'draft' | 'unlisted' | 'publish';

export interface CalendarEventLinkSummary {
  connectionId: string;
  connectionLabel: string;
  provider: CalendarProviderId;
  externalEventId: string;
  syncState: 'synced' | 'pending_push' | 'conflict' | 'error';
  lastPushedAt: string | null;
  remoteProposedAt: string | null;
  lastError: string | null;
}

export interface PublicationScheduleSlot {
  id: string;
  topicId: number;
  /** null = primary topic publication target; platform id = staggered per-platform slot */
  platformId: PublishPlatformId | null;
  estimatedPublishAt: string;
  actualPublishedAt: string | null;
  actualSource: ActualPublishSource | null;
  actualNote: string | null;
  status: ScheduleStatus;
  autoPublish: boolean;
  publishMode: SchedulePublishMode;
  autoPublishError: string | null;
  autoPublishAttemptedAt: string | null;
  receiptId: string | null;
  timezone: string;
  notes: string;
  reminderMinutes: number[];
  createdAt: string;
  updatedAt: string;
  calendarLinks: CalendarEventLinkSummary[];
}

export interface CalendarConnectionSummary {
  id: string;
  provider: CalendarProviderId;
  label: string;
  accountEmail: string | null;
  externalCalendarId: string;
  externalCalendarName: string | null;
  syncDirection: CalendarSyncDirection;
  color: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteCalendarOption {
  id: string;
  name: string;
  primary?: boolean;
  canEdit: boolean;
  color?: string;
}

export interface ExternalCalendarEvent {
  id: string;
  connectionId: string;
  provider: CalendarProviderId;
  connectionLabel: string;
  color: string;
  externalEventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  status: string;
  htmlLink: string | null;
  managedByStudio: boolean;
}

export interface CalendarFeedTokenSummary {
  id: string;
  name: string;
  prefix: string;
  includeCompleted: boolean;
  platforms: PublishPlatformId[] | null;
  createdAt: string;
  lastAccessedAt: string | null;
}

export interface CalendarFeedTokenCreated {
  feed: CalendarFeedTokenSummary;
  feedUrl: string;
  webcalUrl: string;
}

export type TimelinessClassification =
  | 'early'
  | 'on_time'
  | 'late'
  | 'overdue'
  | 'upcoming'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export interface EvaluatedScheduleSlot extends PublicationScheduleSlot {
  classification: TimelinessClassification;
  /** actual - estimated in minutes (negative = early, positive = late, null = not yet published) */
  varianceMinutes: number | null;
  topicCode: string;
  topicTitle: string;
  pillarId: number | null;
  pillarCode: string;
  pillarName: string;
}

export interface WeeklyCadencePoint {
  weekStart: string;
  label: string;
  planned: number;
  published: number;
  onTime: number;
  target: number;
}

export interface VarianceTrendPoint {
  scheduleId: string;
  date: string;
  label: string;
  topicCode: string;
  platform: string;
  varianceMinutes: number;
  classification: TimelinessClassification;
}

export interface PlatformTimelinessBreakdown {
  key: PublishPlatformId | 'topic';
  label: string;
  total: number;
  published: number;
  early: number;
  onTime: number;
  late: number;
  overdue: number;
  onTimeRatePct: number | null;
  avgVarianceMinutes: number | null;
}

export interface PillarTimelinessBreakdown {
  pillarId: number;
  pillarCode: string;
  pillarName: string;
  total: number;
  published: number;
  early: number;
  onTime: number;
  late: number;
  overdue: number;
  onTimeRatePct: number | null;
  avgVarianceMinutes: number | null;
}

export interface TimelinessReport {
  totalScheduled: number;
  totalPublished: number;
  earlyCount: number;
  onTimeCount: number;
  lateCount: number;
  overdueCount: number;
  upcomingCount: number;
  blockedCount: number;
  failedCount: number;
  /** (early + on_time) / totalPublished * 100 — met or beat the scheduled publication time */
  onTimeRatePct: number | null;
  /** Strictly within the configured grace band (excluding early) */
  strictOnTimeRatePct: number | null;
  avgVarianceMinutes: number | null;
  medianVarianceMinutes: number | null;
  avgLateMinutes: number | null;
  currentOnTimeStreak: number;
  longestOnTimeStreak: number;
  weeklyCadenceTarget: number;
  currentWeekPublished: number;
  currentWeekScheduled: number;
  weeklyCadenceTrend: WeeklyCadencePoint[];
  varianceTrend: VarianceTrendPoint[];
  byPlatform: PlatformTimelinessBreakdown[];
  byPillar: PillarTimelinessBreakdown[];
  evaluatedSlots: EvaluatedScheduleSlot[];
}

export interface AdminCalendarStatus {
  googleConfigured: boolean;
  outlookConfigured: boolean;
  googleRedirectUri: string;
  outlookRedirectUri: string;
  outlookTenantId: string;
  activeConnectionsCount: number;
  activeFeedTokensCount: number;
  scheduledAutoPublishCount: number;
  autoPublishEnabled: boolean;
}
