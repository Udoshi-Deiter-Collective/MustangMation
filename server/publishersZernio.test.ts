import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getAdminSettings, updatePublishingSettings } from './adminSettings';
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
