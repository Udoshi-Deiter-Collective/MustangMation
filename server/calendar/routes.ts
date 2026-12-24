import { timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { PublishPlatformId } from '../../src/types/admin';
import type { AdminCalendarStatus, OAuthCalendarProviderId } from '../../src/types/calendar';
import type { ContentPillar, TopicItem } from '../../src/types/pipeline';
import { computeTimelinessReport, findBlackoutMatch, isValidTimeZone } from '../../src/utils/timelinessMetrics';
import { getAdminSettings, getSchedulingConfig, updateSchedulingSettings } from '../adminSettings';
import { platformReadinessFor } from '../userZernio';
import { principalToActor, recordAuditBestEffort } from '../auth/audit';
import { limiterClientKey } from '../auth/clientKey';
import { requireUserPrincipal } from '../auth/context';
import { createLoginLimiter } from '../auth/loginLimiter';
import { newOidcState, newPkcePair } from '../auth/oidc';
import { hashToken } from '../auth/tokens';
import type { Sql } from '../db/pool';
import { workspaceId as currentWorkspaceId } from '../db/workspaceScope';
import { getLogger, logSwallowedError } from '../logger';
import { getCorrelationId } from '../requestContext';
import { fetchInboundIcalFeed, serializeScheduleIcs } from './ical';
import {
  buildCalendarAuthorizationUrl,
  calendarOAuthRedirectUri,
  exchangeCalendarOAuthCode,
  resolveStudioOrigin,
} from './providers';
import {
  createFeedToken,
  createInboundIcalConnection,
  createOrUpsertSchedule,
  deleteConnection,
  getScheduleById,
  listConnections,
  listExternalEvents,
  listFeedTokens,
  listSchedules,
  recordActualPublishForTopic,
  resolveFeedToken,
  revokeFeedToken,
  softDeleteSchedule,
  updateConnection,
  updateSchedule,
  upsertOAuthConnection,
} from './scheduleRepository';
import {
  listCalendarsForConnection,
  pushScheduleToConnectedCalendars,
  resolveCalendarConflict,
  syncCalendarConnection,
} from './syncService';

const CAL_OAUTH_STATE_COOKIE = 'mm_cal_oauth_state';
const CAL_OAUTH_COOKIE_PATH = '/api/calendar/oauth';
const HANDSHAKE_TTL_MS = 10 * 60 * 1000;
const oauthStartLimiter = createLoginLimiter({ perClient: 30, perAccount: 30 });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const PLATFORM_ENUM = z.enum(['youtube', 'tiktok', 'instagram', 'facebook']);
const PUBLISH_MODE_ENUM = z.enum(['default', 'draft', 'unlisted', 'publish']);
const ACTUAL_SOURCE_ENUM = z.enum(['receipt', 'auto_publish', 'manual', 'mark_published']);
const ISO_DATETIME = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Must be a valid ISO date/time.');

const createScheduleSchema = z.object({
  topicId: z.number().int().min(0).max(2_147_483_647),
  platformId: PLATFORM_ENUM.nullable().optional().default(null),
  estimatedPublishAt: ISO_DATETIME,
  actualPublishedAt: ISO_DATETIME.nullable().optional(),
  actualSource: ACTUAL_SOURCE_ENUM.nullable().optional(),
  actualNote: z.string().max(500).nullable().optional(),
  autoPublish: z.boolean().optional().default(false),
  confirmAutoPublish: z.boolean().optional().default(false),
  publishMode: PUBLISH_MODE_ENUM.optional().default('default'),
  timezone: z.string().max(80).optional(),
  notes: z.string().max(2000).optional().default(''),
  reminderMinutes: z.array(z.number().int().min(0).max(40320)).max(5).optional(),
});

const patchScheduleSchema = z.object({
  estimatedPublishAt: ISO_DATETIME.optional(),
  actualPublishedAt: ISO_DATETIME.nullable().optional(),
  actualSource: ACTUAL_SOURCE_ENUM.nullable().optional(),
  actualNote: z.string().max(500).nullable().optional(),
  status: z.enum(['scheduled', 'published', 'cancelled']).optional(),
  autoPublish: z.boolean().optional(),
  confirmAutoPublish: z.boolean().optional().default(false),
  publishMode: PUBLISH_MODE_ENUM.optional(),
  timezone: z.string().max(80).optional(),
  notes: z.string().max(2000).optional(),
  reminderMinutes: z.array(z.number().int().min(0).max(40320)).max(5).optional(),
});

/** An automatic post cannot be recalled, so a person says yes when it is scheduled, not only in the dialog. */
function refuseUnconfirmedAutoPublish(res: Response): void {
  res.status(409).json({
    error: 'Confirm that this video can be posted automatically, then save again.',
    code: 'AUTO_PUBLISH_NOT_CONFIRMED',
  });
}

const inboundIcalSchema = z.object({
  label: z.string().trim().min(1).max(120),
  feedUrl: z.string().trim().min(8).max(2048),
  color: z.string().regex(COLOR_RE).optional(),
});

const patchConnectionSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  externalCalendarId: z.string().trim().min(1).max(2048).optional(),
  externalCalendarName: z.string().trim().max(200).nullable().optional(),
  syncDirection: z.enum(['two_way', 'push_only', 'pull_only']).optional(),
  color: z.string().regex(COLOR_RE).optional(),
  enabled: z.boolean().optional(),
});

const createFeedSchema = z.object({
  name: z.string().trim().min(1).max(80).optional().default('Studio Schedule Feed'),
  includeCompleted: z.boolean().optional().default(true),
  platforms: z.array(PLATFORM_ENUM).max(4).nullable().optional().default(null),
});

const resolveConflictSchema = z.object({
  resolution: z.enum(['keep_studio', 'accept_calendar']),
});

const markTopicActualSchema = z.object({
  topicId: z.number().int().min(0).max(2_147_483_647),
  publishedAt: ISO_DATETIME.optional(),
});

function stateCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.STUDIO_SECURE_COOKIES === 'true',
    path: CAL_OAUTH_COOKIE_PATH,
  };
}

function readStateCookie(req: Request): string | null {
  const part = req.get('cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${CAL_OAUTH_STATE_COOKIE}=`));
  return part ? part.slice(CAL_OAUTH_STATE_COOKIE.length + 1) : null;
}

function safeEqualStr(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function isOAuthProvider(value: string): value is OAuthCalendarProviderId {
  return value === 'google' || value === 'outlook';
}

function safeErrorResponse(res: Response, err: unknown, fallback: string): void {
  const e = err as { statusCode?: number; message?: string };
  if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600 && typeof e.message === 'string') {
    res.status(e.statusCode).json({ error: e.message, correlationId: getCorrelationId() });
    return;
  }
  logSwallowedError(err, fallback);
  res.status(500).json({ error: fallback, correlationId: getCorrelationId() });
}

async function loadWorkspaceTopicsAndPillars(
  sql: Sql,
  wsId: string,
): Promise<{ topics: TopicItem[]; pillars: ContentPillar[] }> {
  const [topicRows, pillarRows] = await Promise.all([
    sql<{ value: TopicItem }[]>`select value from studio.topics where workspace_id = ${wsId} and deleted_at is null`,
    sql<{ value: ContentPillar }[]>`select value from studio.pillars where workspace_id = ${wsId} and deleted_at is null`,
  ]);
  return {
    topics: topicRows.map((r) => r.value),
    pillars: pillarRows.map((r) => r.value),
  };
}

export function registerCalendarRoutes(app: Express, sql: Sql): void {
  // ── Admin Scheduling Settings & Status ─────────────────

  app.put('/api/admin/scheduling', async (req, res) => {
    try {
      const ok = await updateSchedulingSettings(req.body);
      if (!ok) {
        res.status(400).json({ error: 'Invalid scheduling configuration. Check timezone, grace windows, cadence target, windows, and blackout dates.' });
        return;
      }
      const user = requireUserPrincipal(res);
      void recordAuditBestEffort({
        action: 'schedule.settings_updated',
        outcome: 'success',
        actor: principalToActor(user),
        method: 'session',
        target: { type: 'settings', id: 'scheduling', label: 'Calendar & Scheduling' },
      });
      res.json({ ...getAdminSettings(), platformReadiness: await platformReadinessFor(user.userId) });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not update scheduling configuration.');
    }
  });

  app.get('/api/admin/calendar/status', async (req, res) => {
    try {
      const settings = getAdminSettings();
      const [connRow, feedRow, autoRow] = await Promise.all([
        sql<{ n: number }[]>`select count(*)::int as n from studio.calendar_connections where enabled = true`,
        sql<{ n: number }[]>`select count(*)::int as n from studio.calendar_feed_tokens where revoked_at is null`,
        sql<{ n: number }[]>`select count(*)::int as n from studio.publication_schedules where deleted_at is null and auto_publish = true and status = 'scheduled'`,
      ]);
      const status: AdminCalendarStatus = {
        googleConfigured: settings.calendarProviderReadiness.google,
        outlookConfigured: settings.calendarProviderReadiness.outlook,
        googleRedirectUri: calendarOAuthRedirectUri('google', req),
        outlookRedirectUri: calendarOAuthRedirectUri('outlook', req),
        outlookTenantId: settings.scheduling.outlookTenantId,
        activeConnectionsCount: connRow[0]?.n ?? 0,
        activeFeedTokensCount: feedRow[0]?.n ?? 0,
        scheduledAutoPublishCount: autoRow[0]?.n ?? 0,
        autoPublishEnabled: settings.scheduling.autoPublishEnabled,
      };
      res.json(status);
    } catch (err) {
      safeErrorResponse(res, err, 'Could not load calendar integration status.');
    }
  });

  // ── Publication Schedules CRUD & Timeliness ────────────

  app.get('/api/schedule', async (req, res) => {
    try {
      const from = typeof req.query.from === 'string' && !Number.isNaN(Date.parse(req.query.from)) ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' && !Number.isNaN(Date.parse(req.query.to)) ? req.query.to : undefined;
      const topicId = typeof req.query.topicId === 'string' && /^\d+$/.test(req.query.topicId) ? Number(req.query.topicId) : undefined;
      const includeCancelled = req.query.includeCancelled === 'true';
      const slots = await listSchedules(sql, { from, to, topicId, includeCancelled });
      res.json({ slots, config: getSchedulingConfig() });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not load publication schedules.');
    }
  });

  app.post('/api/schedule', async (req, res) => {
    try {
      const parsed = createScheduleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid schedule input.' });
        return;
      }
      const data = parsed.data;
      const config = getSchedulingConfig();
      const blackout = findBlackoutMatch(data.estimatedPublishAt, config);
      if (blackout && blackout.mode === 'block') {
        res.status(409).json({
          error: `Scheduling is blocked on ${blackout.date}${blackout.endDate ? ` – ${blackout.endDate}` : ''}: ${blackout.reason}.`,
          code: 'BLACKOUT_BLOCKED',
        });
        return;
      }
      if (data.autoPublish && config.autoPublishEnabled && !data.confirmAutoPublish) {
        refuseUnconfirmedAutoPublish(res);
        return;
      }
      const tz = data.timezone && isValidTimeZone(data.timezone) ? data.timezone : config.defaultTimezone;
      const user = requireUserPrincipal(res);
      const wsId = currentWorkspaceId();
      const slot = await createOrUpsertSchedule(sql, {
        workspaceId: wsId,
        userId: user.userId,
        topicId: data.topicId,
        platformId: data.platformId ?? null,
        estimatedPublishAt: new Date(data.estimatedPublishAt).toISOString(),
        actualPublishedAt: data.actualPublishedAt ? new Date(data.actualPublishedAt).toISOString() : undefined,
        actualSource: data.actualSource ?? undefined,
        actualNote: data.actualNote ?? undefined,
        autoPublish: data.autoPublish && config.autoPublishEnabled,
        publishMode: data.publishMode,
        timezone: tz,
        notes: data.notes,
        reminderMinutes: data.reminderMinutes ?? config.defaultReminderMinutes,
      });
      // Push asynchronously so external calendar latency never slows down editing
      void pushScheduleToConnectedCalendars(sql, wsId, slot.id).catch((e) =>
        logSwallowedError(e, 'background calendar push after schedule create failed', { scheduleId: slot.id }),
      );
      res.status(201).json({ slot, blackoutWarning: blackout ? blackout.reason : null });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not save publication schedule.');
    }
  });

  app.patch('/api/schedule/:scheduleId', async (req, res) => {
    try {
      const scheduleId = req.params.scheduleId;
      if (!UUID_RE.test(scheduleId)) {
        res.status(400).json({ error: 'Invalid schedule ID.' });
        return;
      }
      const parsed = patchScheduleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid schedule update.' });
        return;
      }
      const data = parsed.data;
      const config = getSchedulingConfig();
      let blackoutWarning: string | null = null;
      if (data.estimatedPublishAt) {
        const blackout = findBlackoutMatch(data.estimatedPublishAt, config);
        if (blackout && blackout.mode === 'block') {
          res.status(409).json({
            error: `Scheduling is blocked on ${blackout.date}${blackout.endDate ? ` – ${blackout.endDate}` : ''}: ${blackout.reason}.`,
            code: 'BLACKOUT_BLOCKED',
          });
          return;
        }
        blackoutWarning = blackout ? blackout.reason : null;
      }
      const user = requireUserPrincipal(res);
      const wsId = currentWorkspaceId();
      const existing = await getScheduleById(sql, scheduleId, wsId);
      if (!existing) {
        res.status(404).json({ error: 'Schedule slot not found.' });
        return;
      }
      // Moving the time keeps the earlier yes; turning auto-publish on, or changing where it posts, needs a new one.
      const willAutoPublish = config.autoPublishEnabled && (data.autoPublish ?? existing.autoPublish);
      const changesWhatPosts = !existing.autoPublish || (data.publishMode !== undefined && data.publishMode !== existing.publishMode);
      if (willAutoPublish && changesWhatPosts && !data.confirmAutoPublish) {
        refuseUnconfirmedAutoPublish(res);
        return;
      }
      const updated = await updateSchedule(sql, scheduleId, {
        workspaceId: wsId,
        userId: user.userId,
        estimatedPublishAt: data.estimatedPublishAt ? new Date(data.estimatedPublishAt).toISOString() : undefined,
        actualPublishedAt: data.actualPublishedAt === undefined
          ? undefined
          : data.actualPublishedAt === null
            ? null
            : new Date(data.actualPublishedAt).toISOString(),
        actualSource: data.actualSource,
        actualNote: data.actualNote,
        status: data.status,
        autoPublish: data.autoPublish !== undefined ? (data.autoPublish && config.autoPublishEnabled) : undefined,
        publishMode: data.publishMode,
        timezone: data.timezone && isValidTimeZone(data.timezone) ? data.timezone : undefined,
        notes: data.notes,
        reminderMinutes: data.reminderMinutes,
      });
      if (!updated) {
        res.status(404).json({ error: 'Schedule slot not found.' });
        return;
      }
      void pushScheduleToConnectedCalendars(sql, wsId, updated.id).catch((e) =>
        logSwallowedError(e, 'background calendar push after schedule update failed', { scheduleId: updated.id }),
      );
      res.json({ slot: updated, blackoutWarning });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not update publication schedule.');
    }
  });

  app.delete('/api/schedule/:scheduleId', async (req, res) => {
    try {
      const scheduleId = req.params.scheduleId;
      if (!UUID_RE.test(scheduleId)) {
        res.status(400).json({ error: 'Invalid schedule ID.' });
        return;
      }
      const user = requireUserPrincipal(res);
      const wsId = currentWorkspaceId();
      const removed = await softDeleteSchedule(sql, scheduleId, user.userId, wsId);
      if (!removed) {
        res.status(404).json({ error: 'Schedule slot not found.' });
        return;
      }
      void pushScheduleToConnectedCalendars(sql, wsId, scheduleId).catch((e) =>
        logSwallowedError(e, 'background calendar delete failed', { scheduleId }),
      );
      res.json({ deleted: true });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not remove publication schedule.');
    }
  });

  app.post('/api/schedule/mark-published', async (req, res) => {
    try {
      const parsed = markTopicActualSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid topicId.' });
        return;
      }
      const wsId = currentWorkspaceId();
      const updatedIds = await recordActualPublishForTopic(sql, {
        workspaceId: wsId,
        topicId: parsed.data.topicId,
        receipts: [],
        source: 'mark_published',
        publishedAt: parsed.data.publishedAt ?? new Date().toISOString(),
      });
      for (const id of updatedIds) {
        void pushScheduleToConnectedCalendars(sql, wsId, id).catch(() => undefined);
      }
      res.json({ updatedIds });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not record actual publication timestamp.');
    }
  });

  app.get('/api/schedule/analytics', async (req, res) => {
    try {
      const from = typeof req.query.from === 'string' && !Number.isNaN(Date.parse(req.query.from)) ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' && !Number.isNaN(Date.parse(req.query.to)) ? req.query.to : undefined;
      const platformFilter = typeof req.query.platform === 'string' ? req.query.platform : undefined;
      const pillarFilter = typeof req.query.pillarId === 'string' && /^\d+$/.test(req.query.pillarId) ? Number(req.query.pillarId) : undefined;

      const wsId = currentWorkspaceId();
      const [slots, { topics, pillars }] = await Promise.all([
        listSchedules(sql, { workspaceId: wsId, from, to }),
        loadWorkspaceTopicsAndPillars(sql, wsId),
      ]);
      const topicPillarMap = new Map(topics.map((t) => [t.id, t.pillarId]));
      const filtered = slots.filter((s) => {
        if (platformFilter && platformFilter !== 'all') {
          if (platformFilter === 'topic' && s.platformId !== null) return false;
          if (platformFilter !== 'topic' && s.platformId !== platformFilter) return false;
        }
        if (pillarFilter !== undefined && topicPillarMap.get(s.topicId) !== pillarFilter) return false;
        return true;
      });

      const config = getSchedulingConfig();
      const report = computeTimelinessReport(filtered, config, topics, pillars);
      res.json({ report, config });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not compute timeliness analytics.');
    }
  });

  app.get('/api/schedule/export.ics', async (_req, res) => {
    try {
      const wsId = currentWorkspaceId();
      const config = getSchedulingConfig();
      const [slots, { topics, pillars }] = await Promise.all([
        listSchedules(sql, { workspaceId: wsId }),
        loadWorkspaceTopicsAndPillars(sql, wsId),
      ]);
      const report = computeTimelinessReport(slots, config, topics, pillars);
      const studioUrl = resolveStudioOrigin();
      const ics = serializeScheduleIcs(
        report.evaluatedSlots.map((ev) => ({
          slot: ev,
          topicCode: ev.topicCode,
          topicTitle: ev.topicTitle,
          pillarName: ev.pillarName,
          varianceMinutes: ev.varianceMinutes,
          studioUrl,
        })),
        { calendarName: 'MustangMation Publication Schedule', timezone: config.defaultTimezone },
      );
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="mustangmation-schedule.ics"');
      res.send(ics);
    } catch (err) {
      safeErrorResponse(res, err, 'Could not export iCal schedule.');
    }
  });

  // ── External Calendar Connections & Overlay Events ─────

  app.get('/api/calendar/connections', async (_req, res) => {
    try {
      const connections = await listConnections(sql);
      res.json({ connections, providerReadiness: getAdminSettings().calendarProviderReadiness });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not load calendar connections.');
    }
  });

  app.post('/api/calendar/connections/ical', async (req, res) => {
    try {
      const parsed = inboundIcalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Provide a valid label and https:// or webcal:// URL.' });
        return;
      }
      // SSRF-safe validation + live verification before persisting
      const fetched = await fetchInboundIcalFeed(parsed.data.feedUrl);
      const user = requireUserPrincipal(res);
      const wsId = currentWorkspaceId();
      const row = await createInboundIcalConnection(sql, {
        workspaceId: wsId,
        userId: user.userId,
        label: parsed.data.label,
        feedUrl: fetched.url,
        color: parsed.data.color,
      });
      const syncResult = await syncCalendarConnection(sql, row.id, { workspaceId: wsId });
      void recordAuditBestEffort({
        action: 'calendar.connected',
        outcome: 'success',
        actor: principalToActor(user),
        method: 'session',
        target: { type: 'calendar', id: row.id, label: row.label },
        details: { provider: 'ical_inbound', pulledCount: syncResult.pulledCount },
      });
      const connections = await listConnections(sql, wsId);
      const connection = connections.find((c) => c.id === row.id);
      res.status(201).json({ connection, sync: syncResult });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not connect inbound iCal feed.');
    }
  });

  app.patch('/api/calendar/connections/:connectionId', async (req, res) => {
    try {
      const connectionId = req.params.connectionId;
      if (!UUID_RE.test(connectionId)) {
        res.status(400).json({ error: 'Invalid calendar connection ID.' });
        return;
      }
      const parsed = patchConnectionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid connection update.' });
        return;
      }
      const updated = await updateConnection(sql, connectionId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Calendar connection not found.' });
        return;
      }
      res.json({ connection: updated });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not update calendar connection.');
    }
  });

  app.delete('/api/calendar/connections/:connectionId', async (req, res) => {
    try {
      const connectionId = req.params.connectionId;
      if (!UUID_RE.test(connectionId)) {
        res.status(400).json({ error: 'Invalid calendar connection ID.' });
        return;
      }
      const user = requireUserPrincipal(res);
      const removed = await deleteConnection(sql, connectionId);
      if (!removed) {
        res.status(404).json({ error: 'Calendar connection not found.' });
        return;
      }
      void recordAuditBestEffort({
        action: 'calendar.disconnected',
        outcome: 'success',
        actor: principalToActor(user),
        method: 'session',
        target: { type: 'calendar', id: connectionId },
      });
      res.json({ deleted: true });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not disconnect calendar.');
    }
  });

  app.get('/api/calendar/connections/:connectionId/calendars', async (req, res) => {
    try {
      const connectionId = req.params.connectionId;
      if (!UUID_RE.test(connectionId)) {
        res.status(400).json({ error: 'Invalid calendar connection ID.' });
        return;
      }
      const calendars = await listCalendarsForConnection(sql, connectionId, currentWorkspaceId());
      res.json({ calendars });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not fetch remote calendars.');
    }
  });

  app.post('/api/calendar/connections/:connectionId/sync', async (req, res) => {
    try {
      const connectionId = req.params.connectionId;
      if (!UUID_RE.test(connectionId)) {
        res.status(400).json({ error: 'Invalid calendar connection ID.' });
        return;
      }
      const outcome = await syncCalendarConnection(sql, connectionId, { workspaceId: currentWorkspaceId() });
      res.json({ sync: outcome });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not sync calendar connection.');
    }
  });

  app.post('/api/calendar/conflicts/:scheduleId/resolve', async (req, res) => {
    try {
      const scheduleId = req.params.scheduleId;
      if (!UUID_RE.test(scheduleId)) {
        res.status(400).json({ error: 'Invalid schedule ID.' });
        return;
      }
      const parsed = resolveConflictSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Choose keep_studio or accept_calendar.' });
        return;
      }
      const user = requireUserPrincipal(res);
      const wsId = currentWorkspaceId();
      const result = await resolveCalendarConflict(sql, {
        workspaceId: wsId,
        scheduleId,
        userId: user.userId,
        userLabel: user.displayName,
        resolution: parsed.data.resolution,
      });
      if (!result.resolved) {
        res.status(404).json({ error: 'No pending calendar conflict found for this schedule slot.' });
        return;
      }
      const slot = await getScheduleById(sql, scheduleId, wsId);
      res.json({ resolved: true, slot });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not resolve calendar conflict.');
    }
  });

  app.get('/api/calendar/events', async (req, res) => {
    try {
      const from = typeof req.query.from === 'string' && !Number.isNaN(Date.parse(req.query.from)) ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' && !Number.isNaN(Date.parse(req.query.to)) ? req.query.to : undefined;
      const events = await listExternalEvents(sql, { from, to });
      res.json({ events });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not load external calendar events.');
    }
  });

  // ── Outbound Tokenized iCal Feeds ──────────────────────

  app.get('/api/calendar/feeds', async (_req, res) => {
    try {
      const feeds = await listFeedTokens(sql);
      res.json({ feeds, icalFeedEnabled: getSchedulingConfig().icalFeedEnabled });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not load iCal subscription feeds.');
    }
  });

  app.post('/api/calendar/feeds', async (req, res) => {
    try {
      if (!getSchedulingConfig().icalFeedEnabled) {
        res.status(403).json({ error: 'Outbound iCal subscription feeds are disabled by an administrator.' });
        return;
      }
      const parsed = createFeedSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid iCal feed settings.' });
        return;
      }
      const user = requireUserPrincipal(res);
      const { feed, rawToken } = await createFeedToken(sql, {
        userId: user.userId,
        name: parsed.data.name,
        includeCompleted: parsed.data.includeCompleted,
        platforms: parsed.data.platforms as PublishPlatformId[] | null,
      });
      const origin = resolveStudioOrigin(req);
      const feedUrl = `${origin}/api/calendar/ical/${rawToken}`;
      const webcalUrl = feedUrl.replace(/^https?:\/\//i, 'webcal://');
      void recordAuditBestEffort({
        action: 'calendar.feed_created',
        outcome: 'success',
        actor: principalToActor(user),
        method: 'session',
        target: { type: 'calendar_feed', id: feed.id, label: feed.name },
      });
      res.status(201).json({ feed, feedUrl, webcalUrl });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not create iCal subscription feed.');
    }
  });

  app.delete('/api/calendar/feeds/:feedId', async (req, res) => {
    try {
      const feedId = req.params.feedId;
      if (!UUID_RE.test(feedId)) {
        res.status(400).json({ error: 'Invalid feed ID.' });
        return;
      }
      const user = requireUserPrincipal(res);
      const revoked = await revokeFeedToken(sql, feedId);
      if (!revoked) {
        res.status(404).json({ error: 'iCal feed token not found.' });
        return;
      }
      void recordAuditBestEffort({
        action: 'calendar.feed_revoked',
        outcome: 'success',
        actor: principalToActor(user),
        method: 'session',
        target: { type: 'calendar_feed', id: feedId },
      });
      res.json({ revoked: true });
    } catch (err) {
      safeErrorResponse(res, err, 'Could not revoke iCal feed.');
    }
  });

  // Public tokenized live .ics feed (subscribed by Apple Calendar, Google Calendar, Outlook)
  app.get('/api/calendar/ical/:token', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (!getSchedulingConfig().icalFeedEnabled) {
        res.status(404).type('text/plain').send('Calendar feed unavailable.');
        return;
      }
      const rawToken = req.params.token.replace(/\.ics$/i, '');
      const resolved = await resolveFeedToken(sql, rawToken);
      if (!resolved) {
        res.status(404).type('text/plain').send('Calendar feed not found.');
        return;
      }
      const config = getSchedulingConfig();
      const [allSlots, { topics, pillars }] = await Promise.all([
        listSchedules(sql, { workspaceId: resolved.workspaceId }),
        loadWorkspaceTopicsAndPillars(sql, resolved.workspaceId),
      ]);
      const filtered = allSlots.filter((s) => {
        if (!resolved.includeCompleted && s.status === 'published') return false;
        if (resolved.platforms && resolved.platforms.length > 0) {
          if (s.platformId && !resolved.platforms.includes(s.platformId)) return false;
        }
        return true;
      });
      const report = computeTimelinessReport(filtered, config, topics, pillars);
      const studioUrl = resolveStudioOrigin(req);
      const ics = serializeScheduleIcs(
        report.evaluatedSlots.map((ev) => ({
          slot: ev,
          topicCode: ev.topicCode,
          topicTitle: ev.topicTitle,
          pillarName: ev.pillarName,
          varianceMinutes: ev.varianceMinutes,
          studioUrl,
        })),
        { calendarName: resolved.name, timezone: config.defaultTimezone },
      );
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="mustangmation-schedule.ics"');
      res.send(ics);
    } catch (err) {
      logSwallowedError(err, 'public iCal feed generation failed');
      res.status(500).type('text/plain').send('Could not generate calendar feed.');
    }
  });

  // ── Google & Microsoft Outlook OAuth 2.0 + PKCE Flow ───

  app.get('/api/calendar/oauth/:provider/start', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const provider = req.params.provider;
    if (!isOAuthProvider(provider)) {
      res.status(404).json({ error: 'Unknown calendar OAuth provider.' });
      return;
    }
    const returnTo = req.query.returnTo === 'admin' ? 'admin' : 'calendar';
    const user = requireUserPrincipal(res);
    const clientKey = limiterClientKey(req.ip);
    if (oauthStartLimiter.check(clientKey, user.userId).blocked) {
      res.redirect(302, `/?calendar_oauth=rate_limited&provider=${provider}&returnTo=${returnTo}`);
      return;
    }
    oauthStartLimiter.recordFailure(clientKey, user.userId);

    try {
      const wsId = currentWorkspaceId();
      await sql`delete from studio.calendar_oauth_handshakes where expires_at < now()`;
      const state = newOidcState();
      const pkce = newPkcePair();
      const redirectUri = calendarOAuthRedirectUri(provider, req);
      const authUrl = buildCalendarAuthorizationUrl({
        provider,
        state,
        codeChallenge: pkce.challenge,
        redirectUri,
      });
      await sql`
        insert into studio.calendar_oauth_handshakes (
          state_hash, provider, user_id, workspace_id, code_verifier, return_to, expires_at
        ) values (
          ${hashToken(state)}, ${provider}, ${user.userId}::uuid, ${wsId}, ${pkce.verifier},
          ${returnTo}, now() + make_interval(secs => ${HANDSHAKE_TTL_MS / 1000})
        )`;
      res.cookie(CAL_OAUTH_STATE_COOKIE, state, { ...stateCookieOptions(), maxAge: HANDSHAKE_TTL_MS });
      res.redirect(302, authUrl);
    } catch (err) {
      logSwallowedError(err, 'calendar OAuth start failed', { provider });
      const msg = (err as { statusCode?: number; message?: string })?.statusCode === 400 ? 'not_configured' : 'failed';
      res.redirect(302, `/?calendar_oauth=${msg}&provider=${provider}&returnTo=${returnTo}`);
    }
  });

  app.get('/api/calendar/oauth/:provider/callback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const provider = req.params.provider;
    if (!isOAuthProvider(provider)) {
      res.redirect(302, '/?calendar_oauth=failed');
      return;
    }
    const cookieState = readStateCookie(req);
    const queryState = typeof req.query.state === 'string' ? req.query.state : null;
    if (!cookieState || !queryState || !safeEqualStr(cookieState, queryState)) {
      res.clearCookie(CAL_OAUTH_STATE_COOKIE, stateCookieOptions());
      res.redirect(302, `/?calendar_oauth=failed&provider=${provider}`);
      return;
    }
    res.clearCookie(CAL_OAUTH_STATE_COOKIE, stateCookieOptions());

    let returnTo = 'calendar';
    try {
      const [handshake] = await sql<{
        provider: OAuthCalendarProviderId;
        user_id: string;
        workspace_id: string;
        code_verifier: string;
        return_to: string;
      }[]>`
        delete from studio.calendar_oauth_handshakes
        where state_hash = ${hashToken(queryState)} and provider = ${provider} and expires_at > now()
        returning provider, user_id, workspace_id, code_verifier, return_to`;
      if (!handshake) {
        res.redirect(302, `/?calendar_oauth=expired&provider=${provider}`);
        return;
      }
      returnTo = handshake.return_to === 'admin' ? 'admin' : 'calendar';
      const code = typeof req.query.code === 'string' ? req.query.code : null;
      if (typeof req.query.error === 'string' || !code) {
        res.redirect(302, `/?calendar_oauth=denied&provider=${provider}&returnTo=${returnTo}`);
        return;
      }

      const redirectUri = calendarOAuthRedirectUri(provider, req);
      const tokens = await exchangeCalendarOAuthCode({
        provider,
        code,
        codeVerifier: handshake.code_verifier,
        redirectUri,
      });

      const defaultLabel = provider === 'google'
        ? (tokens.accountEmail ? `Google (${tokens.accountEmail})` : 'Google Calendar')
        : (tokens.accountEmail ? `Outlook (${tokens.accountEmail})` : 'Outlook Calendar');

      const conn = await upsertOAuthConnection(sql, {
        workspaceId: handshake.workspace_id,
        userId: handshake.user_id,
        provider,
        label: defaultLabel.slice(0, 120),
        accountEmail: tokens.accountEmail,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        tokenExpiresAt: tokens.expiresAt,
      });

      void recordAuditBestEffort({
        action: 'calendar.connected',
        outcome: 'success',
        actor: { kind: 'user', userId: handshake.user_id, displayName: tokens.accountEmail ?? handshake.user_id, role: 'editor' },
        method: 'session',
        target: { type: 'calendar', id: conn.id, label: conn.label },
        details: { provider },
      });

      // Kick off initial two-way sync in background so redirect feels instant
      void syncCalendarConnection(sql, conn.id, { workspaceId: handshake.workspace_id }).catch((e) =>
        getLogger().warn({ err: e, connectionId: conn.id }, 'initial calendar sync after OAuth failed'),
      );

      res.redirect(302, `/?calendar_oauth=ok&provider=${provider}&returnTo=${returnTo}`);
    } catch (err) {
      logSwallowedError(err, 'calendar OAuth callback failed', { provider });
      res.redirect(302, `/?calendar_oauth=failed&provider=${provider}&returnTo=${returnTo}`);
    }
  });
}
