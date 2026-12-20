import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PublishingPackage } from '../src/types/pipeline';
import { getAdminSettings, updateCredential, updatePublishingSettings } from './adminSettings';
import { checkServiceConnectivity, isServiceCheckId, SERVICE_CHECK_IDS } from './connectivityChecker';
import { setLogDestination } from './logger';
import { publishEpisodeToAll, publishEpisodeToPlatform, type FetchLike } from './publishers';
import { mutateAdminSettings } from './adminSettingsStore';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';

const ENV_KEYS = [
  'DATA_DIR',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'DASHSCOPE_API_KEY',
  'MOONSHOT_API_KEY',
  'ZHIPU_API_KEY',
  'MINIMAX_API_KEY',
  'ELEVENLABS_API_KEY',
  'DEEPGRAM_API_KEY',
  'RUNWAYML_API_SECRET',
  'YOUTUBE_CLIENT_ID',
  'YOUTUBE_CLIENT_SECRET',
  'YOUTUBE_REFRESH_TOKEN',
  'TIKTOK_CLIENT_KEY',
  'TIKTOK_CLIENT_SECRET',
  'TIKTOK_ACCESS_TOKEN',
  'TIKTOK_REFRESH_TOKEN',
  'IG_ACCESS_TOKEN',
  'IG_BUSINESS_ACCOUNT_ID',
  'FB_PAGE_ACCESS_TOKEN',
  'FB_PAGE_ID',
  'META_PAGE_ACCESS_TOKEN',
  'ZERNIO_API_KEY',
  'MCP_API_TOKEN',
] as const;

async function withIsolatedAdminEnv(fn: (dir: string, mp4Path: string) => Promise<void>) {
  const cleanups: (() => Promise<void> | void)[] = [];
  await useAdminSettingsTestDatabase({ after: (f) => { cleanups.push(f); } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-pub-test-'));
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.DATA_DIR = dir;
  const mp4Path = path.join(dir, 'VID_013_master.mp4');
  fs.writeFileSync(mp4Path, Buffer.from('0000ftypisom-mock-video-payload-bytes'));
  try {
    await fn(dir, mp4Path);
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
    for (const cleanup of cleanups) await cleanup();
  }
}


const HEX_A = '0123456789abcdef01234567';
const HEX_B = 'abcdefabcdefabcdefabcdef';

test('zernio transport defaults to direct without an environment key', async () => {
  await withIsolatedAdminEnv(async () => {
    const settings = getAdminSettings();
    assert.equal(settings.publishing.transport, 'direct');
    assert.deepEqual(settings.publishing.zernioAccountIds, {});
    assert.deepEqual(settings.platformReadiness, { youtube: false, tiktok: false, instagram: false, facebook: false });
  });
});

test('ZERNIO_API_KEY in the environment defaults transport to zernio and readies all platforms', async () => {
  await withIsolatedAdminEnv(async () => {
    process.env.ZERNIO_API_KEY = 'zn-key-1234567890';
    const settings = getAdminSettings();
    assert.equal(settings.publishing.transport, 'zernio');
    assert.equal(settings.credentials.zernio, 'environment');
    assert.deepEqual(settings.platformReadiness, { youtube: true, tiktok: true, instagram: true, facebook: true });
  });
});

test('a saved transport wins over the environment default', async () => {
  await withIsolatedAdminEnv(async () => {
    process.env.ZERNIO_API_KEY = 'zn-key-1234567890';
    assert.equal(await updatePublishingSettings({ transport: 'direct' }), true);
    assert.equal(getAdminSettings().publishing.transport, 'direct');
    assert.deepEqual(getAdminSettings().platformReadiness, { youtube: false, tiktok: false, instagram: false, facebook: false });
  });
});

test('invalid transport and zernioAccountIds are rejected', async () => {
  await withIsolatedAdminEnv(async () => {
    const bad: unknown[] = [
      { transport: 'ayrshare' },
      { zernioAccountIds: { youtube: 'XYZ' } },
      { zernioAccountIds: { youtube: HEX_A.toUpperCase() } },
      { zernioAccountIds: { linkedin: HEX_A } },
      { zernioAccountIds: 'nope' },
      { zernioAccountIds: { youtube: 42 } },
    ];
    for (const input of bad) assert.equal(await updatePublishingSettings(input), false, JSON.stringify(input));
  });
});

test('zernioAccountIds merge per platform and an empty string clears one platform', async () => {
  await withIsolatedAdminEnv(async () => {
    assert.equal(await updatePublishingSettings({ zernioAccountIds: { youtube: HEX_A } }), true);
    assert.equal(await updatePublishingSettings({ zernioAccountIds: { tiktok: HEX_B } }), true);
    assert.deepEqual(getAdminSettings().publishing.zernioAccountIds, { youtube: HEX_A, tiktok: HEX_B });
    assert.equal(await updatePublishingSettings({ zernioAccountIds: { youtube: '' } }), true);
    assert.deepEqual(getAdminSettings().publishing.zernioAccountIds, { tiktok: HEX_B });
  });
});

test('legacy and tampered saved publishing settings load without error', async () => {
  await withIsolatedAdminEnv(async () => {
    assert.equal(await mutateAdminSettings(() => ({
      publishing: { youtubeDefaultPrivacy: 'private', tiktokDefaultMode: 'inbox_draft', instagramUserId: '', facebookPageId: '', metaGraphVersion: 'v21.0' },
    })), true);
    const legacy = getAdminSettings().publishing;
    assert.equal(legacy.transport, 'direct');
    assert.equal(legacy.youtubeDefaultPrivacy, 'private');
    assert.deepEqual(legacy.zernioAccountIds, {});

    assert.equal(await mutateAdminSettings(() => ({
      publishing: {
        transport: 'bogus', zernioAccountIds: { youtube: 'bad', tiktok: HEX_B },
        youtubeDefaultPrivacy: 'unlisted', tiktokDefaultMode: 'inbox_draft', instagramUserId: '', facebookPageId: '', metaGraphVersion: 'v21.0',
      },
    })), true);
    const tampered = getAdminSettings().publishing;
    assert.equal(tampered.transport, 'direct');
    assert.deepEqual(tampered.zernioAccountIds, { tiktok: HEX_B });
  });
});

// ---------------------------------------------------------------------------------------------
// Adapter tests: every request goes through a fake fetch that throws on anything unexpected.
// ---------------------------------------------------------------------------------------------

const ZN_KEY = 'zn-key-1234567890';
const API = 'https://zernio.com/api/v1';
const PUBLIC_URL = 'https://media.zernio.com/temp/x.mp4';
const UPLOAD_URL = 'https://acct.r2.cloudflarestorage.com/temp/x?sig=1';
const POLL = { intervalMs: 0, timeoutMs: 1_000 };

const PKG: PublishingPackage = {
  tiktok: { caption: 'BNPL debt trap math explained in 64 seconds. #personalfinance', pinnedComment: 'Q?' },
  youtubeShorts: {
    title: 'Why 0% Pay-in-4 Quietly Triggers $34 Overdraft Fees',
    description: 'Clean math breakdown of stacked bi-weekly installments.',
    relatedVideoLink: 'Playlist: Debt & Credit Traps',
  },
  instagramReels: { caption: 'Send this to a friend.', coverFrameSpec: 'x' },
  facebookReels: { caption: 'The hidden cash-flow math.', fastTrackSlotDay: 7 },
};

interface Recorded { url: string; method: string; headers: Record<string, string>; body: unknown }

interface FakeOptions {
  accounts?: Record<string, { _id: string; platform: string; isActive?: boolean }[]>;
  presign?: { uploadUrl: string; publicUrl: string };
  targetStatus?: string;
  errorMessage?: string;
  postStatusCode?: number;
  finalStatus?: string;
}

function fakeZernio(opts: FakeOptions = {}): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const posts = new Map<string, { platform: string }>();
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const method = init?.method ?? 'GET';
    let body: unknown = init?.body;
    if (typeof body === 'string') body = JSON.parse(body);
    calls.push({ url, method, headers, body });
    if (url === `${API}/media/presign`) {
      return Response.json(opts.presign ?? { uploadUrl: UPLOAD_URL, publicUrl: PUBLIC_URL });
    }
    if (url === UPLOAD_URL && method === 'PUT') return new Response(null, { status: 200 });
    if (url.startsWith(`${API}/accounts`)) {
      const platform = new URL(url).searchParams.get('platform') ?? '';
      return Response.json({ accounts: opts.accounts?.[platform] ?? [{ _id: 'a'.repeat(24), platform, isActive: true }] });
    }
    if (url === `${API}/posts` && method === 'POST') {
      if (opts.postStatusCode) return Response.json({ error: 'nope' }, { status: opts.postStatusCode });
      const platform = (body as { platforms: { platform: string }[] }).platforms[0].platform;
      const id = `post_${platform}`;
      posts.set(id, { platform });
      const status = opts.targetStatus ?? 'published';
      return Response.json({ post: { _id: id, status, platforms: [targetFor(platform, status, opts)] } });
    }
    const postMatch = /^https:\/\/zernio\.com\/api\/v1\/posts\/(.+)$/.exec(url);
    if (postMatch && method === 'GET') {
      const post = posts.get(postMatch[1]);
      if (!post) throw new Error(`unknown post ${postMatch[1]}`);
      const status = opts.finalStatus ?? 'published';
      return Response.json({ post: { _id: postMatch[1], status, platforms: [targetFor(post.platform, status, opts)] } });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  };
  return { fetch: fetchImpl, calls };
}

function targetFor(platform: string, status: string, opts: FakeOptions) {
  return {
    platform,
    status,
    platformPostId: status === 'published' ? `ext_${platform}` : undefined,
    platformPostUrl: status === 'published' ? `https://example.com/${platform}/1` : undefined,
    errorMessage: status === 'failed' ? opts.errorMessage : undefined,
  };
}

const baseInput = (mp4Path: string) => ({ topicCode: '013', filename: 'VID_013_master.mp4', filePath: mp4Path, pkg: PKG });

async function setupZernio(): Promise<void> {
  await updateCredential('zernio', ZN_KEY);
  assert.equal(await updatePublishingSettings({ transport: 'zernio' }), true);
}

const postBodies = (calls: Recorded[]) => calls.filter((c) => c.url === `${API}/posts` && c.method === 'POST').map((c) => c.body as Record<string, unknown>);

test('P1 publishes all four platforms with one upload and one post per platform', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    assert.equal(await updatePublishingSettings({ zernioAccountIds: { youtube: HEX_A } }), true);
    const fake = fakeZernio();
    const outcomes = await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['youtube', 'tiktok', 'instagram', 'facebook'] }, fake.fetch, undefined, POLL);
    assert.deepEqual(outcomes.map((o) => o.ok), [true, true, true, true], JSON.stringify(outcomes));

    assert.equal(fake.calls.filter((c) => c.url === `${API}/media/presign`).length, 1);
    const puts = fake.calls.filter((c) => c.method === 'PUT');
    assert.equal(puts.length, 1);
    assert.equal(puts[0].headers.Authorization, undefined);
    assert.equal(puts[0].headers['Content-Type'], 'video/mp4');
    assert.deepEqual(Buffer.from(puts[0].body as Uint8Array), fs.readFileSync(mp4Path));
    for (const call of fake.calls) {
      if (call.url.startsWith(`${API}/`)) assert.equal(call.headers.Authorization, `Bearer ${ZN_KEY}`);
      else assert.equal(call.headers.Authorization, undefined);
    }
    assert.ok(!fake.calls.some((c) => c.url.startsWith(`${API}/accounts`) && c.url.includes('youtube')));

    const bodies = postBodies(fake.calls);
    assert.equal(bodies.length, 4);
    const byPlatform = Object.fromEntries(bodies.map((b) => [(b.platforms as { platform: string }[])[0].platform, b]));
    const target = (p: string) => (byPlatform[p].platforms as { accountId: string; platformSpecificData: unknown }[])[0];
    assert.equal(byPlatform.youtube.content, `${PKG.youtubeShorts.description}\n\nRelated: ${PKG.youtubeShorts.relatedVideoLink}`);
    assert.equal(byPlatform.youtube.publishNow, true);
    assert.deepEqual(byPlatform.youtube.mediaItems, [{ type: 'video', url: PUBLIC_URL }]);
    assert.equal(target('youtube').accountId, HEX_A);
    assert.deepEqual(target('youtube').platformSpecificData, { title: PKG.youtubeShorts.title, visibility: 'unlisted', categoryId: '27', madeForKids: false });
    assert.deepEqual(target('tiktok').platformSpecificData, {
      draft: true, allowComment: true, allowDuet: true, allowStitch: true, contentPreviewConfirmed: true, expressConsentGiven: true, commercialContentType: 'none',
    });
    assert.deepEqual(target('instagram').platformSpecificData, { shareToFeed: true });
    assert.deepEqual(target('facebook').platformSpecificData, { contentType: 'reel' });

    const receipts = Object.fromEntries(outcomes.map((o) => [o.platformId, o.receipt!]));
    assert.equal(receipts.youtube.status, 'unlisted_checking');
    assert.equal(receipts.youtube.url, 'https://example.com/youtube/1');
    assert.equal(receipts.youtube.externalPostId, 'ext_youtube');
    assert.equal(receipts.tiktok.status, 'draft');
    assert.equal(receipts.instagram.status, 'published');
    assert.equal(receipts.facebook.status, 'published');
    for (const r of Object.values(receipts)) {
      assert.match(r.message ?? '', /Zernio/);
      assert.match(r.message ?? '', new RegExp(`post_${r.platformId}`));
    }
  });
});

test('P2 account resolution reports zero and multiple active accounts', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    const none = await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['youtube'] },
      fakeZernio({ accounts: { youtube: [] } }).fetch, undefined, POLL);
    assert.equal(none[0].ok, false);
    assert.match(none[0].error ?? '', /Connect a YouTube account in the Zernio dashboard/);
    const two = await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['youtube'] },
      fakeZernio({ accounts: { youtube: [{ _id: 'a'.repeat(24), platform: 'youtube' }, { _id: 'b'.repeat(24), platform: 'youtube' }] } }).fetch, undefined, POLL);
    assert.match(two[0].error ?? '', /several YouTube accounts in Zernio/);
  });
});

test('P3 failures map to safe messages and never echo the key', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    const run = async (opts: FakeOptions) =>
      (await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['facebook'] }, fakeZernio(opts).fetch, undefined, POLL))[0];
    const failed = await run({ targetStatus: 'failed', errorMessage: `Video too long ${ZN_KEY}` });
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? '', /Video too long/);
    assert.ok(!(failed.error ?? '').includes(ZN_KEY));
    assert.match((await run({ postStatusCode: 401 })).error ?? '', /Zernio rejected the API key/);
    assert.match((await run({ postStatusCode: 429 })).error ?? '', /rate limit/);
    assert.match((await run({ postStatusCode: 402 })).error ?? '', /plan or quota/);
    assert.match((await run({ postStatusCode: 403 })).error ?? '', /plan or quota/);
  });
});

test('P4 untrusted presign hosts are rejected before any upload', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    const a = fakeZernio({ presign: { uploadUrl: 'http://169.254.169.254/latest', publicUrl: PUBLIC_URL } });
    const first = await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['instagram'] }, a.fetch, undefined, POLL);
    assert.match(first[0].error ?? '', /unexpected upload host/);
    assert.equal(a.calls.filter((c) => c.method === 'PUT').length, 0);
    const b = fakeZernio({ presign: { uploadUrl: UPLOAD_URL, publicUrl: 'https://evil.example/x.mp4' } });
    const second = await publishEpisodeToAll({ ...baseInput(mp4Path), platforms: ['instagram'] }, b.fetch, undefined, POLL);
    assert.match(second[0].error ?? '', /unexpected upload host/);
    assert.equal(b.calls.filter((c) => c.method === 'PUT').length, 0);
  });
});

test('P5 mode mapping per platform', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    const one = async (platformId: 'youtube' | 'tiktok' | 'instagram' | 'facebook', extra: { mode?: 'draft' | 'unlisted' | 'publish'; durationSec?: number }, fake = fakeZernio()) => {
      const receipt = await publishEpisodeToPlatform(platformId, { ...baseInput(mp4Path), ...extra }, fake.fetch, undefined, { poll: POLL });
      return { receipt, bodies: postBodies(fake.calls) };
    };
    const psd = (b: Record<string, unknown>) => (b.platforms as { platformSpecificData: Record<string, unknown> }[])[0].platformSpecificData;

    const pub = await one('tiktok', { mode: 'publish' });
    assert.equal(psd(pub.bodies[0]).privacyLevel, 'PUBLIC_TO_EVERYONE');
    assert.ok(!('draft' in psd(pub.bodies[0])));
    assert.equal(pub.receipt.status, 'published');

    const priv = await one('tiktok', { mode: 'unlisted' });
    assert.equal(psd(priv.bodies[0]).draft, true);
    assert.equal(priv.receipt.status, 'draft');
    assert.match(priv.receipt.message ?? '', /drafts/);
    assert.match(priv.receipt.message ?? '', /only post videos publicly/);

    const short = await one('tiktok', { durationSec: 45 });
    assert.match(short.receipt.message ?? '', /Creator Rewards/);

    const igFake = fakeZernio();
    await assert.rejects(
      publishEpisodeToPlatform('instagram', { ...baseInput(mp4Path), mode: 'draft' }, igFake.fetch, undefined, { poll: POLL }),
      /Instagram has no draft mode via Zernio/,
    );
    assert.equal(igFake.calls.length, 0);

    const fb = await one('facebook', { mode: 'draft' });
    assert.deepEqual(psd(fb.bodies[0]), { contentType: 'reel', facebookSettings: { draft: true } });
    assert.equal(fb.receipt.status, 'draft');

    const yt = await one('youtube', { mode: 'publish' });
    assert.equal(psd(yt.bodies[0]).visibility, 'public');
    assert.equal(yt.receipt.status, 'published');
  });
});

test('P6 a post still processing at the poll timeout returns a receipt without a url', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    const fake = fakeZernio({ targetStatus: 'processing' });
    const receipt = await publishEpisodeToPlatform('tiktok', baseInput(mp4Path), fake.fetch, undefined, { poll: { intervalMs: 0, timeoutMs: 0 } });
    assert.equal(receipt.status, 'draft');
    assert.equal(receipt.url, undefined);
    assert.match(receipt.message ?? '', /still processing/);
    assert.ok(!fake.calls.some((c) => c.method === 'GET' && c.url.includes('/posts/')));
  });
});

test('P7 direct transport never touches zernio even when the credential exists', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await updateCredential('zernio', ZN_KEY);
    assert.equal(await updatePublishingSettings({ transport: 'direct' }), true);
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');
    const urls: string[] = [];
    const fetchFn: FetchLike = async (input) => {
      urls.push(String(input));
      throw new Error('stop');
    };
    await assert.rejects(publishEpisodeToPlatform('youtube', baseInput(mp4Path), fetchFn));
    assert.deepEqual(urls, ['https://oauth2.googleapis.com/token']);
  });
});

test('P8 provider logs carry provider zernio and never the key', async (context) => {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  context.after(() => setLogDestination('stdout'));
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await setupZernio();
    await publishEpisodeToPlatform('instagram', baseInput(mp4Path), fakeZernio().fetch, undefined, { poll: POLL });
    const all = lines.join('');
    assert.match(all, /"provider":"zernio"/);
    assert.ok(!all.includes(ZN_KEY), 'api key leaked into logs');
  });
});

test('C1-C5 zernio connectivity check', async () => {
  await withIsolatedAdminEnv(async () => {
    const noNet: FetchLike = async () => { throw new Error('no network expected'); };
    const missing = await checkServiceConnectivity('zernio', noNet);
    assert.equal(missing.status, 'missing_credentials');

    await updateCredential('zernio', ZN_KEY);
    const seen: Recorded[] = [];
    const respond = (response: () => Response): FetchLike => async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? 'GET', headers: init?.headers as Record<string, string>, body: undefined });
      return response();
    };
    const ok = await checkServiceConnectivity('zernio', respond(() => Response.json({ accounts: [
      { _id: 'a'.repeat(24), platform: 'youtube', isActive: true },
      { _id: 'b'.repeat(24), platform: 'tiktok', isActive: true },
      { _id: 'c'.repeat(24), platform: 'tiktok', isActive: true },
    ] })));
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 'connected');
    assert.equal(ok.accountLabel, 'youtube, tiktok');
    assert.equal(seen[0].url, `${API}/accounts`);
    assert.equal(seen[0].headers.Authorization, `Bearer ${ZN_KEY}`);

    const empty = await checkServiceConnectivity('zernio', respond(() => Response.json({ accounts: [] })));
    assert.equal(empty.ok, true);
    assert.match(empty.message, /Connect .*accounts in the Zernio dashboard/);

    const denied = await checkServiceConnectivity('zernio', respond(() => Response.json({ error: 'x' }, { status: 401 })));
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 'auth_failed');
    assert.equal((await checkServiceConnectivity('zernio', noNet)).status, 'unreachable');

    assert.equal(isServiceCheckId('zernio'), true);
    assert.ok(SERVICE_CHECK_IDS.includes('zernio'));
  });
});
