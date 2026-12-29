import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { initAdminSettings, resetAdminSettingsCacheForTests } from '../adminSettingsStore';
import { updateCredential, updatePublishingSettings, updateSchedulingSettings } from '../adminSettings';
import { bootstrapFixture } from '../testSupport/fixtureStart';
import { setSqlForTests, type Sql } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { setLogDestination } from '../logger';
import { createStudioApp, installApi } from '../registerRoutes';
import { correlationMiddleware } from '../requestContext';
import { createTestUser } from '../testSupport/authHarness';
import { saveZernioConnection } from '../userZernio';
import { runAutoPublishSweep } from './autoPublishScheduler';
import { createOrUpsertSchedule, getScheduleById, upsertOAuthConnection } from './scheduleRepository';
import { syncCalendarConnection } from './syncService';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
const savedEnv = {
  DATA_DIR: process.env.DATA_DIR,
  STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY,
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-cal-test-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'c'.repeat(64);
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await bootstrapFixture(sql, { dataDir });
  await initAdminSettings(sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');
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

function buildServer() {
  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql });
  return app;
}

async function loginAs(base: string, role: 'admin' | 'editor') {
  const { user, password } = await createTestUser(sql, { role });
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
  return { user, cookie };
}

test('HTTP schedule CRUD, blackout enforcement, manual actual-time tracking, analytics, and public iCal feed token', async () => {
  const app = buildServer();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const admin = await loginAs(base, 'admin');
    const editor = await loginAs(base, 'editor');

    // Admin updates scheduling rules including a blocking blackout date
    const cfgRes = await fetch(`${base}/api/admin/scheduling`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: admin.cookie },
      body: JSON.stringify({
        defaultTimezone: 'America/New_York',
        onTimeMode: 'minutes',
        onTimeEarlyGraceMinutes: 60,
        onTimeLateGraceMinutes: 30,
        weeklyCadenceTarget: 4,
        blackoutDates: [{ id: 'bo-1', date: '2026-12-25', reason: 'Holiday freeze', mode: 'block' }],
        autoPublishEnabled: true,
        icalFeedEnabled: true,
      }),
    });
    assert.equal(cfgRes.status, 200);

    // Editor cannot update admin scheduling settings
    const forbiddenRes = await fetch(`${base}/api/admin/scheduling`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify({ weeklyCadenceTarget: 9 }),
    });
    assert.equal(forbiddenRes.status, 403);

    // Blackout date blocks scheduling (HTTP 409)
    const blockedRes = await fetch(`${base}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify({
        topicId: 13,
        platformId: null,
        estimatedPublishAt: '2026-12-25T17:00:00.000Z',
      }),
    });
    assert.equal(blockedRes.status, 409);

    // An automatic post needs an explicit yes, on the server as well as in the dialog
    const send = (method: 'POST' | 'PATCH', path: string, body: unknown) => fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify(body),
    });
    const at = '2026-12-26T17:00:00.000Z';
    const unconfirmed = await send('POST', '/api/schedule', { topicId: 13, platformId: 'tiktok', estimatedPublishAt: at, autoPublish: true });
    assert.equal(unconfirmed.status, 409);
    assert.equal(((await unconfirmed.json()) as { code: string }).code, 'AUTO_PUBLISH_NOT_CONFIRMED');
    const manual = await send('POST', '/api/schedule', { topicId: 13, platformId: 'tiktok', estimatedPublishAt: at });
    assert.equal(manual.status, 201);
    const slotPath = `/api/schedule/${((await manual.json()) as { slot: { id: string } }).slot.id}`;
    assert.equal((await send('PATCH', slotPath, { autoPublish: true })).status, 409);
    assert.equal((await send('PATCH', slotPath, { autoPublish: true, confirmAutoPublish: true })).status, 200);
    assert.equal((await send('PATCH', slotPath, { estimatedPublishAt: '2026-12-27T17:00:00.000Z' })).status, 200, 'moving the time keeps the yes');
    assert.equal((await send('PATCH', slotPath, { publishMode: 'publish' })).status, 409, 'posting somewhere else needs a new yes');
    assert.equal((await send('PATCH', slotPath, { autoPublish: false, publishMode: 'publish' })).status, 200);
    assert.equal((await fetch(`${base}${slotPath}`, { method: 'DELETE', headers: { 'X-Studio-Request': '1', Cookie: editor.cookie } })).status, 200);

    // Editor schedules Topic 13 on non-blackout day + staggered YouTube slot
    const createRes = await fetch(`${base}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify({
        topicId: 13,
        platformId: 'youtube',
        estimatedPublishAt: '2026-12-26T17:00:00.000Z',
        autoPublish: true,
        confirmAutoPublish: true,
        publishMode: 'unlisted',
        notes: 'YouTube unlisted check first',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { slot: { id: string; status: string } };
    assert.equal(created.slot.status, 'scheduled');

    // Manual actual publish timestamp logs status=published & computes timeliness
    const patchRes = await fetch(`${base}/api/schedule/${created.slot.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify({
        actualPublishedAt: '2026-12-26T17:15:00.000Z',
        actualSource: 'manual',
        actualNote: 'Uploaded directly from mobile',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as { slot: { status: string; actualSource: string } };
    assert.equal(patched.slot.status, 'published');
    assert.equal(patched.slot.actualSource, 'manual');

    // Analytics reflects 100% on-time rate (15m late <= 30m grace)
    const analyticsRes = await fetch(`${base}/api/schedule/analytics`, {
      headers: { Cookie: editor.cookie },
    });
    assert.equal(analyticsRes.status, 200);
    const { report } = (await analyticsRes.json()) as {
      report: { totalPublished: number; onTimeCount: number; onTimeRatePct: number; avgVarianceMinutes: number };
    };
    assert.equal(report.totalPublished, 1);
    assert.equal(report.onTimeCount, 1);
    assert.equal(report.onTimeRatePct, 100);
    assert.equal(report.avgVarianceMinutes, 15);

    // Outbound iCal feed creation & public unauthenticated fetch
    const feedRes = await fetch(`${base}/api/calendar/feeds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor.cookie },
      body: JSON.stringify({ name: 'Apple Cal Feed', includeCompleted: true }),
    });
    assert.equal(feedRes.status, 201);
    const { feed, feedUrl } = (await feedRes.json()) as { feed: { id: string }; feedUrl: string };

    // Extract path & fetch without any session cookie
    const feedPath = new URL(feedUrl).pathname;
    const publicRes = await fetch(`${base}${feedPath}`);
    assert.equal(publicRes.status, 200);
    assert.match(publicRes.headers.get('content-type') ?? '', /text\/calendar/);
    const icsBody = await publicRes.text();
    assert.ok(icsBody.includes('BEGIN:VCALENDAR'));
    assert.ok(icsBody.includes(`mm-schedule-${created.slot.id}@mustangmation.studio`));

    // Revoking feed immediately invalidates the public URL
    const delFeedRes = await fetch(`${base}/api/calendar/feeds/${feed.id}`, {
      method: 'DELETE',
      headers: { 'X-Studio-Request': '1', Cookie: editor.cookie },
    });
    assert.equal(delFeedRes.status, 200);
    const afterRevoke = await fetch(`${base}${feedPath}`);
    assert.equal(afterRevoke.status, 404);
  } finally {
    server.close();
  }
});

test('two-way calendar sync pushes Studio slots, pulls external events, and flags remote reschedule conflicts', async () => {
  await updateCredential('googleCalendarClientId', 'test-google-client-id');
  await updateCredential('googleCalendarClientSecret', 'test-google-client-secret');
  await updateSchedulingSettings({ calendarConflictStrategy: 'flag_conflict' });

  const { user } = await createTestUser(sql, { role: 'editor' });
  const wsId = LEGACY_WORKSPACE_ID;

  const slot = await createOrUpsertSchedule(sql, {
    workspaceId: wsId,
    userId: user.id,
    topicId: 13,
    platformId: 'tiktok',
    estimatedPublishAt: '2026-12-28T17:00:00.000Z',
    timezone: 'America/New_York',
  });

  const conn = await upsertOAuthConnection(sql, {
    workspaceId: wsId,
    userId: user.id,
    provider: 'google',
    label: 'Google Editorial',
    accountEmail: 'editor@example.com',
    accessToken: 'fake-access-token',
    refreshToken: 'fake-refresh-token',
    tokenExpiresAt: new Date(Date.now() + 3600_000),
  });

  let createdRemoteId = 'gcal-evt-99';
  let pullPhase = 1;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('/events') && method === 'POST') {
      return new Response(JSON.stringify({ id: createdRemoteId, etag: '"e1"' }), { status: 200 });
    }
    if (url.includes('/events') && method === 'GET') {
      const items = pullPhase === 1
        ? [
            {
              id: 'ext-busy-1',
              summary: 'Dentist Appointment',
              status: 'confirmed',
              start: { dateTime: '2026-12-28T14:00:00.000Z' },
              end: { dateTime: '2026-12-28T15:00:00.000Z' },
            },
          ]
        : [
            {
              id: 'ext-busy-1',
              summary: 'Dentist Appointment',
              status: 'confirmed',
              start: { dateTime: '2026-12-28T14:00:00.000Z' },
              end: { dateTime: '2026-12-28T15:00:00.000Z' },
            },
            {
              id: createdRemoteId,
              summary: '#013 (TikTok): Why Ice Floats',
              status: 'confirmed',
              updated: new Date(Date.now() + 60_000).toISOString(),
              start: { dateTime: '2026-12-29T19:00:00.000Z' }, // moved remotely!
              end: { dateTime: '2026-12-29T19:30:00.000Z' },
              extendedProperties: { private: { mustangmationScheduleId: slot.id } },
            },
          ];
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: createdRemoteId, etag: '"e2"' }), { status: 200 });
  };

  // Phase 1: Pulls external event & pushes Studio slot
  const sync1 = await syncCalendarConnection(sql, conn.id, { workspaceId: wsId, fetchFn: fakeFetch });
  assert.equal(sync1.error, null);
  assert.equal(sync1.pulledCount, 1);
  assert.equal(sync1.pushedCount, 1);

  // Phase 2: Remote user moved the event -> flag_conflict captures remoteProposedAt
  pullPhase = 2;
  const sync2 = await syncCalendarConnection(sql, conn.id, { workspaceId: wsId, fetchFn: fakeFetch });
  assert.equal(sync2.error, null);
  assert.equal(sync2.conflictsDetected, 1);

  const reloaded = await getScheduleById(sql, slot.id, wsId);
  assert.equal(reloaded?.calendarLinks[0]?.syncState, 'conflict');
  assert.equal(reloaded?.calendarLinks[0]?.remoteProposedAt, '2026-12-29T19:00:00.000Z');
});

test('autoPublishScheduler enforces publish gates (fail-closed) and records actual_published_at on success', async () => {
  await updateSchedulingSettings({ autoPublishEnabled: true });
  const { user } = await createTestUser(sql, { role: 'admin' });
  const wsId = LEGACY_WORKSPACE_ID;

  // Due slot that fails the publish gate (e.g. a master that is not current)
  const blockedSlot = await createOrUpsertSchedule(sql, {
    workspaceId: wsId,
    userId: user.id,
    topicId: 13,
    platformId: 'instagram',
    estimatedPublishAt: new Date(Date.now() - 60_000).toISOString(),
    autoPublish: true,
    timezone: 'UTC',
  });

  const sweepBlocked = await runAutoPublishSweep(sql, dataDir, {
    assertMasterPublishable: async () => {
      throw Object.assign(new Error('Render a current master first.'), { statusCode: 409 });
    },
    pushCalendarUpdate: async () => undefined,
  });
  assert.equal(sweepBlocked.checked, 1);
  assert.equal(sweepBlocked.blocked, 1);
  assert.equal(sweepBlocked.published, 0);

  const afterBlocked = await getScheduleById(sql, blockedSlot.id, wsId);
  assert.equal(afterBlocked?.status, 'blocked');
  assert.match(afterBlocked?.autoPublishError ?? '', /master/i);

  // Now simulate a passing gate + successful platform publish on a seeded run with stage4/stage5
  // Ensure Topic 13 run has a masterRender filename & stage5 package in DB
  await sql`
    update studio.runs
    set value = jsonb_set(
      jsonb_set(
        value,
        '{stage4,masterRender}',
        '{"filename":"VID_013_master.mp4","source":"studio-render"}'::jsonb,
        true
      ),
      '{stage5,package}',
      '{"tiktok":{"caption":"Cap","pinnedComment":"Pin"},"youtubeShorts":{"title":"Title","description":"Desc","relatedVideoLink":""},"instagramReels":{"caption":"IG","coverFrameSpec":""},"facebookReels":{"caption":"FB","fastTrackSlotDay":1}}'::jsonb,
      true
    )
    where workspace_id = ${wsId} and topic_id = 13`;

  // The library owner's own Zernio connection has one YouTube account, so youtube is ready
  const zernioAccounts = [{ _id: 'a'.repeat(24), platform: 'youtube' }];
  await sql`
    insert into studio.account_workspaces (user_id, workspace_id, initialized) values (${user.id}, ${wsId}, true)
    on conflict (workspace_id) do update set user_id = excluded.user_id`;
  await saveZernioConnection(user.id, 'test-zernio-key-12345', zernioAccounts);
  await updatePublishingSettings({ transport: 'zernio' });

  const readySlot = await createOrUpsertSchedule(sql, {
    workspaceId: wsId,
    userId: user.id,
    topicId: 13,
    platformId: 'youtube',
    estimatedPublishAt: new Date(Date.now() - 120_000).toISOString(),
    autoPublish: true,
    timezone: 'UTC',
  });

  const actualIso = new Date().toISOString();
  const sweepOk = await runAutoPublishSweep(sql, dataDir, {
    zernioFetch: async () => Response.json({ accounts: zernioAccounts }),
    assertMasterPublishable: async () => undefined,
    publishEpisodeToPlatform: async () => ({
      id: 'rcpt-auto-1',
      platform: 'YouTube Shorts',
      platformId: 'youtube',
      externalPostId: 'yt-123',
      status: 'unlisted_checking',
      publishedAt: actualIso,
      message: 'Auto-published via test',
    }),
    pushCalendarUpdate: async () => undefined,
  });

  assert.equal(sweepOk.checked, 1);
  assert.equal(sweepOk.published, 1);
  const afterPub = await getScheduleById(sql, readySlot.id, wsId);
  assert.equal(afterPub?.status, 'published');
  assert.equal(afterPub?.actualSource, 'auto_publish');
  assert.equal(afterPub?.receiptId, 'rcpt-auto-1');
  assert.ok(afterPub?.actualPublishedAt);
});
