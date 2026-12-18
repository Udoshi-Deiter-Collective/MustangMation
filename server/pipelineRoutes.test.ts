/**
 * Route-level proof that every paid or expensive pipeline route reaches its provider at most once per
 * Idempotency-Key (B-WR-04). Providers are stubs: no test here calls a real paid API.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';
import type { MasterRenderResult } from '../src/types/media';
import type { PublishReceipt } from '../src/types/pipeline';
import { stripView } from '../src/utils/workspaceDiff';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { apiErrorHandler } from './errorHandler';
import { markIdempotencySpent } from './idempotencySpend';
import { registerPipelineRoutes, type PipelineProviders } from './pipelineRoutes';
import { correlationMiddleware } from './requestContext';
import { createSeedWorkspace, resolveArtifactFilePath } from './storage';

let db: TestDatabase;
let server: ReturnType<express.Express['listen']>;
let base = '';
let dataDir = '';
let prevDataDir: string | undefined;
const calls: Record<string, number> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const control = { ttsDelayMs: 0, lastStage2Args: null as null | Record<string, unknown> };

function counted<K extends keyof PipelineProviders>(name: K, impl: (...args: unknown[]) => unknown): PipelineProviders[K] {
  return (async (...args: unknown[]) => {
    calls[name] = (calls[name] ?? 0) + 1;
    return impl(...args);
  }) as unknown as PipelineProviders[K];
}

const master: MasterRenderResult = {
  filename: 'VID_013_master.mp4', downloadUrl: '/api/media/download/013/VID_013_master.mp4', narration: 'generated-voiceover',
  report: { checks: [], passedAllHardChecks: true } as unknown as MasterRenderResult['report'],
};
const receipt = (platformId: 'youtube' | 'tiktok'): PublishReceipt => ({
  id: `rcpt-${platformId}-${Math.random().toString(16).slice(2)}`, platform: platformId === 'youtube' ? 'YouTube Shorts' : 'TikTok',
  platformId, externalPostId: 'ext', status: 'published', publishedAt: new Date().toISOString(),
});

const stubs: Partial<PipelineProviders> = {
  runStage2ScriptGeneration: counted('runStage2ScriptGeneration', (args) => {
    control.lastStage2Args = args as Record<string, unknown>;
    return { beats: [], generatedAt: 'now' };
  }),
  fetchReferenceLinkPreview: counted('fetchReferenceLinkPreview', (url) => ({
    platform: 'youtube',
    url: String(url),
    videoId: 'dQw4w9WgXcQ',
    title: 'Stub Video',
    author: 'Stub Author',
    metadataFetched: true,
  })),
  runStage3StoryboardGeneration: counted('runStage3StoryboardGeneration', () => ({ scenes: [] })),
  runStage3CriticAudit: counted('runStage3CriticAudit', () => ({ refinedScenes: [], criticFlags: [] })),
  runStage4TtsSynthesis: counted('runStage4TtsSynthesis', async () => {
    if (control.ttsDelayMs) await sleep(control.ttsDelayMs);
    return { audioBase64: Buffer.from('RIFFstub').toString('base64'), mimeType: 'audio/wav', generatedAt: 'now', provider: 'studio' };
  }),
  runStage5PackageGeneration: counted('runStage5PackageGeneration', () => ({ package: {}, generatedAt: 'now' })),
  runStage5FeedbackGeneration: counted('runStage5FeedbackGeneration', () => ({ feedbackActions: [] })),
  transcodeMasterMp4: counted('transcodeMasterMp4', () => master),
  renderHeadlessMaster: counted('renderHeadlessMaster', () => {
    markIdempotencySpent();
    return master;
  }),
  // Mirrors the real renderer: the master is finished (spent) and then the run write-back hits a DB outage.
  renderWorkspaceMaster: counted('renderWorkspaceMaster', () => {
    markIdempotencySpent();
    throw Object.assign(new Error('The studio database is unavailable. Try again shortly.'), { statusCode: 503 });
  }),
  startSceneClip: counted('startSceneClip', () => ({ status: 'pending' })),
  publishEpisodeToAll: counted('publishEpisodeToAll', () => [{ platformId: 'youtube', ok: true, receipt: receipt('youtube') }]),
  publishEpisodeToPlatform: counted('publishEpisodeToPlatform', () => receipt('tiktok')),
};

before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pipeline-routes-'));
  prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  fs.writeFileSync(resolveArtifactFilePath('013', 'VID_013_master.mp4'), 'not really an mp4');
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json({ limit: '10mb' }));
  registerPipelineRoutes(app, stubs);
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  setSqlForTests(null);
  if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
  await db.drop();
  assert.equal(await databaseExists(db.name), false);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function post(route: string, body: unknown, key: string, signal?: AbortSignal) {
  const res = await fetch(base + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
    signal,
  });
  return { status: res.status, replayed: res.headers.get('Idempotent-Replayed'), json: (await res.json()) as Record<string, unknown> };
}

const PAID_ROUTES: Array<{ route: string; provider: keyof PipelineProviders; body: unknown }> = [
  { route: '/api/pipeline/script', provider: 'runStage2ScriptGeneration', body: { topic: { title: 'T', learningPearl: 'P' } } },
  { route: '/api/pipeline/storyboard', provider: 'runStage3StoryboardGeneration', body: { topic: { title: 'T' }, script: { beats: [{}] } } },
  { route: '/api/pipeline/critic', provider: 'runStage3CriticAudit', body: { scenes: [{}] } },
  { route: '/api/pipeline/tts', provider: 'runStage4TtsSynthesis', body: { text: 'Hello there', topicCode: '013' } },
  { route: '/api/media/transcode', provider: 'transcodeMasterMp4', body: { topicCode: '013', videoBase64: 'AAAA' } },
  { route: '/api/media/render-headless', provider: 'renderHeadlessMaster', body: { topicCode: '013', title: 'T', format: 'rapid-30s' } },
  { route: '/api/media/scene-clips/013/1', provider: 'startSceneClip', body: { prompt: 'a clip' } },
  { route: '/api/pipeline/publish-package', provider: 'runStage5PackageGeneration', body: { topic: { title: 'T' }, script: {} } },
  { route: '/api/pipeline/feedback', provider: 'runStage5FeedbackGeneration', body: { topic: { title: 'T' }, telemetry: [{}] } },
  { route: '/api/publish/all', provider: 'publishEpisodeToAll', body: { topicCode: '013', filename: 'VID_013_master.mp4', topicId: 13 } },
  { route: '/api/publish/tiktok', provider: 'publishEpisodeToPlatform', body: { topicCode: '013', filename: 'VID_013_master.mp4', topicId: 13 } },
];

for (const { route, provider, body } of PAID_ROUTES) {
  test(`${route} calls ${provider} once per Idempotency-Key and replays the original`, async () => {
    const before = calls[provider] ?? 0;
    const key = `route-${provider}-0001`;
    const first = await post(route, body, key);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.replayed, null);
    const second = await post(route, body, key);
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(second.replayed, 'true');
    assert.deepEqual(second.json, first.json);
    assert.equal(calls[provider], before + 1, `${provider} must run exactly once`);
  });
}

test('publish records receipts exactly once across a replay', async () => {
  const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.publish_receipts where topic_id = 13`;
  assert.equal(n, 2, 'one receipt from publish/all and one from publish/tiktok');
});

test('a client abort mid-TTS does not release the key: the same-key retry never pays twice', async () => {
  control.ttsDelayMs = 600;
  try {
    const before = calls.runStage4TtsSynthesis ?? 0;
    const key = 'route-tts-abort-0001';
    const body = { text: 'Aborted narration', topicCode: '013' };
    const controller = new AbortController();
    const aborted = post('/api/pipeline/tts', body, key, controller.signal).then(() => 'completed', () => 'aborted');
    await sleep(150);
    controller.abort();
    assert.equal(await aborted, 'aborted');
    let retry = await post('/api/pipeline/tts', body, key);
    for (let i = 0; i < 20 && retry.status === 409; i += 1) {
      assert.equal(retry.json.code, 'IDEMPOTENCY_IN_PROGRESS');
      await sleep(100);
      retry = await post('/api/pipeline/tts', body, key);
    }
    assert.equal(retry.status, 200, JSON.stringify(retry.json));
    assert.equal(retry.replayed, 'true');
    assert.equal(retry.json.savedFilename, 'VID_013_voiceover.wav');
    assert.equal(calls.runStage4TtsSynthesis, before + 1);
  } finally {
    control.ttsDelayMs = 0;
  }
});

test('a 5xx after the render was paid for is stored, so the retry replays it instead of rendering again', async () => {
  const before = calls.renderWorkspaceMaster ?? 0;
  const key = 'route-render-spent-01';
  const first = await post('/api/media/render-headless', { topicId: 13 }, key);
  assert.equal(first.status, 503);
  assert.equal(first.json.retryable, false);
  const second = await post('/api/media/render-headless', { topicId: 13 }, key);
  assert.equal(second.status, 503);
  assert.equal(second.replayed, 'true');
  assert.equal(calls.renderWorkspaceMaster, before + 1);
});

test('a bad topic code is refused before the TTS provider is paid', async () => {
  const before = calls.runStage4TtsSynthesis ?? 0;
  const res = await post('/api/pipeline/tts', { text: 'Hi', topicCode: '../etc' }, 'route-tts-badcode-01');
  assert.ok(res.status >= 400 && res.status < 500, String(res.status));
  assert.equal(calls.runStage4TtsSynthesis ?? 0, before);
});

test('script generation accepts style samples and rejects unsupported media before calling the provider', async () => {
  const topic = { title: 'Sample topic', learningPearl: 'Sample pearl' };
  const references = { notes: 'Use short sentences.', media: [{ mime: 'image/png', data: 'YWJj' }] };
  const before = calls.runStage2ScriptGeneration ?? 0;
  assert.equal((await post('/api/pipeline/script', { topic, references }, 'style-sample-valid')).status, 200);
  references.media[0].mime = 'application/pdf';
  assert.equal((await post('/api/pipeline/script', { topic, references }, 'style-sample-invalid')).status, 400);
  assert.equal(calls.runStage2ScriptGeneration, before + 1);
});

test('script references accept a 20 MiB file and sixteen attachments, and enforce both boundaries', async () => {
  const upload = (data: Buffer) => fetch(base + '/api/pipeline/script-reference', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Reference-Type': 'text/plain' }, body: new Uint8Array(data),
  });
  const limit = 20 * 1024 * 1024;
  const first = await upload(Buffer.alloc(limit, 65));
  assert.equal(first.status, 201);
  const ids = [(await first.json()).id];
  for (let i = 1; i < 16; i++) ids.push((await (await upload(Buffer.from('sample'))).json()).id);
  const body = { topic: { title: 'Topic', learningPearl: 'Pearl' }, references: { notes: '', uploads: ids } };
  assert.equal((await post('/api/pipeline/script', body, 'sixteen-file-limit')).status, 200);
  ids.push(ids[0]);
  assert.equal((await post('/api/pipeline/script', body, 'seventeen-file-limit')).status, 400);
  assert.equal((await upload(Buffer.alloc(limit + 1))).status, 413);
});

test('script reference link-preview validates URLs and script generation forwards YouTube videoUris and link notes', async () => {
  const badPreview = await fetch(base + '/api/pipeline/script-reference/link-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://evil.example.com/video' }),
  });
  assert.equal(badPreview.status, 400);

  const okPreview = await fetch(base + '/api/pipeline/script-reference/link-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
  });
  assert.equal(okPreview.status, 200);
  assert.equal((await okPreview.json()).title, 'Stub Video');

  const topic = { title: 'Topic', learningPearl: 'Pearl' };
  const okScript = await post(
    '/api/pipeline/script',
    {
      topic,
      references: {
        notes: 'Keep it snappy.',
        uploads: [],
        links: [
          { url: 'https://youtu.be/dQw4w9WgXcQ', platform: 'youtube', title: 'Great Hook', author: 'Alice', note: 'Copy first 3s' },
          { url: 'https://www.instagram.com/reel/C8xYz12AbCd/', platform: 'instagram', note: 'Match palette' },
        ],
      },
    },
    'ref-links-valid',
  );
  assert.equal(okScript.status, 200);
  const refs = control.lastStage2Args?.references as { notes: string; videoUris?: string[] };
  assert.deepEqual(refs.videoUris, ['https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
  assert.match(refs.notes, /Keep it snappy\./);
  assert.match(refs.notes, /\[YouTube\] "Great Hook" by Alice/);
  assert.match(refs.notes, /User note: Copy first 3s/);
  assert.match(refs.notes, /\[Instagram\] \(https:\/\/www\.instagram\.com\/reel\/C8xYz12AbCd\/\)/);

  const badLink = await post(
    '/api/pipeline/script',
    {
      topic,
      references: { notes: '', uploads: [], links: [{ url: 'https://evil.example.com/x', platform: 'youtube' }] },
    },
    'ref-links-invalid',
  );
  assert.equal(badLink.status, 400);

  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    url: `https://www.instagram.com/reel/Code${String(i).padStart(4, '0')}/`,
    platform: 'instagram' as const,
  }));
  const overLimit = await post(
    '/api/pipeline/script',
    { topic, references: { notes: '', uploads: [], links: tooMany } },
    'ref-links-over-limit',
  );
  assert.equal(overLimit.status, 400);
});
