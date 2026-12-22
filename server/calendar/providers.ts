import type { Request } from 'express';
import type { OAuthCalendarProviderId, RemoteCalendarOption } from '../../src/types/calendar';
import { getCredential, getSchedulingConfig } from '../adminSettings';
import type { FetchLike } from '../publishers/types';

export interface CalendarOAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  accountEmail: string | null;
}

export interface OutboundCalendarEvent {
  scheduleId: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  reminderMinutes: number[];
  status: 'confirmed' | 'cancelled';
}

export interface PulledExternalEvent {
  externalEventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  status: string;
  htmlLink: string | null;
  etag: string | null;
  updatedAt: string | null;
  studioScheduleId: string | null;
}

const OUTLOOK_EXT_PROP_ID = 'String {66f5a359-4659-4830-9070-00047ec6ac6e} Name mustangmationScheduleId';
const TIMEOUT_MS = 15_000;

function calendarError(statusCode: number, message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function resolveStudioOrigin(req?: Request): string {
  const configured = process.env.STUDIO_ORIGIN?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (req) {
    const host = req.get('host');
    if (host) return `${req.protocol}://${host}`;
  }
  const port = Number(process.env.PORT) || 3000;
  return `http://localhost:${port}`;
}

export function calendarOAuthRedirectUri(provider: OAuthCalendarProviderId, req?: Request): string {
  return `${resolveStudioOrigin(req)}/api/calendar/oauth/${provider}/callback`;
}

function requireGoogleApp() {
  const clientId = getCredential('googleCalendarClientId');
  const clientSecret = getCredential('googleCalendarClientSecret');
  if (!clientId || !clientSecret) {
    throw calendarError(
      400,
      'Google Calendar OAuth is not configured. Add the Client ID and Client Secret in Admin → Calendar & Scheduling.',
    );
  }
  return { clientId, clientSecret };
}

function requireOutlookApp() {
  const clientId = getCredential('outlookClientId');
  const clientSecret = getCredential('outlookClientSecret');
  const tenantId = getSchedulingConfig().outlookTenantId || 'common';
  if (!clientId || !clientSecret) {
    throw calendarError(
      400,
      'Microsoft Outlook OAuth is not configured. Add the Application (Client) ID and Client Secret in Admin → Calendar & Scheduling.',
    );
  }
  return { clientId, clientSecret, tenantId };
}

export function buildCalendarAuthorizationUrl(params: {
  provider: OAuthCalendarProviderId;
  state: string;
  codeChallenge: string;
  redirectUri: string;
}): string {
  if (params.provider === 'google') {
    const { clientId } = requireGoogleApp();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set(
      'scope',
      'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/userinfo.email',
    );
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.href;
  }

  const { clientId, tenantId } = requireOutlookApp();
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', 'offline_access User.Read Calendars.ReadWrite');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.href;
}

export async function exchangeCalendarOAuthCode(params: {
  provider: OAuthCalendarProviderId;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetchFn?: FetchLike;
}): Promise<CalendarOAuthTokens> {
  const fetchFn = params.fetchFn ?? fetch;
  if (params.provider === 'google') {
    const { clientId, clientSecret } = requireGoogleApp();
    let res: Response;
    try {
      res = await fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code: params.code,
          code_verifier: params.codeVerifier,
          redirect_uri: params.redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
      });
    } catch {
      throw calendarError(502, 'Could not reach Google OAuth token endpoint.');
    }
    const body = await readJsonSafe<{ access_token?: string; refresh_token?: string; expires_in?: number }>(res);
    if (!res.ok || !body?.access_token) {
      throw calendarError(502, `Google OAuth token exchange failed (HTTP ${res.status}).`);
    }
    let accountEmail: string | null = null;
    try {
      const infoRes = await fetchFn('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${body.access_token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (infoRes.ok) {
        const info = await readJsonSafe<{ email?: string }>(infoRes);
        if (typeof info?.email === 'string') accountEmail = info.email.slice(0, 254);
      }
    } catch { /* email is best-effort */ }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000),
      accountEmail,
    };
  }

  const { clientId, clientSecret, tenantId } = requireOutlookApp();
  let res: Response;
  try {
    res = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: params.code,
        code_verifier: params.codeVerifier,
        redirect_uri: params.redirectUri,
        grant_type: 'authorization_code',
        scope: 'offline_access User.Read Calendars.ReadWrite',
      }).toString(),
    });
  } catch {
    throw calendarError(502, 'Could not reach Microsoft OAuth token endpoint.');
  }
  const body = await readJsonSafe<{ access_token?: string; refresh_token?: string; expires_in?: number }>(res);
  if (!res.ok || !body?.access_token) {
    throw calendarError(502, `Microsoft OAuth token exchange failed (HTTP ${res.status}).`);
  }
  let accountEmail: string | null = null;
  try {
    const meRes = await fetchFn('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName', {
      headers: { Authorization: `Bearer ${body.access_token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    if (meRes.ok) {
      const me = await readJsonSafe<{ mail?: string; userPrincipalName?: string }>(meRes);
      const email = me?.mail || me?.userPrincipalName;
      if (typeof email === 'string') accountEmail = email.slice(0, 254);
    }
  } catch { /* best-effort */ }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000),
    accountEmail,
  };
}

export async function refreshCalendarAccessToken(params: {
  provider: OAuthCalendarProviderId;
  refreshToken: string;
  fetchFn?: FetchLike;
}): Promise<{ accessToken: string; refreshToken: string | null; expiresAt: Date }> {
  const fetchFn = params.fetchFn ?? fetch;
  if (params.provider === 'google') {
    const { clientId, clientSecret } = requireGoogleApp();
    let res: Response;
    try {
      res = await fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: params.refreshToken,
          grant_type: 'refresh_token',
        }).toString(),
      });
    } catch {
      throw calendarError(502, 'Could not reach Google OAuth to refresh calendar access.');
    }
    const body = await readJsonSafe<{ access_token?: string; refresh_token?: string; expires_in?: number }>(res);
    if (!res.ok || !body?.access_token) {
      throw calendarError(401, 'Google Calendar authorization expired. Reconnect Google Calendar.');
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000),
    };
  }

  const { clientId, clientSecret, tenantId } = requireOutlookApp();
  let res: Response;
  try {
    res = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: params.refreshToken,
        grant_type: 'refresh_token',
        scope: 'offline_access User.Read Calendars.ReadWrite',
      }).toString(),
    });
  } catch {
    throw calendarError(502, 'Could not reach Microsoft OAuth to refresh Outlook access.');
  }
  const body = await readJsonSafe<{ access_token?: string; refresh_token?: string; expires_in?: number }>(res);
  if (!res.ok || !body?.access_token) {
    throw calendarError(401, 'Microsoft Outlook authorization expired. Reconnect Outlook Calendar.');
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: new Date(Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000),
  };
}

export async function listRemoteCalendars(
  provider: OAuthCalendarProviderId,
  accessToken: string,
  fetchFn: FetchLike = fetch,
): Promise<RemoteCalendarOption[]> {
  if (provider === 'google') {
    const res = await fetchFn('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50', {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw calendarError(502, `Google Calendar list failed (HTTP ${res.status}).`);
    const body = await readJsonSafe<{
      items?: Array<{ id?: string; summary?: string; primary?: boolean; accessRole?: string; backgroundColor?: string }>;
    }>(res);
    return (body?.items ?? [])
      .filter((item): item is { id: string; summary?: string; primary?: boolean; accessRole?: string; backgroundColor?: string } => Boolean(item.id))
      .map((item) => ({
        id: item.id,
        name: item.summary || item.id,
        primary: Boolean(item.primary),
        canEdit: item.accessRole === 'owner' || item.accessRole === 'writer',
        color: item.backgroundColor,
      }));
  }

  const res = await fetchFn('https://graph.microsoft.com/v1.0/me/calendars?$top=50&$select=id,name,canEdit,isDefaultCalendar,hexColor', {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw calendarError(502, `Outlook calendar list failed (HTTP ${res.status}).`);
  const body = await readJsonSafe<{
    value?: Array<{ id?: string; name?: string; canEdit?: boolean; isDefaultCalendar?: boolean; hexColor?: string }>;
  }>(res);
  return (body?.value ?? [])
    .filter((item): item is { id: string; name?: string; canEdit?: boolean; isDefaultCalendar?: boolean; hexColor?: string } => Boolean(item.id))
    .map((item) => ({
      id: item.id,
      name: item.name || 'Calendar',
      primary: Boolean(item.isDefaultCalendar),
      canEdit: item.canEdit !== false,
      color: item.hexColor || undefined,
    }));
}

export async function upsertRemoteCalendarEvent(params: {
  provider: OAuthCalendarProviderId;
  accessToken: string;
  calendarId: string;
  existingEventId?: string | null;
  event: OutboundCalendarEvent;
  fetchFn?: FetchLike;
}): Promise<{ externalEventId: string; etag: string | null }> {
  const fetchFn = params.fetchFn ?? fetch;
  const { event } = params;

  if (params.provider === 'google') {
    const calEnc = encodeURIComponent(params.calendarId || 'primary');
    const url = params.existingEventId
      ? `https://www.googleapis.com/calendar/v3/calendars/${calEnc}/events/${encodeURIComponent(params.existingEventId)}`
      : `https://www.googleapis.com/calendar/v3/calendars/${calEnc}/events`;
    const payload = {
      summary: event.title,
      description: event.description,
      start: { dateTime: event.startsAt, timeZone: event.timezone },
      end: { dateTime: event.endsAt, timeZone: event.timezone },
      status: event.status,
      reminders: event.reminderMinutes.length > 0
        ? { useDefault: false, overrides: event.reminderMinutes.slice(0, 5).map((minutes) => ({ method: 'popup', minutes })) }
        : { useDefault: true },
      extendedProperties: {
        private: { mustangmationScheduleId: event.scheduleId },
      },
    };
    const res = await fetchFn(url, {
      method: params.existingEventId ? 'PATCH' : 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 404 && params.existingEventId) {
      // Remote event was deleted manually; re-create it.
      return upsertRemoteCalendarEvent({ ...params, existingEventId: null });
    }
    if (!res.ok) throw calendarError(502, `Google Calendar event sync failed (HTTP ${res.status}).`);
    const body = await readJsonSafe<{ id?: string; etag?: string }>(res);
    if (!body?.id) throw calendarError(502, 'Google Calendar did not return an event ID.');
    return { externalEventId: body.id, etag: body.etag ?? null };
  }

  // Microsoft Graph Outlook Calendar
  const basePath = !params.calendarId || params.calendarId === 'primary'
    ? 'https://graph.microsoft.com/v1.0/me/events'
    : `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(params.calendarId)}/events`;
  const url = params.existingEventId
    ? `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(params.existingEventId)}`
    : basePath;
  const firstReminder = event.reminderMinutes.length > 0 ? Math.min(...event.reminderMinutes) : 30;
  const payload = {
    subject: event.title,
    body: { contentType: 'text', content: event.description },
    start: { dateTime: event.startsAt.replace(/Z$/, ''), timeZone: 'UTC' },
    end: { dateTime: event.endsAt.replace(/Z$/, ''), timeZone: 'UTC' },
    isReminderOn: event.reminderMinutes.length > 0,
    reminderMinutesBeforeStart: firstReminder,
    singleValueExtendedProperties: [
      { id: OUTLOOK_EXT_PROP_ID, value: event.scheduleId },
    ],
  };
  const res = await fetchFn(url, {
    method: params.existingEventId ? 'PATCH' : 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (res.status === 404 && params.existingEventId) {
    return upsertRemoteCalendarEvent({ ...params, existingEventId: null });
  }
  if (!res.ok) throw calendarError(502, `Outlook Calendar event sync failed (HTTP ${res.status}).`);
  const body = await readJsonSafe<{ id?: string; changeKey?: string }>(res);
  if (!body?.id) throw calendarError(502, 'Outlook Calendar did not return an event ID.');
  return { externalEventId: body.id, etag: body.changeKey ?? null };
}

export async function deleteRemoteCalendarEvent(params: {
  provider: OAuthCalendarProviderId;
  accessToken: string;
  calendarId: string;
  externalEventId: string;
  fetchFn?: FetchLike;
}): Promise<void> {
  const fetchFn = params.fetchFn ?? fetch;
  const url = params.provider === 'google'
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(params.calendarId || 'primary')}/events/${encodeURIComponent(params.externalEventId)}`
    : `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(params.externalEventId)}`;
  const res = await fetchFn(url, {
    method: 'DELETE',
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw calendarError(502, `Could not delete remote calendar event (HTTP ${res.status}).`);
  }
}

export async function pullRemoteCalendarEvents(params: {
  provider: OAuthCalendarProviderId;
  accessToken: string;
  calendarId: string;
  timeMin: string;
  timeMax: string;
  fetchFn?: FetchLike;
}): Promise<PulledExternalEvent[]> {
  const fetchFn = params.fetchFn ?? fetch;

  if (params.provider === 'google') {
    const calEnc = encodeURIComponent(params.calendarId || 'primary');
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${calEnc}/events`);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');
    url.searchParams.set('maxResults', '250');
    url.searchParams.set('timeMin', params.timeMin);
    url.searchParams.set('timeMax', params.timeMax);

    const res = await fetchFn(url.href, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw calendarError(502, `Google Calendar pull failed (HTTP ${res.status}).`);
    const body = await readJsonSafe<{
      items?: Array<{
        id?: string;
        summary?: string;
        status?: string;
        htmlLink?: string;
        etag?: string;
        updated?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        extendedProperties?: { private?: { mustangmationScheduleId?: string } };
      }>;
    }>(res);

    const out: PulledExternalEvent[] = [];
    for (const item of body?.items ?? []) {
      if (!item.id || item.status === 'cancelled') continue;
      const allDay = Boolean(item.start?.date && !item.start?.dateTime);
      const startIso = item.start?.dateTime
        ? new Date(item.start.dateTime).toISOString()
        : item.start?.date
          ? `${item.start.date}T00:00:00.000Z`
          : null;
      const endIso = item.end?.dateTime
        ? new Date(item.end.dateTime).toISOString()
        : item.end?.date
          ? `${item.end.date}T00:00:00.000Z`
          : null;
      if (!startIso || !endIso) continue;
      out.push({
        externalEventId: item.id,
        title: (item.summary || '(Busy)').slice(0, 500),
        startsAt: startIso,
        endsAt: endIso,
        allDay,
        status: item.status || 'confirmed',
        htmlLink: item.htmlLink ?? null,
        etag: item.etag ?? null,
        updatedAt: item.updated ?? null,
        studioScheduleId: item.extendedProperties?.private?.mustangmationScheduleId ?? null,
      });
    }
    return out;
  }

  // Microsoft Graph calendarView
  const basePath = !params.calendarId || params.calendarId === 'primary'
    ? 'https://graph.microsoft.com/v1.0/me/calendarView'
    : `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(params.calendarId)}/calendarView`;
  const url = new URL(basePath);
  url.searchParams.set('startDateTime', params.timeMin);
  url.searchParams.set('endDateTime', params.timeMax);
  url.searchParams.set('$top', '250');
  url.searchParams.set('$select', 'id,subject,start,end,isAllDay,isCancelled,webLink,changeKey,lastModifiedDateTime');
  url.searchParams.set('$expand', `singleValueExtendedProperties($filter=id eq '${OUTLOOK_EXT_PROP_ID}')`);

  const res = await fetchFn(url.href, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Prefer: 'outlook.timezone="UTC"',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw calendarError(502, `Outlook Calendar pull failed (HTTP ${res.status}).`);
  const body = await readJsonSafe<{
    value?: Array<{
      id?: string;
      subject?: string;
      isAllDay?: boolean;
      isCancelled?: boolean;
      webLink?: string;
      changeKey?: string;
      lastModifiedDateTime?: string;
      start?: { dateTime?: string };
      end?: { dateTime?: string };
      singleValueExtendedProperties?: Array<{ id?: string; value?: string }>;
    }>;
  }>(res);

  const out: PulledExternalEvent[] = [];
  for (const item of body?.value ?? []) {
    if (!item.id || item.isCancelled) continue;
    const rawStart = item.start?.dateTime;
    const rawEnd = item.end?.dateTime;
    if (!rawStart || !rawEnd) continue;
    const startIso = new Date(rawStart.endsWith('Z') ? rawStart : `${rawStart}Z`).toISOString();
    const endIso = new Date(rawEnd.endsWith('Z') ? rawEnd : `${rawEnd}Z`).toISOString();
    const extScheduleId = item.singleValueExtendedProperties?.find((p) => p.id === OUTLOOK_EXT_PROP_ID)?.value ?? null;
    out.push({
      externalEventId: item.id,
      title: (item.subject || '(Busy)').slice(0, 500),
      startsAt: startIso,
      endsAt: endIso,
      allDay: Boolean(item.isAllDay),
      status: 'confirmed',
      htmlLink: item.webLink ?? null,
      etag: item.changeKey ?? null,
      updatedAt: item.lastModifiedDateTime ?? null,
      studioScheduleId: extScheduleId,
    });
  }
  return out;
}
