import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import type { PlatformTelemetryRow, ProductionRun, PublishReceipt } from '../../src/types/pipeline';
import { emptyTelemetry } from '../../src/utils/telemetryRows';
import { runSchema } from '../../src/utils/workspaceSchema';
import type { Principal } from '../auth/context';
import { accountWorkspaceId, withAccountWorkspace } from '../db/accountWorkspaces';
import type { Sql } from '../db/pool';
import { readItem, recordPublishReceipts } from '../db/workspaceRepository';
import type { FetchLike } from '../publishers';
import { useAdminSettingsTestDatabase } from '../testSupport/adminSettingsDb';
import { createTestUser } from '../testSupport/authHarness';
import { saveZernioConnection } from '../userZernio';
import { runTelemetrySweep } from './telemetryCollector';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const KEY = { alice: 'sk_alice_key_1234567890', bob: 'sk_bob_key_1234567890' };
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();
type PlatformId = PublishReceipt['platformId'];

const ZEROS = {
  impressions: 0, reach: 0, likes: 0, shares: 0, saves: 0, views: 0, igReelsAvgWatchTime: 0, reelsSkipRate: 0,
  retentionCurve: {}, videoDurationSeconds: null as number | null, lastUpdated: iso(0.5),
};
const TIKTOK = { ...ZEROS, views: 2000, likes: 100, shares: 20, saves: 8, igReelsAvgWatchTime: 48_750, videoDurationSeconds: 65, retentionCurve: { 3: 0.71, 5: 0.6 } };

function analytics(platform: PlatformId, metrics: object | null, extra: object = {}) {
  return {
    platform, publishedAt: null, syncStatus: 'synced',
    platformAnalytics: [{ platform, platformPostId: 'native_1', accountId: 'c'.repeat(24), syncStatus: 'synced', analytics: metrics }], ...extra,
  };
}

function fake(respond: (url: URL, key: string) => object | Response) {
  const calls: { url: URL; key: string }[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    assert.equal(init?.method, 'GET', 'collection only ever reads');
    const key = (init?.headers as Record<string, string>).Authorization.replace('Bearer ', '');
    const url = new URL(String(input));
    calls.push({ url, key });
    const body = respond(url, key);
    return body instanceof Response ? body : Response.json(body);
  };
  return { fetchFn, calls };
}

async function setup(t: TestContext) {
  const saved = process.env.STUDIO_SETTINGS_KEY;
  process.env.STUDIO_SETTINGS_KEY = randomBytes(32).toString('hex');
  t.after(() => { if (saved === undefined) delete process.env.STUDIO_SETTINGS_KEY; else process.env.STUDIO_SETTINGS_KEY = saved; });
  const { db } = await useAdminSettingsTestDatabase(t);
  return db.sql;
}

async function library(sql: Sql, name: keyof typeof KEY, opts: { connect?: boolean } = {}) {
  const { user } = await createTestUser(sql, { displayName: name, password: null });
  const principal = { kind: 'user', userId: user.id, displayName: name } as Extract<Principal, { kind: 'user' }>;
  const workspaceId = await accountWorkspaceId(sql, principal);
  if (opts.connect !== false) await saveZernioConnection(user.id, KEY[name], []);
  const inLibrary = <T>(fn: () => Promise<T>) => withAccountWorkspace(sql, principal, fn);
  const publish = (platformId: PlatformId, hoursAgo: number, telemetry: PlatformTelemetryRow[] = emptyTelemetry(), id = `zn_${name}_${platformId}`) =>
    inLibrary(async () => {
      const value = { topicId: 1, format: 'crosspost-65s', updatedAt: iso(100), stage4: { manifest: { duration_sec: 65 } }, stage5: { generatedAt: iso(100), package: {} } };
      await sql`insert into studio.runs (workspace_id, topic_id, value, change_seq) values (${workspaceId}, 1, ${sql.json(value as never)}, 1)
        on conflict (workspace_id, topic_id) do update set value = excluded.value, deleted_at = null`;
      await sql`delete from studio.run_telemetry where workspace_id = ${workspaceId} and topic_id = 1`;
      for (const [i, row] of telemetry.entries()) {
        await sql`insert into studio.run_telemetry (workspace_id, topic_id, position, value) values (${workspaceId}, 1, ${i}, ${sql.json(row as never)})`;
      }
      await recordPublishReceipts(sql, 1, [{
        id, platform: 'TikTok', platformId, externalPostId: 'native_1', zernioPostId: `post_${name}`, status: 'published', publishedAt: iso(hoursAgo),
      } as PublishReceipt]);
    });
  const item = () => inLibrary(() => readItem(sql, 'run', 1));
  const row = async (platform: PlatformTelemetryRow['platform']) =>
    ((await item())?.value as ProductionRun).stage5!.telemetry.find((r) => r.platform === platform)!;
  return { user, publish, row, item };
}

const sweep = (sql: Sql, f: { fetchFn: FetchLike }, hoursLater = 0) => runTelemetrySweep(sql, { fetchFn: f.fetchFn, now: () => NOW + hoursLater * HOUR });

test('each post is read only with its own library owner key', async (t) => {
  const sql = await setup(t);
  const [alice, bob] = [await library(sql, 'alice'), await library(sql, 'bob')];
  await alice.publish('tiktok', 49);
  await bob.publish('tiktok', 49);
  const f = fake((url) => analytics('tiktok', { ...TIKTOK, views: url.searchParams.get('postId') === 'post_alice' ? 111 : 222 }));
  assert.deepEqual(await sweep(sql, f), { checked: 2, updated: 2, failed: 0 });
  assert.deepEqual(new Set(f.calls.map((c) => `${c.key} ${c.url.searchParams.get('postId')}`)), new Set([`${KEY.alice} post_alice`, `${KEY.bob} post_bob`]));
  assert.equal((await alice.row('TikTok')).views48h, 111);
  assert.equal((await bob.row('TikTok')).views48h, 222);
});

test('no key or a disabled owner means no request at all', async (t) => {
  const sql = await setup(t);
  const [alice, bob] = [await library(sql, 'alice', { connect: false }), await library(sql, 'bob')];
  await alice.publish('tiktok', 49);
  await bob.publish('tiktok', 49);
  await sql`update studio.users set status = 'disabled', disabled_at = now() where id = ${bob.user.id}`;
  const f = fake(() => assert.fail('no request expected'));
  assert.deepEqual(await sweep(sql, f), { checked: 0, updated: 0, failed: 0 });
});

test('nothing before 48h, counts at 48h, retention at 72h, then silence', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('tiktok', 47);
  let metrics = TIKTOK;
  const f = fake(() => analytics('tiktok', metrics));
  await sweep(sql, f);
  assert.equal(f.calls.length, 0);

  metrics = { ...TIKTOK, lastUpdated: iso(-0.5) };
  await sweep(sql, f, 1.5);
  assert.equal((await alice.row('TikTok')).views48h, 0, 'a sync from before the 48h mark is not used');

  metrics = { ...TIKTOK, lastUpdated: iso(-1.5) };
  await sweep(sql, f, 2);
  let row = await alice.row('TikTok');
  assert.deepEqual([row.views48h, row.likes, row.shares, row.saves, row.holdRate3sPct], [2000, 100, 20, 8, null]);

  metrics = { ...metrics, views: 9999 };
  await sweep(sql, f, 27);
  row = await alice.row('TikTok');
  assert.deepEqual([row.views48h, row.holdRate3sPct, row.passRate5sPct, row.avgViewedPct], [2000, 71, 60, 75], 'the 48h views stay');
  const { version, value } = (await alice.item())!;
  const problems = runSchema.safeParse(value).error?.issues.map((i) => i.path.join('.')) ?? [];
  assert.deepEqual(problems.filter((p) => p.includes('telemetry')), []);
  const calls = f.calls.length;
  await sweep(sql, f, 30);
  assert.equal(f.calls.length, calls);
  assert.equal((await alice.item())!.version, version);
});

test('platform gaps are null: Instagram 5s, Facebook saves, missing insights', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('instagram', 78);
  await sweep(sql, fake(() => analytics('instagram', { ...ZEROS, views: 500, likes: 9, shares: 4, saves: 0, reelsSkipRate: 32.5, igReelsAvgWatchTime: 13_000 })));
  const ig = await alice.row('IG Reels');
  assert.deepEqual([ig.holdRate3sPct, ig.passRate5sPct, ig.avgViewedPct, ig.saves], [67.5, null, 20, 0]);
  assert.ok(ig.retentionCollectedAt);

  await alice.publish('facebook', 78);
  const f = fake((url) => url.searchParams.get('postId') === 'post_alice' ? analytics('facebook', { ...ZEROS, views: 40, likes: 1 }) : {});
  await sweep(sql, f);
  const fb = await alice.row('FB Reels');
  assert.deepEqual([fb.views48h, fb.saves, fb.holdRate3sPct, fb.avgViewedPct, fb.retentionCollectedAt], [40, null, null, null, undefined]);
  await sweep(sql, f, 99);
  assert.ok((await alice.row('FB Reels')).retentionCollectedAt, 'gives up after 7 days');
});

test('YouTube: shares and retention come from its own reports and settle once final', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('youtube', 78);
  let provisionalSince: string | undefined = '2026-12-18';
  const f = fake((url) => {
    if (url.pathname.endsWith('/daily-views')) {
      return { provisionalSince, dailyViews: [{ views: 100, averageViewPercentage: 120, shares: 3 }, { views: 300, averageViewPercentage: 80, shares: 4 }, { views: 0, averageViewPercentage: 0, shares: 0 }] };
    }
    if (url.pathname.endsWith('/video-retention')) {
      return { durationSeconds: 60, retentionCurve: Array.from({ length: 100 }, (_, i) => ({ elapsedVideoTimeRatio: (i + 1) / 100, audienceWatchRatio: i < 4 ? 1.2 : 0.8 - i / 1000 })) };
    }
    return analytics('youtube', { ...ZEROS, views: 390, likes: 12 });
  });
  await sweep(sql, f);
  let row = await alice.row('YT Shorts');
  assert.deepEqual([row.views48h, row.shares, row.saves, row.holdRate3sPct, row.passRate5sPct, row.avgViewedPct], [390, 7, null, 79.6, 79.2, 90]);
  assert.equal(row.retentionCollectedAt, undefined);
  const detail = f.calls.find((c) => c.url.pathname.endsWith('/daily-views'))!.url.searchParams;
  assert.deepEqual([detail.get('videoId'), detail.get('fromDate'), detail.get('toDate')], ['native_1', '2026-12-16', '2026-12-18']);
  provisionalSince = undefined;
  await sweep(sql, f, 48);
  row = await alice.row('YT Shorts');
  assert.ok(row.retentionCollectedAt);
});

test('manual values survive and other rows are untouched', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  const before = emptyTelemetry().map((r) => (r.platform === 'TikTok' ? { ...r, views48h: 5, manualFields: ['views48h' as const] } : { ...r, views48h: 42 }));
  await alice.publish('tiktok', 80, before);
  await sweep(sql, fake(() => analytics('tiktok', TIKTOK)));
  const row = await alice.row('TikTok');
  assert.deepEqual([row.views48h, row.likes, row.holdRate3sPct], [5, 100, 71]);
  assert.equal((await alice.row('IG Reels')).views48h, 42);
});

test('pending, missing or failed analytics change nothing', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('tiktok', 60);
  const { version } = (await alice.item())!;
  const responses: (object | Response)[] = [
    analytics('tiktok', null), { ...analytics('tiktok', TIKTOK), platformAnalytics: [] }, {},
    { ...analytics('tiktok', TIKTOK), platformAnalytics: [{ platform: 'tiktok', syncStatus: 'pending', analytics: ZEROS }] },
    analytics('tiktok', { ...ZEROS, impressions: 30 }), analytics('tiktok', { ...TIKTOK, views: 'lots' }),
    Response.json({ error: 'x' }, { status: 404 }), Response.json({ error: 'x' }, { status: 500 }), new Response('not json'),
  ];
  for (const r of responses) await sweep(sql, fake(() => (r instanceof Response ? r.clone() : r)));
  assert.equal((await alice.item())!.version, version);
});

test('a receipt with a malformed date is ignored without stopping the sweep', async (t) => {
  const sql = await setup(t);
  const [alice, bob] = [await library(sql, 'alice'), await library(sql, 'bob')];
  await alice.publish('tiktok', 60);
  await bob.publish('tiktok', 60);
  await sql`update studio.publish_receipts set value = jsonb_set(value, '{publishedAt}', '"2026-99-99"') where receipt_id = 'zn_alice_tiktok'`;
  assert.deepEqual(await sweep(sql, fake(() => analytics('tiktok', TIKTOK))), { checked: 1, updated: 1, failed: 0 });
});

test('a rate limit stops that user for the sweep but not others', async (t) => {
  const sql = await setup(t);
  const [alice, bob] = [await library(sql, 'alice'), await library(sql, 'bob')];
  await alice.publish('tiktok', 60);
  await alice.publish('instagram', 60);
  await bob.publish('tiktok', 60);
  const f = fake((_url, key) => (key === KEY.alice ? Response.json({ error: 'slow down' }, { status: 429 }) : analytics('tiktok', TIKTOK)));
  assert.deepEqual(await sweep(sql, f), { checked: 2, updated: 1, failed: 1 });
  assert.equal(f.calls.filter((c) => c.key === KEY.alice).length, 1);
});

test('a TikTok draft published later is measured from when it went live', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('tiktok', 60);
  const f = fake(() => analytics('tiktok', TIKTOK, { publishedAt: iso(10) }));
  assert.deepEqual(await sweep(sql, f), { checked: 1, updated: 0, failed: 0 });
});

test('counts from outside the 48-96h window are never stored as 48h figures', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('tiktok', 200);
  await sweep(sql, fake(() => assert.fail('a post past the window needs no request')));
  await alice.publish('instagram', 90);
  for (const lastUpdated of [iso(85), undefined, 'garbage']) {
    await sweep(sql, fake(() => analytics('instagram', { ...TIKTOK, lastUpdated })));
  }
  assert.equal((await alice.row('IG Reels')).views48h, 0);
  await sweep(sql, fake(() => analytics('instagram', { ...TIKTOK, lastUpdated: iso(-8) })), 9);
  assert.equal((await alice.row('IG Reels')).views48h, 0);
});

test('a failing YouTube report neither blocks newer posts nor stays pending forever', async (t) => {
  const sql = await setup(t);
  const alice = await library(sql, 'alice');
  await alice.publish('youtube', 78);
  await alice.publish('tiktok', 60);
  const f = fake((url) => url.pathname.includes('/youtube/')
    ? Response.json({ error: 'no access' }, { status: 403 })
    : analytics(url.searchParams.get('postId') === 'post_alice' && f.calls.length === 1 ? 'youtube' : 'tiktok', { ...TIKTOK, retentionCurve: {} }));
  assert.equal((await sweep(sql, f)).updated, 2);
  assert.equal((await alice.row('YT Shorts')).views48h, 2000);
  assert.equal((await alice.row('TikTok')).views48h, 2000);
  await sweep(sql, fake((url) => (url.pathname.includes('/youtube/') ? Response.json({}, { status: 412 }) : analytics('youtube', TIKTOK))), 99);
  assert.ok((await alice.row('YT Shorts')).retentionCollectedAt);
});
