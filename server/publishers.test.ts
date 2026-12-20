import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PublishingPackage } from '../src/types/pipeline';
import { getAdminSettings, updateCredential, updatePublishingSettings } from './adminSettings';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import { checkMultipleServices, checkServiceConnectivity } from './connectivityChecker';
import { setLogDestination } from './logger';
import { runWithContext } from './requestContext';
import { publishEpisodeToAll, publishEpisodeToPlatform, type FetchLike } from './publishers';

const SAMPLE_PACKAGE: PublishingPackage = {
  tiktok: {
    caption: 'BNPL debt trap math explained in 64 seconds. #personalfinance',
    pinnedComment: 'Have you ever stacked 3+ pay-in-4 plans at once?',
  },
  youtubeShorts: {
    title: 'Why 0% Pay-in-4 Quietly Triggers $34 Overdraft Fees',
    description: 'Clean math breakdown of stacked bi-weekly installments.',
    relatedVideoLink: 'Playlist: Debt & Credit Traps',
  },
  instagramReels: {
    caption: 'Send this to a friend before their next 4-part checkout split.',
    coverFrameSpec: 'Centered 1:1 crop of checkout vault headline.',
  },
  facebookReels: {
    caption: 'The hidden cash-flow math behind stacked 0% installments.',
    fastTrackSlotDay: 7,
  },
};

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

test('publishing settings validation and platformReadiness computation', async () => {
  await withIsolatedAdminEnv(async () => {
    const initial = getAdminSettings();
    assert.deepEqual(initial.platformReadiness, {
      youtube: false,
      tiktok: false,
      instagram: false,
      facebook: false,
    });

    // Reject non-numeric IG ID or malformed Graph version
    assert.equal(await updatePublishingSettings({ instagramUserId: 'not-a-number' }), false);
    assert.equal(await updatePublishingSettings({ metaGraphVersion: 'v2' }), false);

    assert.equal(
      await updatePublishingSettings({
        instagramUserId: '17841400008460056',
        facebookPageId: '104291837462519',
        youtubeDefaultPrivacy: 'unlisted',
        tiktokDefaultMode: 'inbox_draft',
        metaGraphVersion: 'v21.0',
      }),
      true,
    );

    await updateCredential('youtubeClientId', 'yt-client-id-1234');
    await updateCredential('youtubeClientSecret', 'yt-client-secret-1234');
    await updateCredential('youtubeRefreshToken', 'yt-refresh-token-1234');
    await updateCredential('tiktokAccessToken', 'tt-access-token-1234');
    await updateCredential('instagramAccessToken', 'ig-access-token-1234');
    await updateCredential('facebookPageAccessToken', 'fb-page-token-1234');

    const ready = getAdminSettings();
    assert.deepEqual(ready.platformReadiness, {
      youtube: true,
      tiktok: true,
      instagram: true,
      facebook: true,
    });
  });
});

test('checkServiceConnectivity verifies all 10 services and flags zero-credit Runway quota', async () => {
  await withIsolatedAdminEnv(async () => {
    // Missing credentials report missing_credentials without making network calls
    let networkCalls = 0;
    const noNetFetch: FetchLike = async () => {
      networkCalls += 1;
      throw new Error('should not call network');
    };
    const missingYt = await checkServiceConnectivity('youtube', noNetFetch);
    assert.equal(missingYt.ok, false);
    assert.equal(missingYt.status, 'missing_credentials');
    assert.equal(networkCalls, 0);

    // Configure all credentials & account IDs
    await updateCredential('gemini', 'gem-key-12345678');
    await updateCredential('anthropic', 'sk-ant-12345678');
    await updateCredential('openai', 'sk-openai-12345678');
    await updateCredential('openrouter', 'sk-or-12345678');
    await updateCredential('deepseek', 'sk-ds-12345678');
    await updateCredential('qwen', 'sk-qw-12345678');
    await updateCredential('moonshot', 'sk-ms-12345678');
    await updateCredential('zhipu', 'zp-key-12345678');
    await updateCredential('minimax', 'mm-key-12345678');
    await updateCredential('elevenlabs', 'el-key-12345678');
    await updateCredential('deepgram', 'dg-key-12345678');
    await updateCredential('runway', 'rw-key-12345678');
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');
    await updateCredential('tiktokClientKey', 'tt-key-12345678');
    await updateCredential('tiktokClientSecret', 'tt-sec-12345678');
    await updateCredential('tiktokAccessToken', 'tt-expired-token');
    await updateCredential('tiktokRefreshToken', 'tt-ref-12345678');
    await updateCredential('instagramAccessToken', 'ig-tok-12345678');
    await updateCredential('facebookPageAccessToken', 'fb-tok-12345678');
    await updateCredential('mcp', 'mcp-secret-12345678');
    await updatePublishingSettings({
      instagramUserId: '17841400008460056',
      facebookPageId: '104291837462519',
      metaGraphVersion: 'v21.0',
    });

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models')) {
        assert.equal(headers.get('x-goog-api-key'), 'gem-key-12345678');
        return Response.json({ models: [{ name: 'models/gemini-4-carbon' }, { name: 'models/gemini-3.8-flash-lite-tts' }] });
      }
      if (url === 'https://api.openai.com/v1/models') {
        assert.equal(headers.get('authorization'), 'Bearer sk-openai-12345678');
        return Response.json({ data: [{ id: 'gpt-6.2-sol' }] });
      }
      if (url === 'https://api.anthropic.com/v1/models') {
        assert.equal(headers.get('x-api-key'), 'sk-ant-12345678');
        assert.equal(headers.get('anthropic-version'), '2023-06-01');
        return Response.json({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }] });
      }
      if (url === 'https://openrouter.ai/api/v1/key') {
        assert.equal(headers.get('authorization'), 'Bearer sk-or-12345678');
        return Response.json({ data: { label: 'Studio Key', limit_remaining: 42.5 } });
      }
      if (url === 'https://api.deepseek.com/v1/models') {
        assert.equal(headers.get('authorization'), 'Bearer sk-ds-12345678');
        return Response.json({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] });
      }
      if (url === 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models') {
        assert.equal(headers.get('authorization'), 'Bearer sk-qw-12345678');
        return Response.json({ data: [{ id: 'qwen-plus' }, { id: 'qwen-max' }] });
      }
      if (url === 'https://api.moonshot.ai/v1/models') {
        assert.equal(headers.get('authorization'), 'Bearer sk-ms-12345678');
        return Response.json({ data: [{ id: 'kimi-k2.5' }] });
      }
      if (url === 'https://api.z.ai/api/paas/v4/models') {
        assert.equal(headers.get('authorization'), 'Bearer zp-key-12345678');
        return Response.json({ data: [{ id: 'glm-4.7' }] });
      }
      if (url === 'https://api.minimax.io/v1/models') {
        assert.equal(headers.get('authorization'), 'Bearer mm-key-12345678');
        return Response.json({ data: [{ id: 'MiniMax-M4' }] });
      }
      if (url === 'https://api.elevenlabs.io/v1/user/subscription') {
        assert.equal(headers.get('xi-api-key'), 'el-key-12345678');
        return Response.json({ tier: 'creator', character_count: 10_000, character_limit: 100_000 });
      }
      if (url === 'https://api.deepgram.com/v1/projects') {
        assert.equal(headers.get('authorization'), 'Token dg-key-12345678');
        return Response.json({ projects: [{ name: 'MustangMation Studio' }] });
      }
      if (url === 'https://api.dev.runwayml.com/v1/organization') {
        assert.equal(headers.get('x-runway-version'), '2024-11-06');
        return Response.json({ creditBalance: 0 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'yt-fresh-access' });
      }
      if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
        assert.equal(headers.get('authorization'), 'Bearer yt-fresh-access');
        return Response.json({ items: [{ snippet: { title: 'MustangMation Money' } }] });
      }
      if (url === 'https://open.tiktokapis.com/v2/post/publish/creator_info/query/') {
        if (headers.get('authorization') === 'Bearer tt-expired-token') {
          return new Response('unauthorized', { status: 401 });
        }
        assert.equal(headers.get('authorization'), 'Bearer tt-refreshed-access');
        return Response.json({
          data: { creator_username: 'mustangmation', max_video_post_duration_sec: 600 },
          error: { code: 'ok' },
        });
      }
      if (url === 'https://open.tiktokapis.com/v2/oauth/token/') {
        return Response.json({ access_token: 'tt-refreshed-access' });
      }
      if (url.startsWith('https://graph.facebook.com/v21.0/17841400008460056')) {
        return Response.json({ id: '17841400008460056', username: 'mustangmation_ig', account_type: 'BUSINESS' });
      }
      if (url.startsWith('https://graph.facebook.com/v21.0/104291837462519')) {
        return Response.json({ id: '104291837462519', name: 'MustangMation Studio Page' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const results = await checkMultipleServices(
      [
        'gemini', 'anthropic', 'openai', 'openrouter',
        'deepseek', 'qwen', 'moonshot', 'zhipu', 'minimax',
        'elevenlabs', 'deepgram', 'runway',
        'youtube', 'tiktok', 'instagram', 'facebook', 'mcp',
      ],
      mockFetch,
    );
    const byId = Object.fromEntries(results.map((r) => [r.service, r]));

    assert.equal(byId.gemini.ok, true);
    assert.equal(byId.anthropic.ok, true);
    assert.equal(byId.anthropic.accountLabel, '2 models visible');
    assert.equal(byId.openai.ok, true);
    assert.equal(byId.openrouter.ok, true);
    assert.match(byId.openrouter.message, /\$42\.50 remaining/);
    assert.equal(byId.deepseek.ok, true);
    assert.equal(byId.qwen.ok, true);
    assert.equal(byId.moonshot.ok, true);
    assert.equal(byId.zhipu.ok, true);
    assert.equal(byId.minimax.ok, true);
    assert.equal(byId.elevenlabs.ok, true);
    assert.match(byId.elevenlabs.message, /90,000 chars remaining/);
    assert.equal(byId.deepgram.accountLabel, 'MustangMation Studio');
    assert.equal(byId.runway.ok, false);
    assert.equal(byId.runway.status, 'no_quota');
    assert.equal(byId.youtube.ok, true);
    assert.equal(byId.youtube.accountLabel, 'MustangMation Money');
    assert.equal(byId.tiktok.ok, true);
    assert.equal(byId.tiktok.accountLabel, '@mustangmation');
    assert.equal(byId.instagram.ok, true);
    assert.equal(byId.instagram.accountLabel, '@mustangmation_ig');
    assert.equal(byId.facebook.ok, true);
    assert.equal(byId.facebook.accountLabel, 'MustangMation Studio Page');
    assert.equal(byId.mcp.ok, true);
  });
});

test('one-click official publishers upload to YouTube, TikTok, Instagram Reels, and Facebook Reels', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');
    await updateCredential('tiktokAccessToken', 'tt-tok-12345678');
    await updateCredential('instagramAccessToken', 'ig-tok-12345678');
    await updateCredential('facebookPageAccessToken', 'fb-tok-12345678');
    await updatePublishingSettings({
      instagramUserId: '17841400008460056',
      facebookPageId: '104291837462519',
      youtubeDefaultPrivacy: 'unlisted',
      tiktokDefaultMode: 'inbox_draft',
      metaGraphVersion: 'v21.0',
    });

    let igPollCount = 0;
    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      // YouTube OAuth + Resumable Init + Binary PUT
      if (url === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'yt-live-token' });
      }
      if (url === 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc123') {
        assert.equal(init?.method, 'PUT');
        return Response.json({ id: 'ytVid999' });
      }
      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.status.privacyStatus, 'unlisted');
        return new Response(null, {
          status: 200,
          headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc123' },
        });
      }

      // TikTok Inbox Draft Init + Chunk PUT
      if (url === 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/') {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.source_info.source, 'FILE_UPLOAD');
        return Response.json({
          data: { publish_id: 'v_inbox_001', upload_url: 'https://open-upload.tiktokapis.com/video/?upload_id=1' },
          error: { code: 'ok' },
        });
      }
      if (url === 'https://open-upload.tiktokapis.com/video/?upload_id=1') {
        const headers = new Headers(init?.headers);
        assert.match(headers.get('content-range') ?? '', /^bytes 0-/);
        return new Response(null, { status: 201 });
      }

      // Instagram Reels 4-step resumable
      if (url === 'https://graph.facebook.com/v21.0/17841400008460056/media') {
        return Response.json({ id: 'ig_container_42', uri: 'https://rupload.facebook.com/ig-api-upload/v21.0/ig_container_42' });
      }
      if (url === 'https://rupload.facebook.com/ig-api-upload/v21.0/ig_container_42') {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('authorization'), 'OAuth ig-tok-12345678');
        return Response.json({ success: true });
      }
      if (url === 'https://graph.facebook.com/v21.0/ig_container_42?fields=status_code') {
        igPollCount += 1;
        return Response.json({ status_code: igPollCount === 1 ? 'IN_PROGRESS' : 'FINISHED' });
      }
      if (url === 'https://graph.facebook.com/v21.0/17841400008460056/media_publish') {
        return Response.json({ id: 'ig_published_777' });
      }

      // Facebook Reels 3-step resumable
      if (url === 'https://graph.facebook.com/v21.0/104291837462519/video_reels') {
        const body = JSON.parse(String(init?.body));
        if (body.upload_phase === 'start') {
          return Response.json({
            video_id: 'fb_reel_888',
            upload_url: 'https://rupload.facebook.com/video-upload/v21.0/fb_reel_888',
          });
        }
        assert.equal(body.upload_phase, 'finish');
        assert.equal(body.video_state, 'PUBLISHED');
        return Response.json({ success: true });
      }
      if (url === 'https://rupload.facebook.com/video-upload/v21.0/fb_reel_888') {
        return Response.json({ success: true });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const outcomes = await publishEpisodeToAll(
      {
        topicCode: '013',
        filename: 'VID_013_master.mp4',
        filePath: mp4Path,
        pkg: SAMPLE_PACKAGE,
        durationSec: 55,
      },
      mockFetch,
      { maxAttempts: 3, intervalMs: 0 },
    );

    assert.equal(outcomes.length, 4);
    assert.ok(outcomes.every((o) => o.ok), `Expected all 4 platforms to succeed: ${JSON.stringify(outcomes)}`);

    const byPlatform = Object.fromEntries(outcomes.map((o) => [o.platformId, o.receipt!]));
    assert.equal(byPlatform.youtube.externalPostId, 'ytVid999');
    assert.equal(byPlatform.youtube.status, 'unlisted_checking');
    assert.equal(byPlatform.youtube.url, 'https://youtube.com/shorts/ytVid999');

    assert.equal(byPlatform.tiktok.externalPostId, 'v_inbox_001');
    assert.equal(byPlatform.tiktok.status, 'draft');
    assert.match(byPlatform.tiktok.message ?? '', /not Creator Rewards Program eligible/);

    assert.equal(byPlatform.instagram.externalPostId, 'ig_published_777');
    assert.equal(byPlatform.instagram.status, 'published');
    assert.equal(igPollCount, 2);

    assert.equal(byPlatform.facebook.externalPostId, 'fb_reel_888');
    assert.equal(byPlatform.facebook.url, 'https://www.facebook.com/reel/fb_reel_888');
  });
});

test('publishers reject untrusted upload redirect hosts to prevent SSRF', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');

    const hostileFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'yt-live-token' });
      }
      return new Response(null, {
        status: 200,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      });
    };

    await assert.rejects(
      publishEpisodeToPlatform(
        'youtube',
        { topicCode: '013', filename: 'VID_013_master.mp4', filePath: mp4Path, pkg: SAMPLE_PACKAGE },
        hostileFetch,
      ),
      /unexpected upload host/i,
    );
  });
});

test('failed publish outcomes carry the request correlationId', async () => {
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');
    const CID = '44444444-4444-4444-8444-444444444444';
    const failingFetch: FetchLike = async () => { throw new Error('network down'); };
    const outcomes = await runWithContext({ correlationId: CID, user: 'tester' }, () =>
      publishEpisodeToAll(
        { topicCode: '013', filename: 'VID_013_master.mp4', filePath: mp4Path, pkg: SAMPLE_PACKAGE, platforms: ['youtube'] },
        failingFetch,
      ));
    assert.equal(outcomes[0].ok, false);
    assert.equal(outcomes[0].correlationId, CID);
  });
});

test('a generic publish failure is logged at error level under the outcome correlationId', async (context) => {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  context.after(() => setLogDestination('stdout'));
  await withIsolatedAdminEnv(async (_dir, mp4Path) => {
    await updateCredential('youtubeClientId', 'yt-cid-12345678');
    await updateCredential('youtubeClientSecret', 'yt-sec-12345678');
    await updateCredential('youtubeRefreshToken', 'yt-ref-12345678');
    const CID = '55555555-5555-4555-8555-555555555555';
    // Network errors become publishError (statusCode) in the adapters. A malformed upload-init
    // response (no headers object) raises a raw TypeError instead: the generic branch the editor
    // only sees as "Could not publish" plus a Reference.
    const failingFetch: FetchLike = async (input) => {
      if (String(input) === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'yt-live-token' });
      return { status: 200, ok: true, headers: null } as unknown as Response;
    };
    const outcomes = await runWithContext({ correlationId: CID, user: 'tester' }, () =>
      publishEpisodeToAll(
        { topicCode: '013', filename: 'VID_013_master.mp4', filePath: mp4Path, pkg: SAMPLE_PACKAGE, platforms: ['youtube'] },
        failingFetch,
      ));
    assert.equal(outcomes[0].correlationId, CID);
    assert.equal(outcomes[0].error, 'Could not publish to youtube.');
    const errorLines = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.level === 'error' && l.correlationId === CID && l.msg === 'publish failed');
    assert.equal(errorLines.length, 1, lines.join(''));
    assert.equal(errorLines[0].platformId, 'youtube');
    assert.equal((errorLines[0].err as { type?: string }).type, 'TypeError');
    const all = lines.join('');
    for (const secret of ['yt-sec-12345678', 'yt-ref-12345678', 'yt-live-token']) assert.ok(!all.includes(secret), `${secret} leaked`);
  });
});
