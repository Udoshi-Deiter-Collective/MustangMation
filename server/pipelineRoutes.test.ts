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
import type { JobView } from '../src/types/jobs';
import { stripView } from '../src/utils/workspaceDiff';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { readItem } from './db/workspaceRepository';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { jobError } from './jobs/errors';
import type { JobService } from './jobs/service';
import { activateVersion, completeVersion, listVersions, markMasterPublished, reserveVersion } from './provenance/artifacts';
import { recordArtifactOrFail } from './routeRecording';
import { writeClipMetadata } from './sceneClips';
import { SCENE_CLIPS_RETIRED } from './jobs/handlers/sceneClip';
import { randomUUID } from 'node:crypto';
import { apiErrorHandler } from './errorHandler';
import { markIdempotencySpent } from './idempotencySpend';
import { registerPipelineRoutes, type PipelineProviders } from './pipelineRoutes';
import { assertMasterPublishable } from './provenance/publishGate';
import { correlationMiddleware } from './requestContext';
import { createSeedWorkspace, resolveArtifactFilePath } from './storage';

let db: TestDatabase;
let server: ReturnType<express.Express['listen']>;
let base = '';
let dataDir = '';
let prevDataDir: string | undefined;
const calls: Record<string, number> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const control = { ttsDelayMs: 0, receiptStatus: 'published' as PublishReceipt['status'], realPublishGate: false, gateInputs: [] as unknown[], gateError: null as Error | null, transcodeFails: false, lastStage2Args: null as null | Record<string, unknown> };

const baseJob: JobView = {
  id: '11111111-1111-4111-8111-111111111111', kind: 'render', topicId: 13, topicCode: '013', sceneNumber: null, state: 'succeeded',
  step: 'queued', steps: ['queued'], progressPct: null, queuePosition: null, attempt: 1, maxAttempts: 3, provider: null, paid: false,
  providerAccepted: false, forced: false, dependsOn: null, resumedAfterRestart: false, cancelRequested: false, canCancel: false,
  createdBy: { userId: null, label: 'Test' }, cancelledBy: null, createdVia: 'api', createdAt: '2026-01-01T00:00:00.000Z', startedAt: null,
  finishedAt: null, updatedAt: '2026-01-01T00:00:00.000Z', params: {}, result: null, error: null, artifactVersionId: null,
};

/** Scripted JobService: records submits, returns the scripted view, never touches a provider. */
const fakeJobs = {
  submits: [] as Record<string, unknown>[],
  job: baseJob,
  dedup: null as 'running' | 'succeeded' | null,
  submitError: null as Error | null,
  set(over: Partial<JobView>): void {
    fakeJobs.job = { ...baseJob, ...over };
    fakeJobs.dedup = null;
    fakeJobs.submitError = null;
  },
  service: {
    async submit(input: Record<string, unknown>) {
      fakeJobs.submits.push(input);
      if (fakeJobs.submitError) throw fakeJobs.submitError;
      return { job: fakeJobs.job, deduplicated: fakeJobs.dedup, chained: null };
    },
    async wait() {
      return fakeJobs.job;
    },
    async get() {
      return fakeJobs.job;
    },
  } as unknown as JobService,
};

function counted<K extends keyof PipelineProviders>(name: K, impl: (...args: unknown[]) => unknown): PipelineProviders[K] {
  return (async (...args: unknown[]) => {
    calls[name] = (calls[name] ?? 0) + 1;
    return impl(...args);
  }) as unknown as PipelineProviders[K];
}

/** The first browser-transcoded master: a versioned name from the same helper renders use (P2 WR-01). */
const TRANSCODED = 'VID_013_1080x1920_30fps_master_v1.mp4';
const master: MasterRenderResult = {
  filename: 'VID_013_master.mp4', downloadUrl: '/api/media/download/013/VID_013_master.mp4', narration: 'generated-voiceover',
  report: { checks: [], passedAllHardChecks: true } as unknown as MasterRenderResult['report'],
};
const receipt = (platformId: 'youtube' | 'tiktok'): PublishReceipt => ({
  id: `rcpt-${platformId}-${Math.random().toString(16).slice(2)}`, platform: platformId === 'youtube' ? 'YouTube Shorts' : 'TikTok',
  platformId, externalPostId: 'ext', status: 'published', publishedAt: new Date().toISOString(),
});

const stubs: Partial<PipelineProviders> = {
  createPanel: counted('createPanel',()=>({id:'a'.repeat(64),model:'fixture',elapsedMs:2})),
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
  // Like the real transcoder, the master is written under the reserved version name the route passes in.
  transcodeMasterMp4: counted('transcodeMasterMp4', (params) => {
    if (control.transcodeFails) throw Object.assign(new Error('FFmpeg failed'), { statusCode: 422 });
    return { ...master, filename: (params as { filename?: string }).filename ?? master.filename };
  }),
  jobService: fakeJobs.service,
  publishEpisodeToAll: counted('publishEpisodeToAll', () => [{ platformId: 'youtube', ok: true, receipt: { ...receipt('youtube'), status: control.receiptStatus } }]),
  publishEpisodeToPlatform: counted('publishEpisodeToPlatform', () => ({ ...receipt('tiktok'), status: control.receiptStatus })),
  // Idempotency tests publish files with no provenance; the gate's own tests switch the real one on.
  assertMasterPublishable: async (input) => {
    control.gateInputs.push(input);
    if (control.gateError) throw control.gateError;
    if (control.realPublishGate) await assertMasterPublishable(db.sql, input);
  },
};

before(async () => {
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pipeline-routes-'));
  prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  fs.writeFileSync(resolveArtifactFilePath('013', 'VID_013_master.mp4'), 'not really an mp4');
  fs.writeFileSync(resolveArtifactFilePath('013', TRANSCODED), 'not really an mp4');
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json({ limit: '10mb' }));
  // Stands in for the session middleware where a test says who is asking.
  app.use((req, res, next) => {
    const role = req.get('x-test-role');
    if (role) res.locals.principal = { kind: 'user', userId: randomUUID(), displayName: role, role };
    next();
  });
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

const PAID_ROUTES: Array<{ route: string; provider: 'createPanel' | 'runStage2ScriptGeneration' | 'runStage3StoryboardGeneration' | 'runStage3CriticAudit' | 'runStage4TtsSynthesis' | 'transcodeMasterMp4' | 'runStage5PackageGeneration' | 'runStage5FeedbackGeneration' | 'publishEpisodeToAll' | 'publishEpisodeToPlatform'; body: unknown }> = [
  { route: '/api/pipeline/script', provider: 'runStage2ScriptGeneration', body: { topic: { title: 'T', learningPearl: 'P' } } },
  { route: '/api/pipeline/panel', provider:'createPanel',body:{topicCode:'013',source:{kind:'generate',direction:'A red kite'}} },
  { route: '/api/pipeline/storyboard', provider: 'runStage3StoryboardGeneration', body: { topic: { title: 'T' }, script: { beats: [{}] } } },
  { route: '/api/pipeline/critic', provider: 'runStage3CriticAudit', body: { scenes: [{}] } },
  { route: '/api/pipeline/tts', provider: 'runStage4TtsSynthesis', body: { text: 'Hello there' } },
  { route: '/api/media/transcode', provider: 'transcodeMasterMp4', body: { topicCode: '013', videoBase64: 'AAAA' } },
  { route: '/api/pipeline/publish-package', provider: 'runStage5PackageGeneration', body: { topic: { title: 'T' }, script: {} } },
  { route: '/api/pipeline/feedback', provider: 'runStage5FeedbackGeneration', body: { topic: { title: 'T' }, telemetry: [{}] } },
  { route: '/api/publish/all', provider: 'publishEpisodeToAll', body: { topicCode: '013', filename: TRANSCODED, topicId: 13 } },
  { route: '/api/publish/tiktok', provider: 'publishEpisodeToPlatform', body: { topicCode: '013', filename: TRANSCODED, topicId: 13 } },
];

test('invalid publishing selections never expand to all platforms',async ()=>{
  const before = calls.publishEpisodeToAll;
  for(const platforms of [[],['youtube','unknown'],null,'instagram']) {
    const result = await post('/api/publish/all',{topicCode:'013',filename:TRANSCODED,topicId:13,platforms},randomUUID());
    assert.equal(result.status,400);
  }
  assert.equal(calls.publishEpisodeToAll,before);
});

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

test('a paid illustration is refused when the video cannot show the topic\'s text; an uploaded one is not', async () => {
  const before = calls.createPanel ?? 0;
  const [{ title }] = await db.sql<{ title: string }[]>`select value->>'title' as title from studio.topics where id = 13`;
  const retitle = (next: string) => db.sql`update studio.topics set value = jsonb_set(value, '{title}', to_jsonb(${next}::text)) where id = 13`;
  const previous = process.env.RENDER_ENGINE;
  process.env.RENDER_ENGINE = 'compositor';
  try {
    await retitle('얼음은 왜 뜰까');
    const refused = await post('/api/pipeline/panel', { topicCode: '013', source: { kind: 'generate', direction: 'A red kite' } }, randomUUID());
    assert.equal(refused.status, 422);
    assert.match(String(refused.json.error), /title has text in Korean/);
    assert.equal(calls.createPanel, before);
    assert.equal((await post('/api/pipeline/panel', { topicCode: '013', source: { kind: 'upload', jpeg: '/9j/AAAA' } }, randomUUID())).status, 200);
  } finally {
    await retitle(title);
    if (previous === undefined) delete process.env.RENDER_ENGINE; else process.env.RENDER_ENGINE = previous;
  }
});

test('publish records receipts exactly once across a replay', async () => {
  const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.publish_receipts where topic_id = 13`;
  assert.equal(n, 2, 'one receipt from publish/all and one from publish/tiktok');
});

const post2 = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const masterResult = { kind: 'render' as const, master, artifactVersionId: 1 };

test('render-headless by topic id: succeeded -> 200 with exactly the master; failed -> job status and code; running -> 202 with the job', async () => {
  fakeJobs.submits.length = 0;
  fakeJobs.set({ state: 'succeeded', result: masterResult });
  const ok = await post2('/api/media/render-headless', { topicId: 13 });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), master);
  assert.deepEqual(fakeJobs.submits[0], { kind: 'render', topicId: 13 });

  fakeJobs.set({ state: 'failed', error: { code: 'LOCAL_FAILED', message: 'Encoding failed.', status: 502, retryable: false, correlationId: 'abc', attempts: 1 } });
  const failed = await post2('/api/media/render-headless', { topicId: 13 });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: 'Encoding failed.', code: 'LOCAL_FAILED', correlationId: 'abc' });

  fakeJobs.set({ state: 'running' });
  const running = await post2('/api/media/render-headless', { topicId: 13 });
  assert.equal(running.status, 202);
  assert.equal(((await running.json()) as { job: { id: string } }).job.id, baseJob.id);
});

test('render-headless by topic code: draft storyboard 400, differing storyboard 409 RUN_CHANGED, unknown code 404, identical storyboard renders', async () => {
  const stored = (await readItem(db.sql, 'run', 13))?.value as { stage3: { scenes: { kineticText: string }[] }; format: 'rapid-30s' | 'crosspost-65s' };
  const approved = structuredClone(stored.stage3) as unknown as Record<string, unknown>;
  const body = (storyboard: unknown, topicCode = '013') => ({ topicCode, title: 'T', format: stored.format, storyboard });
  fakeJobs.submits.length = 0;
  fakeJobs.set({ state: 'succeeded', result: masterResult });

  const draft = await post2('/api/media/render-headless', body({ ...approved, verificationStatus: 'draft' }));
  assert.equal(draft.status, 400);
  assert.equal(((await draft.json()) as { error: string }).error, 'Approve a storyboard before rendering a master.');
  assert.equal(fakeJobs.submits.length, 0);

  const missing = await post2('/api/media/render-headless', body(approved, '998'));
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { error: string }).error, 'No production run found for this topic.');

  const same = await post2('/api/media/render-headless', body(approved));
  assert.equal(same.status, 200, 'seed storyboard must be approved and valid');
  assert.deepEqual(fakeJobs.submits, [{ kind: 'render', topicId: 13 }]);

  const changed = structuredClone(approved) as { scenes: { kineticText: string }[] };
  changed.scenes[0] = { ...changed.scenes[0], kineticText: 'A different caption' };
  const differing = await post2('/api/media/render-headless', body(changed));
  assert.equal(differing.status, 409);
  assert.equal(((await differing.json()) as { code: string }).code, 'RUN_CHANGED');
  assert.equal(fakeJobs.submits.length, 1);
});

test('render-headless: a stale narration from submit is a 409 NARRATION_STALE with the changed scenes', async () => {
  fakeJobs.set({});
  fakeJobs.submitError = jobError(409, 'NARRATION_STALE', 'Narration changed.', { changedScenes: [2] });
  const res = await post2('/api/media/render-headless', { topicId: 13 });
  assert.equal(res.status, 409);
  const json = (await res.json()) as { code: string; details: { changedScenes: number[] } };
  assert.equal(json.code, 'NARRATION_STALE');
  assert.deepEqual(json.details.changedScenes, [2]);
  fakeJobs.set({});
});

test('tts with a topic code runs as a job, keeps the legacy body and replays per Idempotency-Key', async () => {
  const filename = 'VID_013_voiceover_v7.wav';
  fs.writeFileSync(resolveArtifactFilePath('013', filename), 'RIFFjob');
  fakeJobs.submits.length = 0;
  fakeJobs.set({
    kind: 'tts', state: 'succeeded',
    result: { kind: 'tts', filename, downloadUrl: `/api/media/download/013/${filename}`, generatedAt: 'then', provider: 'gemini', mimeType: 'audio/wav', fingerprint: 'f', durationSec: 1, artifactVersionId: 2 },
  });
  const before = calls.runStage4TtsSynthesis ?? 0;
  const first = await post('/api/pipeline/tts', { text: 'ignored', topicCode: '013', voice: 'Puck' }, 'route-tts-job-00001');
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.audioBase64, Buffer.from('RIFFjob').toString('base64'));
  assert.equal(first.json.savedFilename, filename);
  assert.equal(first.json.provider, 'gemini');
  assert.deepEqual(fakeJobs.submits, [{ kind: 'tts', topicId: 13, voice: 'Puck' }]);
  const replay = await post('/api/pipeline/tts', { text: 'ignored', topicCode: '013', voice: 'Puck' }, 'route-tts-job-00001');
  assert.equal(replay.replayed, 'true');
  assert.deepEqual(replay.json, first.json);
  assert.equal(fakeJobs.submits.length, 1);
  assert.equal(calls.runStage4TtsSynthesis ?? 0, before, 'the synchronous provider is not used on the job path');
});

test('scene clips: POST is refused, refresh submits nothing, GET reports ready, failed, pending and fallback', async () => {
  fakeJobs.submits.length = 0;
  for (const role of ['editor', 'admin']) {
    for (const body of [{ prompt: 'a clip' }, {}, { refresh: false }]) {
      const refused = await post2('/api/media/scene-clips/013/2', body, { 'x-test-role': role, 'Idempotency-Key': `clip-${role}-0001` });
      assert.equal(refused.status, 400, role);
      assert.equal(((await refused.json()) as { error: string }).error, SCENE_CLIPS_RETIRED);
    }
  }
  assert.equal(fakeJobs.submits.length, 0);

  const none = await post2('/api/media/scene-clips/013/2', { refresh: true });
  assert.equal(none.status, 200);
  assert.equal(await none.json(), null);
  assert.equal(fakeJobs.submits.length, 0);
  assert.equal(await (await fetch(`${base}/api/media/scene-clips/013/2`)).json(), null);

  const insertJob = (state: string, scene: number) => db.sql`insert into studio.jobs
    (id, kind, topic_id, topic_code, scene_number, state, fingerprint, serial_key, created_by_label, created_via, step, steps, finished_at)
    values (gen_random_uuid(), 'scene_clip', 13, '013', ${scene}, ${state}, ${'a'.repeat(64)}, ${`k${scene}${state}`}, 'T', 'api', 'queued', '["queued"]'::jsonb,
      ${state === 'queued' || state === 'running' ? null : new Date()})`;
  await insertJob('running', 3);
  assert.deepEqual(await (await fetch(`${base}/api/media/scene-clips/013/3`)).json(), { sceneNumber: 3, provider: 'runway', status: 'pending' });
  await insertJob('failed', 4);
  assert.deepEqual(await (await fetch(`${base}/api/media/scene-clips/013/4`)).json(), { sceneNumber: 4, provider: 'runway', status: 'failed' });

  const reserved = await reserveVersion(db.sql, {
    topicCode: '013', kind: 'clip', sceneNumber: 5, fingerprint: null, revisions: {}, jobId: null, provider: 'runway', model: null,
    createdBy: null, createdByLabel: 'T',
  });
  await completeVersion(db.sql, reserved.id, { details: {} });
  await activateVersion(db.sql, reserved.id);
  const ready = (await (await fetch(`${base}/api/media/scene-clips/013/5`)).json()) as { status: string; downloadUrl: string };
  assert.equal(ready.status, 'ready');
  assert.equal(ready.downloadUrl, `/api/media/download/013/${reserved.filename}`);
  const stored = Buffer.from('an existing clip file');
  fs.writeFileSync(resolveArtifactFilePath('013', reserved.filename), stored);
  const download = await fetch(base + ready.downloadUrl);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-length'), String(stored.length));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), stored);

  await writeClipMetadata('013', 6, { sceneNumber: 6, provider: 'runway', status: 'ready', downloadUrl: '/api/media/download/013/x.mp4', taskId: 't', filename: 'x.mp4' } as never);
  assert.equal(((await (await fetch(`${base}/api/media/scene-clips/013/6`)).json()) as { status: string }).status, 'ready');
});

test('imported masters become versions: passing is active, failing is failed', async () => {
  const versions = await listVersions(db.sql, '013', { kind: 'master' });
  const transcoded = versions.find((v) => v.filename === TRANSCODED);
  assert.ok(transcoded, 'the browser transcode created a versioned master');
  assert.equal(transcoded.provider, 'browser-transcode');
  assert.equal(transcoded.status, 'active');
  await recordArtifactOrFail({
    topicCode: '013', source: 'external-upload',
    result: { ...master, filename: 'VID_013_failing.mp4', report: { checks: [], passedAllHardChecks: false } as unknown as MasterRenderResult['report'] },
  });
  const failing = (await listVersions(db.sql, '013', { kind: 'master' })).find((v) => v.filename === 'VID_013_failing.mp4');
  assert.equal(failing?.status, 'failed');
});

test('publishing marks the published master; an all-failed publish does not', async () => {
  const master1 = (await listVersions(db.sql, '013', { kind: 'master' })).find((v) => v.filename === TRANSCODED);
  assert.ok(master1?.publishedAt, 'earlier non-failed publishes marked the master');

  fs.writeFileSync(resolveArtifactFilePath('013', 'VID_013_failing.mp4'), 'x');
  control.receiptStatus = 'failed';
  try {
    const res = await post('/api/publish/tiktok', { topicCode: '013', filename: 'VID_013_failing.mp4' }, 'route-publish-failed-1');
    assert.equal(res.status, 200);
  } finally {
    control.receiptStatus = 'published';
  }
  assert.equal((await listVersions(db.sql, '013', { kind: 'master' })).find((v) => v.filename === 'VID_013_failing.mp4')?.publishedAt, null);
  const ok = await post('/api/publish/tiktok', { topicCode: '013', filename: 'VID_013_failing.mp4' }, 'route-publish-ok-0001');
  assert.equal(ok.status, 200);
  assert.ok((await listVersions(db.sql, '013', { kind: 'master' })).find((v) => v.filename === 'VID_013_failing.mp4')?.publishedAt);
});

test('a bad topic code is refused before the TTS provider is paid', async () => {
  const before = calls.runStage4TtsSynthesis ?? 0;
  const res = await post('/api/pipeline/tts', { text: 'Hi', topicCode: '../etc' }, 'route-tts-badcode-01');
  assert.ok(res.status >= 400 && res.status < 500, String(res.status));
  assert.equal(calls.runStage4TtsSynthesis ?? 0, before);
});

test('publish refuses a master that is not current with 409 MASTER_NOT_CURRENT before any platform call (P3 CR-02)', async () => {
  control.realPublishGate = true;
  try {
    const before = { all: calls.publishEpisodeToAll ?? 0, one: calls.publishEpisodeToPlatform ?? 0 };
    // VID_013_master.mp4 is on disk but is not the topic's active, current master.
    const all = await post('/api/publish/all', { topicCode: '013', filename: 'VID_013_master.mp4', topicId: 13 }, 'gate-publish-all-0001');
    assert.equal(all.status, 409);
    assert.equal(all.json.code, 'MASTER_NOT_CURRENT');
    const one = await post('/api/publish/youtube', { topicCode: '013', filename: 'VID_013_master.mp4' }, 'gate-publish-one-0001');
    assert.equal(one.status, 409);
    assert.equal(one.json.code, 'MASTER_NOT_CURRENT');
    // A topic id from another topic cannot vouch for this file.
    const borrowed = await post('/api/publish/tiktok', { topicCode: '013', filename: 'VID_013_master.mp4', topicId: 1 }, 'gate-publish-one-0002');
    assert.equal(borrowed.status, 409);
    assert.deepEqual({ all: calls.publishEpisodeToAll ?? 0, one: calls.publishEpisodeToPlatform ?? 0 }, before);
  } finally {
    control.realPublishGate = false;
  }
});

test('a second browser transcode gets the next versioned name and supersedes the first, never colliding (P2 WR-01)', async () => {
  const before = await listVersions(db.sql, '013', { kind: 'master' });
  const activeBefore = before.find((v) => v.status === 'active');
  const res = await post('/api/media/transcode', { topicCode: '013', videoBase64: 'BBBB' }, 'route-transcode-second-01');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const name = String(res.json.filename);
  assert.match(name, /^VID_013_1080x1920_30fps_master_v\d+\.mp4$/);
  const after = await listVersions(db.sql, '013', { kind: 'master' });
  const created = after.find((v) => v.filename === name);
  assert.ok(created, 'the new transcode has its own version row');
  assert.equal(created.status, 'active');
  assert.equal(new Set(after.map((v) => v.filename)).size, after.length, 'no two versions share a file name');
  if (activeBefore) assert.equal(after.find((v) => v.id === activeBefore.id)?.status, 'superseded');
});

test('a failed transcode cancels its reserved version (P2 WR-01)', async () => {
  control.transcodeFails = true;
  try {
    const res = await post('/api/media/transcode', { topicCode: '013', videoBase64: 'CCCC' }, 'route-transcode-fail-01');
    assert.equal(res.status, 422);
  } finally {
    control.transcodeFails = false;
  }
  const versions = await listVersions(db.sql, '013', { kind: 'master' });
  assert.equal(versions.filter((v) => v.status === 'pending').length, 0);
  assert.ok(versions.some((v) => v.status === 'cancelled' && v.provider === 'browser-transcode'));
});

test('tts job outcomes keep the Idempotency-Key: cancelled/interrupted are 409, a paid failure is stored, 202 re-reads the job (P2 WR-08)', async () => {
  const tts = (key: string) => post('/api/pipeline/tts', { text: 'ignored', topicCode: '013' }, key);
  const err = (code: string, status: number | null) => ({ code, message: `${code} message`, status, retryable: false, correlationId: null, attempts: 1 });
  try {
    // Interrupted after the provider accepted the paid call: terminal 409, and a same-key retry replays it.
    fakeJobs.set({ kind: 'tts', state: 'interrupted', paid: true, providerAccepted: true, error: err('INTERRUPTED', null) });
    fakeJobs.submits.length = 0;
    const interrupted = await tts('route-tts-interrupted-1');
    assert.equal(interrupted.status, 409);
    assert.equal(interrupted.json.code, 'INTERRUPTED');
    assert.equal(interrupted.json.retryable, false);
    const again = await tts('route-tts-interrupted-1');
    assert.equal(again.replayed, 'true');
    assert.equal(again.status, 409);
    assert.equal(fakeJobs.submits.length, 1, 'a same-key retry never submits a new job');

    // Cancelled with no HTTP status: 409, not a transient 500.
    fakeJobs.set({ kind: 'tts', state: 'cancelled', paid: false, error: err('CANCELLED', null) });
    const cancelled = await tts('route-tts-cancelled-1');
    assert.equal(cancelled.status, 409);
    assert.equal((await tts('route-tts-cancelled-1')).replayed, 'true');

    // A paid failure with a 5xx status after the provider accepted it is stored for the key, not released.
    fakeJobs.set({ kind: 'tts', state: 'failed', paid: true, providerAccepted: true, error: err('PROVIDER_FAILED', 502) });
    fakeJobs.submits.length = 0;
    const failed = await tts('route-tts-failed-paid-1');
    assert.equal(failed.status, 502);
    const failedAgain = await tts('route-tts-failed-paid-1');
    assert.equal(failedAgain.replayed, 'true');
    assert.equal(fakeJobs.submits.length, 1);

    // Still running at the wait limit: 202. A same-key retry re-reads the job instead of replaying the old snapshot.
    fakeJobs.set({ kind: 'tts', state: 'running', paid: true });
    fakeJobs.submits.length = 0;
    const running = await tts('route-tts-running-0001');
    assert.equal(running.status, 202);
    assert.equal((running.json.job as { state: string }).state, 'running');
    fakeJobs.set({ kind: 'tts', state: 'succeeded', paid: true, providerAccepted: true });
    const later = await tts('route-tts-running-0001');
    assert.equal(later.replayed, 'true');
    assert.equal((later.json.job as { state: string }).state, 'succeeded');
    assert.equal(fakeJobs.submits.length, 1);
  } finally {
    fakeJobs.set({});
  }
});

async function activeFile(code: string, kind: 'voiceover' | 'master'): Promise<string> {
  const rec = await reserveVersion(db.sql, {
    topicCode: code, kind, sceneNumber: null, fingerprint: null, revisions: {}, jobId: null, provider: 'studio', model: null,
    createdBy: null, createdByLabel: 'Test',
  });
  fs.writeFileSync(resolveArtifactFilePath(code, rec.filename), 'bytes');
  await completeVersion(db.sql, rec.id, { details: { passedAllHardChecks: true } });
  await activateVersion(db.sql, rec.id);
  return rec.filename;
}

const del = (code: string) => fetch(`${base}/api/media/artifacts/${code}`, { method: 'DELETE' });

test('deleting a topic\'s artifacts marks its versions purged (rows kept, audited) before removing files (P2 WR-10)', async () => {
  const vo = await activeFile('012', 'voiceover');
  const res = await del('012');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { versionsPurged: number; removedFiles: number };
  assert.equal(body.versionsPurged, 1);
  assert.equal(fs.existsSync(resolveArtifactFilePath('012', vo)), false);
  const versions = await listVersions(db.sql, '012');
  assert.equal(versions.length, 1, 'the version row is kept');
  assert.equal(versions[0].status, 'purged');
  assert.ok(versions[0].purgedAt);
  const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events
    where action = 'retention.purged' and target_label = '012' and details->>'reason' = 'admin_delete'`;
  assert.equal(n, 1);
});

test('deleting artifacts is refused with 409 when the topic has a published master or a live job; nothing is removed (P2 WR-10)', async () => {
  const master = await activeFile('011', 'master');
  assert.equal(await markMasterPublished(db.sql, '011', master), true);
  const published = await del('011');
  assert.equal(published.status, 409);
  assert.equal(((await published.json()) as { code: string }).code, 'ARTIFACTS_PUBLISHED');
  assert.ok(fs.existsSync(resolveArtifactFilePath('011', master)));
  assert.equal((await listVersions(db.sql, '011'))[0].status, 'active');

  const vo = await activeFile('010', 'voiceover');
  await db.sql`insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, created_by_label, created_via)
    values ('22222222-2222-4222-8222-222222222222', 'tts', 10, '010', 'running', ${'7'.repeat(64)}, 'tts:010', 'Test', 'api')`;
  const live = await del('010');
  assert.equal(live.status, 409);
  assert.equal(((await live.json()) as { code: string }).code, 'JOBS_ACTIVE');
  assert.ok(fs.existsSync(resolveArtifactFilePath('010', vo)));
  assert.equal((await listVersions(db.sql, '010'))[0].status, 'active');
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

test('a refusal from the publish gate stops both publish routes before any platform is called', async () => {
  const before = { all: calls.publishEpisodeToAll ?? 0, one: calls.publishEpisodeToPlatform ?? 0 };
  control.gateError = Object.assign(new Error('Render a master MP4 first.'), { statusCode: 409, code: 'MASTER_NOT_CURRENT' });
  try {
    for (const [path, key] of [['/api/publish/all', 'gate-refuse-all-0001'], ['/api/publish/tiktok', 'gate-refuse-one-0001']]) {
      const res = await post(path, { topicCode: '013', filename: TRANSCODED, topicId: 13 }, key);
      assert.equal(res.status, 409);
      assert.equal(res.json.code, 'MASTER_NOT_CURRENT');
    }
    assert.deepEqual({ all: calls.publishEpisodeToAll ?? 0, one: calls.publishEpisodeToPlatform ?? 0 }, before);
  } finally { control.gateError = null; }
});
