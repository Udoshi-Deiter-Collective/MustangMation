import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { initAdminSettings, resetAdminSettingsCacheForTests } from '../adminSettingsStore';
import { updateCredential, updateSchedulingSettings } from '../adminSettings';
import { bootstrapFixture } from '../testSupport/fixtureStart';
import { setSqlForTests, type Sql } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { setLogDestination } from '../logger';
import {
  buildCalendarAuthorizationUrl,
  exchangeCalendarOAuthCode,
  listRemoteCalendars,
  pullRemoteCalendarEvents,
  refreshCalendarAccessToken,
  upsertRemoteCalendarEvent,
} from './providers';

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
const savedEnv = {
  DATA_DIR: process.env.DATA_DIR,
  STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY,
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-cal-prov-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'd'.repeat(64);
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await bootstrapFixture(sql, { dataDir });
  await initAdminSettings(sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');

  await updateCredential('googleCalendarClientId', 'g-client-id.apps.googleusercontent.com');
  await updateCredential('googleCalendarClientSecret', 'g-client-secret');
  await updateCredential('outlookClientId', 'ms-client-id');
  await updateCredential('outlookClientSecret', 'ms-client-secret');
  await updateSchedulingSettings({ outlookTenantId: 'organizations' });
});

after(async () => {
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  await db.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (savedEnv.DATA_DIR === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedEnv.DATA_DIR;
  if (savedEnv.STUDIO_SETTINGS_KEY === undefined) delete process.env.STUDIO_SETTINGS_KEY;
  else process.env.STUDIO_SETTINGS_KEY = savedEnv.STUDIO_SETTINGS_KEY;
});

test('buildCalendarAuthorizationUrl builds PKCE S256 URLs for Google and Outlook', () => {
  const gUrl = new URL(
    buildCalendarAuthorizationUrl({
      provider: 'google',
      state: 'st-123',
      codeChallenge: 'ch-abc',
      redirectUri: 'https://studio.example.test/api/calendar/oauth/google/callback',
    }),
  );
  assert.equal(gUrl.hostname, 'accounts.google.com');
  assert.equal(gUrl.searchParams.get('client_id'), 'g-client-id.apps.googleusercontent.com');
  assert.equal(gUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(gUrl.searchParams.get('access_type'), 'offline');

  const msUrl = new URL(
    buildCalendarAuthorizationUrl({
      provider: 'outlook',
      state: 'st-456',
      codeChallenge: 'ch-def',
      redirectUri: 'https://studio.example.test/api/calendar/oauth/outlook/callback',
    }),
  );
  assert.equal(msUrl.hostname, 'login.microsoftonline.com');
  assert.ok(msUrl.pathname.startsWith('/organizations/oauth2/v2.0/authorize'));
  assert.equal(msUrl.searchParams.get('client_id'), 'ms-client-id');
  assert.equal(msUrl.searchParams.get('code_challenge_method'), 'S256');
});

test('Outlook OAuth code exchange, token refresh, calendar list, upsert, and pull work against Microsoft Graph', async () => {
  const calls: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (url.includes('/oauth2/v2.0/token')) {
      return new Response(
        JSON.stringify({ access_token: 'ms-access-1', refresh_token: 'ms-refresh-1', expires_in: 3600 }),
        { status: 200 },
      );
    }
    if (url.includes('/v1.0/me?$select=mail')) {
      return new Response(JSON.stringify({ mail: 'producer@contoso.com' }), { status: 200 });
    }
    if (url.includes('/v1.0/me/calendars')) {
      return new Response(
        JSON.stringify({ value: [{ id: 'cal-1', name: 'Content Drops', isDefaultCalendar: true, canEdit: true }] }),
        { status: 200 },
      );
    }
    if (url.includes('/events') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'ms-evt-1', changeKey: 'ck-1' }), { status: 201 });
    }
    if (url.includes('/calendarView')) {
      return new Response(
        JSON.stringify({
          value: [
            {
              id: 'ms-evt-1',
              subject: '#013 (YT Shorts): Why Ice Floats',
              isAllDay: false,
              isCancelled: false,
              start: { dateTime: '2026-12-26T17:00:00.0000000' },
              end: { dateTime: '2026-12-26T17:30:00.0000000' },
              singleValueExtendedProperties: [
                {
                  id: 'String {66f5a359-4659-4830-9070-00047ec6ac6e} Name mustangmationScheduleId',
                  value: 'sched-uuid-1',
                },
              ],
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 200 });
  };

  const exchanged = await exchangeCalendarOAuthCode({
    provider: 'outlook',
    code: 'auth-code-1',
    codeVerifier: 'v'.repeat(50),
    redirectUri: 'https://studio.example.test/api/calendar/oauth/outlook/callback',
    fetchFn: mockFetch,
  });
  assert.equal(exchanged.accessToken, 'ms-access-1');
  assert.equal(exchanged.accountEmail, 'producer@contoso.com');

  const refreshed = await refreshCalendarAccessToken({
    provider: 'outlook',
    refreshToken: 'ms-refresh-1',
    fetchFn: mockFetch,
  });
  assert.equal(refreshed.accessToken, 'ms-access-1');

  const cals = await listRemoteCalendars('outlook', 'ms-access-1', mockFetch);
  assert.equal(cals.length, 1);
  assert.equal(cals[0].name, 'Content Drops');

  const created = await upsertRemoteCalendarEvent({
    provider: 'outlook',
    accessToken: 'ms-access-1',
    calendarId: 'primary',
    event: {
      scheduleId: 'sched-uuid-1',
      title: '#013 (YT Shorts): Why Ice Floats',
      description: 'Test',
      startsAt: '2026-12-26T17:00:00.000Z',
      endsAt: '2026-12-26T17:30:00.000Z',
      timezone: 'America/New_York',
      reminderMinutes: [30],
      status: 'confirmed',
    },
    fetchFn: mockFetch,
  });
  assert.equal(created.externalEventId, 'ms-evt-1');

  const pulled = await pullRemoteCalendarEvents({
    provider: 'outlook',
    accessToken: 'ms-access-1',
    calendarId: 'primary',
    timeMin: '2026-12-01T00:00:00.000Z',
    timeMax: '2027-01-31T00:00:00.000Z',
    fetchFn: mockFetch,
  });
  assert.equal(pulled.length, 1);
  assert.equal(pulled[0].studioScheduleId, 'sched-uuid-1');
  assert.ok(calls.length >= 5);
});
