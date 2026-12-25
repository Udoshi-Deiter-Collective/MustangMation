import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import type { JobSubmitResponse, JobView } from '../../src/types/jobs';
import type { ProductionRun } from '../../src/types/pipeline';
import { diffItem } from '../../src/utils/itemFields';
import { NO_VIDEO_PROVIDERS, VIDEO_MODELS, type VideoProviderReadiness } from '../../src/utils/wholeVideo';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { adoptLegacyArtifacts } from '../provenance/adoption';
import { activateVersion, activeVersion, completeVersion, getVersion, listVersions, reserveVersion } from '../provenance/artifacts';
import { computeProvenance } from '../provenance/chain';
import { selectVideoTake } from '../provenance/wholeVideo';
import { RUNWAY_API } from '../sceneClips';
import { workspaceId } from '../db/workspaceScope';
import { renderMasterAudio, synthesizeLocalSpeech } from '../headlessAudio';
import { pcmToWav } from '../providerClient';
import { createSeedWorkspace, resolveArtifactFilePath } from '../storage';
import { saveVoiceoverTake } from '../testSupport/voiceoverTake';
import { jobConfig, type JobConfig } from './config';
import { createVideoHandler } from './handlers/video';
import { recoveryDecisionFor } from './recovery';
import { enqueueJob, getJobById, type NewJob } from './repository';
import { createJobRuntime, setCurrentJobRuntime, type JobRuntime } from './runtime';
import { createJobService, type JobService } from './service';
import type { JobContext } from './types';

const TOPIC = 13;
const CODE = '013';
const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;
const admin = { userId: null, label: 'Admin', role: 'admin', via: 'api' } as const;
const taskId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: TestDatabase;
let dataDir: string;
let mp4: Buffer;
let runtime: JobRuntime;
let service: JobService;
let connected: VideoProviderReadiness = { ...NO_VIDEO_PROVIDERS, runway: true };
const config: JobConfig = {
  ...jobConfig({}), pollIntervalMs: 50, clipPollIntervalMs: 1, videoPollTimeoutMs: 600_000,
  retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 },
};

const runway = {
  bodies: [] as Record<string, unknown>[], deletes: 0, downloads: 0,
  submit: null as null | (() => Response), status: (): Record<string, unknown> => ({ status: 'SUCCEEDED', output: ['https://cdn.cloudfront.net/film.mp4'] }),
  file: (): Response => new Response(new Uint8Array(mp4)),
};
const healthy = { submit: runway.submit, status: runway.status, file: runway.file };

const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (/^https:\/\/(rest\.fal\.ai|queue\.fal\.run|upload\.fal\.media|93\.184\.216\.34)\//.test(url)) return fal.answer(url, method, init?.body);
  if (url === `${RUNWAY_API}/text_to_video`) {
    runway.bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return runway.submit?.() ?? Response.json({ id: taskId(runway.bodies.length) });
  }
  if (url.startsWith(`${RUNWAY_API}/tasks/`)) {
    if (method === 'DELETE') { runway.deletes += 1; return new Response(null, { status: 204 }); }
    return Response.json(runway.status());
  }
  runway.downloads += 1;
  return runway.file();
}) as typeof fetch;

/** fal.ai's storage and queue. The film's address is a plain IP, so that no test looks up a host name. */
const fal = {
  uploads: [] as Buffer[], posts: [] as Record<string, unknown>[], deletes: [] as unknown[], cancels: 0,
  status: 'COMPLETED', film: (): Buffer => mp4,
  answer(url: string, method: string, body: RequestInit['body']): Response {
    const sent = typeof body === 'string' ? JSON.parse(body) as Record<string, unknown> : {};
    if (url.startsWith('https://upload.fal.media/')) { fal.uploads.push(Buffer.from(body as Uint8Array)); return new Response(null); }
    if (url === 'https://rest.fal.ai/storage/files/delete') { fal.deletes.push(sent.file_url); return Response.json({}); }
    if (url.startsWith('https://rest.fal.ai/')) return Response.json({ upload_url: 'https://upload.fal.media/put', file_url: `https://v3b.fal.media/files/b/x/${String(sent.file_name)}` });
    if (url.startsWith('https://93.184.216.34/')) return new Response(new Uint8Array(fal.film()));
    if (method === 'PUT') { fal.cancels += 1; return Response.json({ status: 'CANCELLATION_REQUESTED' }, { status: 202 }); }
    if (method === 'POST') { fal.posts.push(sent); return Response.json({ request_id: taskId(5000 + fal.posts.length) }); }
    return Response.json(url.endsWith('/status') ? { status: fal.status } : { video: { url: 'https://93.184.216.34/talking.mp4' } });
  },
};
const falCounts = () => [fal.uploads.length, fal.posts.length, fal.deletes.length];

/** Google Omni, without the network: each step returns the film so far. */
const google = {
  steps: [] as { seconds: number; previousId: string | undefined }[], gets: 0, failAt: 0,
  api: {
    create: async ({ seconds, previousId }: { seconds: number; previousId: string | undefined }) => {
      google.steps.push({ seconds, previousId });
      if (google.steps.length === google.failAt) throw new TypeError('terminated');
      return { id: `v1_step${google.steps.length}`, video: { data: mp4.toString('base64') } };
    },
    get: async () => { google.gets += 1; return { data: mp4.toString('base64') }; },
  },
};

async function edit(change: (run: ProductionRun) => ProductionRun): Promise<void> {
  const item = (await readItem(db.sql, 'run', TOPIC))!;
  const run = item.value as ProductionRun;
  const result = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: TOPIC, baseVersion: item.version, changes: diffItem('run', TOPIC, run, change(run)) }], { atomic: true });
  assert.equal(result.results[0].status, 'applied');
}
const editAction = (visualAction: string) => edit((run) => ({
  ...run, stage3: { ...run.stage3!, scenes: run.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, visualAction } : s)) },
}));
const visuals = async () => (await computeProvenance(db.sql, TOPIC, { dataDir }))!.visuals!;
const submit = (over: Record<string, unknown> = {}): Promise<JobSubmitResponse> => service.submit({ kind: 'video', topicId: TOPIC, ...over }, principal);

async function settle(view: JobView): Promise<JobView> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const job = await service.get(view.id, principal);
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.state)) return job;
    assert.ok(Date.now() < deadline, `job stuck in ${job.state}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const make = async (over: Record<string, unknown> = {}) => settle((await submit(over)).job);

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
  const file = path.join(dataDir, 'film.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=72x128:r=10:d=30', '-pix_fmt', 'yuv420p', file]);
  mp4 = fs.readFileSync(file);
  db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
  await adoptLegacyArtifacts(db.sql, { dataDir });
  const handler = createVideoHandler({
    sql: db.sql, dataDir, config, fetchImpl, routing: () => 'one-pass', ready: () => connected, omniFilm: google.api, headers: () => ({ Authorization: 'Bearer test' }),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, Math.min(ms, 5));
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    }),
  });
  runtime = createJobRuntime({ sql: db.sql, handlers: { video: handler }, config, dataDir });
  service = createJobService({ sql: db.sql, handlers: { video: handler }, config });
  setCurrentJobRuntime(runtime);
  runtime.start();
});

after(async () => {
  await runtime?.stop(500);
  setCurrentJobRuntime(null);
  await db?.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('the whole storyboard is one request, and its video becomes the picture', async () => {
  const before = await visuals();
  assert.equal(before.mode, 'studio');
  const job = await make();
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
  assert.equal(runway.bodies.length, 1);
  const { promptText, ...body } = runway.bodies[0];
  assert.deepEqual(body, { model: 'muse_video_2', duration: 30, ratio: '720:1280' });
  const run = (await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun;
  assert.equal((await getJobById(db.sql, job.id))!.params.timing, 'planned');
  assert.equal(String(promptText).match(/^\[[\d.]+-[\d.]+s\]/gm)?.length, run.stage3!.scenes.length);

  const version = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.equal(version.filename, 'VID_013_video_v1.mp4');
  assert.equal(version.details.timing, 'planned');
  assert.equal('voiceoverVersionId' in version.details, false);
  assert.ok(fs.existsSync(path.join(dataDir, 'renders', 'topic_013', version.filename)));
  const now = await visuals();
  assert.equal(now.mode, 'video');
  assert.equal(now.blockedReason, null);
  assert.deepEqual(now.videoTakes.map((t) => [t.version, t.model, t.selected, t.state]), [[1, 'muse_video_2', true, 'current']]);
});

test('asking again for the same storyboard and model is free; another model is a new video', async () => {
  const again = await submit();
  assert.equal(again.deduplicated, 'succeeded');
  assert.equal(runway.bodies.length, 1);

  assert.equal((await make({ model: 'pixverse_v7' })).state, 'succeeded');
  const { promptText: _p, ...pixverse } = runway.bodies[1];
  assert.deepEqual(pixverse, { model: 'pixverse_v7', duration: 30, ratio: '9:16', resolution: '1080p', audio: false });
  assert.equal((await make({ model: 'happywan' })).state, 'succeeded');
  const { promptText: _q, ...happywan } = runway.bodies[2];
  assert.deepEqual(happywan, { model: 'happywan', duration: 30, ratio: '1080:1920', audio: false });

  assert.equal((await submit()).deduplicated, 'succeeded');
  assert.equal(runway.bodies.length, 3);
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.version, 1, 'the first take is used again');
});

test('a forced take is bought once more, and an earlier take can be chosen again', async () => {
  const bought = runway.bodies.length;
  assert.equal((await make({ force: true })).state, 'succeeded');
  assert.equal(runway.bodies.length, bought + 1);
  const takes = (await visuals()).videoTakes;
  assert.equal(takes[0].selected, true);
  const first = takes[takes.length - 1];
  await selectVideoTake(db.sql, TOPIC, first.versionId, dataDir);
  assert.equal((await visuals()).videoTakes.find((t) => t.selected)!.versionId, first.versionId);
  const master = await db.sql<{ id: string }[]>`insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label)
    values ('013', 'master', 90, 'VID_013_m90.mp4', 'superseded', 'Test') returning id`;
  await assert.rejects(selectVideoTake(db.sql, TOPIC, Number(master[0].id), dataDir), /does not exist/);
  await assert.rejects(selectVideoTake(db.sql, 1, first.versionId, dataDir), /does not exist/);
});

test('editing a scene puts the video out of date; rewording the narration does not', async () => {
  const run = (await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun;
  const original = run.stage3!.scenes[0];
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, scenes: r.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, voiceover: 'A new line.' } : s)) } }));
  assert.equal((await visuals()).blockedReason, null);
  await editAction('A different opening.');
  const stale = await visuals();
  assert.equal(stale.mode, 'video');
  assert.match(stale.blockedReason!, /changed after the video was made/);
  assert.ok(stale.videoTakes.every((t) => t.state === 'stale'));
  await editAction(original.visualAction);
  assert.equal((await visuals()).blockedReason, null);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'studio' } }));
  assert.equal((await visuals()).mode, 'studio');
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'clips' } }));
  assert.equal((await visuals()).mode, 'video');
});

test('scene clips made earlier never replace the video', async () => {
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, useSceneClips: true } }));
  assert.equal((await visuals()).mode, 'video');
  const clip = await reserveVersion(db.sql, {
    topicCode: CODE, kind: 'clip', sceneNumber: 1, fingerprint: 'c'.repeat(64), revisions: {}, jobId: null, provider: 'runway', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, clip.id, { details: {} });
  await activateVersion(db.sql, clip.id);
  const withClip = await visuals();
  assert.equal(withClip.mode, 'video');
  assert.equal(withClip.blockedReason, null);
  assert.deepEqual(withClip.clips.map((c) => c.sceneNumber), [1], 'the clip is still listed');
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'studio' } }));
  assert.equal((await visuals()).mode, 'studio');
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, visualSource: 'clips', useSceneClips: false } }));
  assert.equal((await visuals()).mode, 'video');
});

test('nothing that should not be paid for reaches Runway', async () => {
  const bought = runway.bodies.length;
  await assert.rejects(submit({ model: 'gen4.5' }), /Choose a video model/);
  await assert.rejects(service.submit({ kind: 'scene_clip', topicId: TOPIC, sceneNumber: 1, model: 'happywan' }, principal), /Choose a video model/);
  await editAction('x'.repeat(2100));
  await assert.rejects(submit({ model: 'pixverse_v7' }), /too long for PixVerse V7 on Runway/);
  await assert.rejects(submit({ model: 'fal_pixverse_v7' }), /fal\.ai is not connected/);
  await editAction('');
  await assert.rejects(submit(), /Describe the visual action for scene/);
  await editAction('Ready again.');
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, verificationStatus: 'draft' } }));
  await assert.rejects(submit(), /Approve the storyboard before generating video/);
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, verificationStatus: 'approved' } }));
  assert.equal(runway.bodies.length, bought);
});

test('a video that may have been charged is never submitted twice on its own', async () => {
  const cases: { name: string; set: () => void; message: RegExp; retryable: boolean; submits: number; spent: boolean }[] = [
    { name: 'no credits', set: () => { runway.submit = () => Response.json({ error: 'You do not have enough credits to run this task.' }, { status: 400 }); }, message: /no API credits left/, retryable: false, submits: 1, spent: false },
    { name: 'connection lost', set: () => { runway.submit = () => { throw new TypeError('socket hang up'); }; }, message: /may have accepted this request/, retryable: false, submits: 1, spent: true },
    { name: 'no task id', set: () => { runway.submit = () => Response.json({}); }, message: /did not return a valid clip task/, retryable: false, submits: 1, spent: true },
    { name: 'blocked', set: () => { runway.status = () => ({ status: 'FAILED', failureCode: 'SAFETY.INPUT.TEXT' }); }, message: /content rules/, retryable: false, submits: 1, spent: true },
    { name: 'failed', set: () => { runway.status = () => ({ status: 'FAILED', failureCode: 'INTERNAL' }); }, message: /could not make this video/, retryable: false, submits: 1, spent: true },
    { name: 'not a video', set: () => { runway.file = () => new Response('0000ftypnope'); }, message: /could not read the generated video/, retryable: false, submits: 1, spent: true },
  ];
  const kept = (await activeVersion(db.sql, CODE, 'video'))!.id;
  for (const [i, c] of cases.entries()) {
    await editAction(`Attempt ${i}`);
    const before = runway.bodies.length;
    c.set();
    const job = await make();
    Object.assign(runway, healthy);
    assert.equal(job.state, 'failed', c.name);
    assert.match(job.error!.message, c.message, c.name);
    assert.equal(job.error!.retryable, c.retryable, c.name);
    assert.equal(runway.bodies.length - before, c.submits, c.name);
    assert.equal((await getJobById(db.sql, job.id))!.spentAt !== null, c.spent, `${c.name} spent`);
  }
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.id, kept, 'the last good video is kept');
});

test('after a slow or lost delivery, Retry fetches the same video without paying again', async () => {
  await editAction('Slow delivery');
  const bought = runway.bodies.length;
  const { videoPollTimeoutMs } = config;
  config.videoPollTimeoutMs = 20;
  runway.status = () => ({ status: 'RUNNING' });
  const slow = await make();
  Object.assign(runway, healthy);
  config.videoPollTimeoutMs = videoPollTimeoutMs;
  assert.equal(slow.state, 'failed');
  assert.match(slow.error!.message, /not charged again/);
  assert.equal(slow.error!.retryable, true);

  runway.file = () => new Response('x', { status: 500 });
  const lost = await settle((await service.retry(slow.id, principal, {})).job);
  Object.assign(runway, healthy);
  assert.equal(lost.state, 'failed');
  assert.equal(lost.error!.retryable, true);

  const done = await settle((await service.retry(lost.id, principal, {})).job);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.equal(runway.bodies.length, bought + 1, 'bought once');
  assert.equal((await visuals()).blockedReason, null);
});

test('Retry of another take that was lost collects that take, not the earlier video', async () => {
  const bought = runway.bodies.length;
  const earlier = (await activeVersion(db.sql, CODE, 'video'))!;
  // The connection drops part-way through the file.
  runway.file = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(mp4.subarray(0, 64))); },
    pull(controller) { controller.error(new TypeError('terminated')); },
  }));
  const lost = await make({ force: true });
  Object.assign(runway, healthy);
  assert.equal(lost.state, 'failed');
  assert.match(lost.error!.message, /download from Runway was interrupted.*not charged again/);
  assert.equal(lost.error!.retryable, true);

  const retried = await service.retry(lost.id, principal, {});
  assert.equal(retried.deduplicated, null);
  assert.equal((await settle(retried.job)).state, 'succeeded');
  assert.equal(runway.bodies.length, bought + 1, 'bought once');
  const collected = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.equal(collected.version > earlier.version, true);
  // Pressing Retry on the old failure again finds the take it already collected.
  assert.equal((await service.retry(lost.id, principal, {})).deduplicated, 'succeeded');
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.id, collected.id);
});

test('cancelling stops the Runway task and leaves the current video alone', async () => {
  await editAction('Cancelled');
  const kept = (await activeVersion(db.sql, CODE, 'video'))!.id;
  runway.status = () => ({ status: 'RUNNING' });
  const { job } = await submit();
  while (!(await getJobById(db.sql, job.id))?.providerTaskId) await new Promise((r) => setTimeout(r, 10));
  await service.cancel(job.id, admin);
  assert.equal((await settle(job)).state, 'cancelled');
  Object.assign(runway, healthy);
  assert.equal(runway.deletes, 1);
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.id, kept);
});

test('an edit made while the job waited is not paid for, and one made while Runway worked shows as out of date', async () => {
  await editAction('Before');
  const bought = runway.bodies.length;
  await runtime.stop(500);
  const { job } = await submit();
  await editAction('After');
  runtime = createJobRuntime({ sql: db.sql, handlers: { video: createVideoHandler({ sql: db.sql, dataDir, config, fetchImpl, routing: () => 'one-pass', ready: () => connected, omniFilm: google.api, headers: () => ({}), sleep: async () => {} }) }, config, dataDir });
  setCurrentJobRuntime(runtime);
  runtime.start();
  const refused = await settle(job);
  assert.equal(refused.state, 'failed');
  assert.match(refused.error!.message, /changed after this video was queued/);
  assert.equal(runway.bodies.length, bought);

  let edited = false;
  let editing: Promise<void> = Promise.resolve();
  runway.status = () => {
    if (!edited) { edited = true; editing = editAction('Edited meanwhile'); return { status: 'RUNNING' }; }
    return healthy.status();
  };
  const done = await make();
  await editing;
  Object.assign(runway, healthy);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.match((await visuals()).blockedReason!, /changed after the video was made/);
});

test('a film cut off between paid steps keeps the finished ones, and continues only after a confirmation', async () => {
  await editAction('Filmed in steps');
  connected = { ...NO_VIDEO_PROVIDERS, omni: true };
  google.failAt = 3;
  const cut = await make();
  assert.equal(cut.state, 'failed');
  assert.match(cut.error!.message, /may have charged/);
  assert.equal(google.steps.length, 3, 'the lost step was not repeated');
  const stored = (await getJobById(db.sql, cut.id))!;
  assert.equal(stored.provider, VIDEO_MODELS.google_omni.provider);
  assert.equal(stored.providerTaskId, '2:v1_step2');
  assert.equal(recoveryDecisionFor(createVideoHandler({ sql: db.sql, config }), stored), 'interrupt', 'a restart does not buy the rest either');

  await assert.rejects(service.retry(cut.id, principal, {}), (err: { code?: string }) => err.code === 'JOB_RETRY_CONFIRM_REQUIRED');
  const done = await settle((await service.retry(cut.id, principal, { confirmPaid: true })).job);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.equal(google.steps.length, 4);
  assert.equal(google.steps[3].previousId, 'v1_step2', 'it extends the film that was already paid for');
  assert.equal(google.steps[3].seconds, google.steps[2].seconds);
  const version = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.equal(version.model, 'google_omni');
  assert.equal(version.provider, VIDEO_MODELS.google_omni.provider);
  connected = { ...NO_VIDEO_PROVIDERS, runway: true };
});

const storedRun = async () => (await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun;
const storedScenes = async () => (await storedRun()).stage3!.scenes;
const promptTimes = (body: Record<string, unknown>) => String(body.promptText).match(/^\[[\d.]+-[\d.]+s\]/gm);
const TAKE = { starts: [0, 4, 12, 21, 26.5], totalSec: 29 };

test('retiming the storyboard is another purchase, not the film already bought', async () => {
  await editAction('Planned film');
  assert.equal((await make()).state, 'succeeded');
  const bought = runway.bodies.length;
  const cutAt = (sec: number) => edit((run) => ({
    ...run, stage3: { ...run.stage3!, verificationStatus: 'approved', scenes: run.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, endSec: sec } : i === 1 ? { ...s, startSec: sec } : s)) },
  }));
  const planned = (await storedScenes())[1].startSec;
  assert.equal((await submit()).deduplicated, 'succeeded');
  await cutAt(planned + 3);
  assert.notEqual((await visuals()).blockedReason, null, 'three seconds is too far');
  // The storyboard has to be approved again for its new times, so nothing is reused or bought by itself.
  await assert.rejects(submit(), /Approve the storyboard/);
  await cutAt(planned);
  assert.equal((await visuals()).blockedReason, null);
  assert.equal(runway.bodies.length, bought);
});

test('with a voiceover take, the shots and the seconds bought are the narration\'s, and it is bought once', async () => {
  await editAction('Narrated film');
  const take = await saveVoiceoverTake(db.sql, CODE, await storedScenes(), TAKE);
  const bought = runway.bodies.length;
  const job = await make();
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
  assert.equal(runway.bodies.length, bought + 1);
  const body = runway.bodies[bought];
  assert.equal(body.duration, 29);
  assert.deepEqual(promptTimes(body), ['[0-4s]', '[4-12s]', '[12-21s]', '[21-26.5s]', '[26.5-29s]']);

  const { details, inputRevision } = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.deepEqual(details.shots, TAKE.starts.map((fromSec, i) => ({ sceneNumber: i + 1, fromSec, toSec: TAKE.starts[i + 1] ?? 29 })));
  assert.deepEqual([details.totalSec, details.filmSec, details.timing, details.voiceoverVersionId], [29, 30, 'narration', take]);
  assert.equal((await getJobById(db.sql, job.id))!.params.revision, inputRevision);
  assert.equal((await visuals()).blockedReason, null);
  assert.equal((await submit()).deduplicated, 'succeeded');

  // A second take 0.8 s away keeps the film; one 2.5 s away does not.
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { ...TAKE, starts: [0, 4, 12.8, 21, 26.5] });
  assert.equal((await visuals()).blockedReason, null);
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { ...TAKE, starts: [0, 4, 14.5, 21, 26.5] });
  assert.notEqual((await visuals()).blockedReason, null);
  assert.equal(runway.bodies.length, bought + 1);
});

test('a take made between queueing and buying is not paid for', async () => {
  await editAction('Queued before the take');
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), TAKE);
  const bought = runway.bodies.length;
  await runtime.stop(500);
  const { job } = await submit();
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { ...TAKE, totalSec: 31 });
  runtime = createJobRuntime({ sql: db.sql, handlers: { video: createVideoHandler({ sql: db.sql, dataDir, config, fetchImpl, routing: () => 'one-pass', ready: () => connected, headers: () => ({}), sleep: async () => {} }) }, config, dataDir });
  setCurrentJobRuntime(runtime);
  runtime.start();
  const refused = await settle(job);
  assert.equal(refused.state, 'failed');
  assert.match(refused.error!.message, /voiceover changed after this video was queued/);
  assert.equal(runway.bodies.length, bought);
});

test('a paid narration-timed film is collected by Retry without a second purchase, even after a new take', async () => {
  await editAction('Collected later');
  const take = await saveVoiceoverTake(db.sql, CODE, await storedScenes(), TAKE);
  const bought = runway.bodies.length;
  runway.file = () => new Response('x', { status: 500 });
  const lost = await make();
  Object.assign(runway, healthy);
  assert.equal(lost.state, 'failed');
  assert.equal(runway.bodies.length, bought + 1);
  assert.ok((await getJobById(db.sql, lost.id))!.providerTaskId);

  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { ...TAKE, starts: [0, 4.5, 12, 21, 26.5] });
  const done = await settle((await service.retry(lost.id, principal, {})).job);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.equal(runway.bodies.length, bought + 1, 'bought once');
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.details.voiceoverVersionId, take, 'recorded against the take it was timed to');
  assert.equal((await visuals()).blockedReason, null, 'half a second away is still in sync');
});

test('a voiceover that cannot time the video is refused before anything is bought', async () => {
  await editAction('Refused');
  const bought = runway.bodies.length;
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { starts: [0, 2, 6, 10, 13], totalSec: 15 });
  await assert.rejects(submit(), /needs at least 27/);
  await saveVoiceoverTake(db.sql, CODE, await storedScenes(), TAKE);
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, scenes: r.stage3!.scenes.map((s, i) => (i === 1 ? { ...s, voiceover: s.voiceover.replace(/^\S+/, 'Suddenly') } : s)) } }));
  await assert.rejects(submit(), (err: { code?: string; message: string }) => err.code === 'NARRATION_STALE' && /scene 2 changed/.test(err.message));
  assert.equal(runway.bodies.length, bought);
});

const LINKS = ['https://v3b.fal.media/files/b/x/narration-1.wav', 'https://v3b.fal.media/files/b/x/presenter-1.png'];

/** A job row on its own, without going through prepare. */
async function seedJob(seed: string, over: Partial<NewJob> = {}): Promise<string> {
  const { job } = await enqueueJob(db.sql, {
    workspaceId: workspaceId(), kind: 'video', topicId: TOPIC, topicCode: CODE, sceneNumber: null, fingerprint: seed.repeat(64), serialKey: `video:${seed}`, forced: false,
    paid: true, provider: 'fal', params: { model: 'fal_pixverse_v7' }, steps: ['queued', 'submitted'], maxAttempts: 3, dependsOn: null, createdBy: null, createdByLabel: 'Test',
    createdVia: 'api', correlationId: null, ...over,
  }, { reuseSucceeded: () => false });
  return job.id;
}

test('a retry that resumes the paid task keeps its upload links; one that buys again has none; no view shows them', async () => {
  await runtime.stop(500);
  const resumable = await seedJob('a', { providerTaskId: taskId(900), providerUploads: LINKS });
  const lost = await seedJob('b', { providerUploads: LINKS });
  await db.sql`update studio.jobs set state = 'failed', finished_at = now(), spent_at = now() where id in ${db.sql([resumable, lost])}`;

  const resumed = await service.retry(resumable, principal, {});
  assert.notEqual(resumed.job.id, resumable);
  assert.deepEqual((await getJobById(db.sql, resumed.job.id))!.providerUploads, LINKS);
  const bought = await service.retry(lost, principal, { confirmPaid: true });
  assert.deepEqual((await getJobById(db.sql, bought.job.id))!.providerUploads, []);

  const shown = [resumed, await service.get(resumed.job.id, admin), await service.list(admin, { topicId: TOPIC })];
  assert.doesNotMatch(JSON.stringify(shown), /providerUploads|provider_uploads|fal\.media/);
  const audits = await db.sql`select * from studio.audit_events`;
  assert.doesNotMatch(JSON.stringify(audits), /fal\.media/);

  await db.sql`update studio.jobs set provider_uploads = ${db.sql.json(['http://a.example/x', 'https://u:p@a.example/x', 7, LINKS[0]])} where id = ${bought.job.id}`;
  assert.deepEqual((await getJobById(db.sql, bought.job.id))!.providerUploads, [LINKS[0]], 'only plain https links are read back');
  for (const { job } of [resumed, bought]) await service.cancel(job.id, admin);
});

const ANOTHER = taskId(999);

/** Runs one seeded job on a runtime of its own. */
async function runAlone(id: string, run: (ctx: JobContext) => Promise<void>): Promise<string> {
  const handler = { ...createVideoHandler({ sql: db.sql, dataDir, config, fetchImpl }), run: async (ctx: JobContext) => { await run(ctx); return { result: {}, artifactVersionId: null }; } };
  const alone = createJobRuntime({ sql: db.sql, handlers: { video: handler }, config, dataDir });
  alone.start();
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { state } = (await getJobById(db.sql, id))!;
      if (state !== 'queued' && state !== 'running') return state;
      if ((await getJobById(db.sql, id))!.lockedBy === ANOTHER) return 'taken';
      assert.ok(Date.now() < deadline, 'job stuck');
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    await alone.stop(500);
  }
}

test('upload links are written at once and cleared again; a run that lost the job may not record any', async () => {
  const seen: string[][] = [];
  const id = await seedJob('c');
  const links = async () => seen.push((await getJobById(db.sql, id))!.providerUploads);
  assert.equal(await runAlone(id, async (ctx) => {
    await ctx.setProviderUploads(LINKS);
    await links();
    await ctx.clearProviderUploads();
    await links();
  }), 'succeeded');
  assert.deepEqual(seen, [LINKS, []]);

  const stolen = await seedJob('d');
  let paid = false;
  assert.equal(await runAlone(stolen, async (ctx) => {
    await db.sql`update studio.jobs set locked_by = ${ANOTHER} where id = ${stolen}`;
    await ctx.setProviderUploads(LINKS);
    paid = true;
  }), 'taken');
  assert.equal(paid, false);
  assert.deepEqual((await getJobById(db.sql, stolen))!.providerUploads, []);
  await db.sql`delete from studio.jobs where id = ${stolen}`;
});

const PRESENTER = { model: 'fal_heygen_avatar_6_turbo' };
const savedFalKey = process.env.FAL_KEY;
after(() => { if (savedFalKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = savedFalKey; });

/** 25 seconds of narration: 27 is the shortest this format allows, so the master plays it slower. */
async function recordTake(): Promise<{ id: number; file: string }> {
  const speech = (await synthesizeLocalSpeech('This voice is made by the studio for a test, and it keeps talking for a while. '.repeat(8))).subarray(44);
  assert.ok(speech.length >= 25 * 96_000, 'enough speech');
  const id = await saveVoiceoverTake(db.sql, CODE, await storedScenes(), { starts: [0, 4, 10, 16, 21], totalSec: 25 });
  const file = resolveArtifactFilePath(CODE, (await getVersion(db.sql, id))!.filename, dataDir);
  fs.writeFileSync(file, pcmToWav(speech.subarray(0, 25 * 96_000), 48_000));
  return { id, file };
}

/** A drawn picture, stored the way the upload route stores one. */
async function uploadImage(colour: string): Promise<{ versionId: number; filename: string; sha256: string; width: number; height: number }> {
  const drawn = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=1080x1920`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  const size = { sha256: createHash('sha256').update(drawn).digest('hex'), width: 1080, height: 1920 };
  const version = await reserveVersion(db.sql, {
    topicCode: CODE, kind: 'presenter_image', sceneNumber: null, fingerprint: size.sha256, revisions: {}, jobId: null, provider: 'upload', model: null, createdBy: null, createdByLabel: 'Test', ext: 'png',
  });
  fs.writeFileSync(resolveArtifactFilePath(CODE, version.filename, dataDir), drawn);
  await completeVersion(db.sql, version.id, { details: size });
  await activateVersion(db.sql, version.id);
  const image = { versionId: version.id, filename: version.filename, ...size };
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, presenterImage: image } }));
  return image;
}

async function restart(): Promise<void> {
  await runtime.stop(500);
  const handler = createVideoHandler({ sql: db.sql, dataDir, config, fetchImpl, routing: () => 'one-pass', ready: () => connected, headers: () => ({}), sleep: () => new Promise((r) => setTimeout(r, 2)) });
  runtime = createJobRuntime({ sql: db.sql, handlers: { video: handler }, config, dataDir });
  service = createJobService({ sql: db.sql, handlers: { video: handler }, config });
  setCurrentJobRuntime(runtime);
  runtime.start();
}
async function untilTask(id: string): Promise<void> {
  while (!(await getJobById(db.sql, id))?.providerTaskId) await new Promise((r) => setTimeout(r, 10));
}

test('a presenter video is refused, with nothing uploaded, until the voiceover and the image are there', async () => {
  process.env.FAL_KEY = 'fal-key';
  await restart();
  connected = { ...NO_VIDEO_PROVIDERS, runway: true };
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, voiceoverSkipped: true, presenterImage: undefined } }));
  await assert.rejects(submit(PRESENTER), /fal\.ai is not connected/);
  connected = { ...NO_VIDEO_PROVIDERS, fal: true };
  await assert.rejects(submit(PRESENTER), /Generate the voiceover first/);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, voiceoverSkipped: undefined } }));
  const { file } = await recordTake();
  await assert.rejects(submit(PRESENTER), /Upload a presenter image/);

  // The browser can write any version id into the run, so each of these names something that is not this topic's checked image.
  const old = await uploadImage('white');
  const image = await uploadImage('teal');
  const claim = (over: object) => edit((r) => ({ ...r, stage4: { ...r.stage4!, presenterImage: { ...image, ...over } } }));
  for (const [name, over] of Object.entries({
    'another file kind': { versionId: (await activeVersion(db.sql, CODE, 'voiceover'))!.id }, 'no such version': { versionId: 999_999 },
    'a replaced image': old, 'another hash': { sha256: 'f'.repeat(64) },
  })) {
    await claim(over);
    await assert.rejects(submit(PRESENTER), /Upload a presenter image/, name);
  }
  await claim({});
  const stored = resolveArtifactFilePath(CODE, image.filename, dataDir);
  const bytes = fs.readFileSync(stored);
  await db.sql`update studio.artifact_versions set topic_code = '014' where id = ${image.versionId}`;
  await assert.rejects(submit(PRESENTER), /Upload a presenter image/, 'another topic');
  await db.sql`update studio.artifact_versions set topic_code = ${CODE} where id = ${image.versionId}`;
  fs.writeFileSync(stored, 'changed on disk');
  await assert.rejects(submit(PRESENTER), /Upload a presenter image/, 'changed bytes');
  fs.rmSync(stored);
  await assert.rejects(submit(PRESENTER), /Upload a presenter image/, 'no file');
  fs.writeFileSync(stored, bytes);
  fs.renameSync(file, `${file}.away`);
  await assert.rejects(submit(PRESENTER), /Generate the voiceover first/, 'no take file');
  fs.renameSync(`${file}.away`, file);
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, verificationStatus: 'draft' } }));
  await assert.rejects(submit(PRESENTER), /Approve the storyboard/);
  await edit((r) => ({ ...r, stage3: { ...r.stage3!, verificationStatus: 'approved' } }));
  assert.deepEqual(falCounts(), [0, 0, 0]);
});

test('a presenter video is made from the narration as the master plays it, and one image', async () => {
  const take = (await activeVersion(db.sql, CODE, 'voiceover'))!;
  const image = (await storedRun()).stage4!.presenterImage!;
  const job = await make(PRESENTER);
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
  assert.deepEqual(falCounts(), [2, 1, 2]);
  const [wav, picture] = fal.uploads;
  assert.deepEqual(Object.keys(fal.posts[0]).sort(), ['audio_url', 'image_url', 'resolution']);
  assert.deepEqual(fal.deletes, [fal.posts[0].audio_url, fal.posts[0].image_url]);
  assert.ok(picture.equals(fs.readFileSync(resolveArtifactFilePath(CODE, image.filename, dataDir))));

  // The same samples, at the same tempo and length, as the narration a master is mixed from.
  const workDir = fs.mkdtempSync(path.join(dataDir, 'mix-'));
  const { dryNarration } = await renderMasterAudio({
    scenes: [], durationSec: 27, workDir, savedVoiceover: resolveArtifactFilePath(CODE, take.filename, dataDir), narrationSpeed: 25 / 27, needDryNarration: true,
  });
  assert.equal(wav.length, 44 + 27 * 96_000);
  assert.equal(wav.length, dryNarration!.length);
  let worst = 0;
  for (let i = 44; i < wav.length; i += 2) worst = Math.max(worst, Math.abs(wav.readInt16LE(i) - dryNarration!.readInt16LE(i)));
  assert.ok(worst <= 1, `samples differ by up to ${worst}`);

  const { details, model, provider } = (await activeVersion(db.sql, CODE, 'video'))!;
  assert.deepEqual([model, provider], [PRESENTER.model, 'fal']);
  assert.deepEqual(
    [details.pictureKind, details.voiceoverVersionId, details.imageHash, details.filmSec, details.totalSec, details.uploads, details.shots],
    ['presenter', take.id, image.sha256, 30, 27, 'deleted', [{ sceneNumber: 1, fromSec: 0, toSec: 27 }]],
  );
  const record = (await getJobById(db.sql, job.id))!;
  assert.deepEqual([record.params.durationSec, record.params.pictureKind, record.providerUploads], [27, 'presenter', []]);
  assert.equal('providerUploads' in job, false);
  await edit((r) => ({ ...r, stage4: { ...r.stage4!, pictureKind: 'presenter' } }));
  assert.deepEqual([(await visuals()).mode, (await visuals()).blockedReason], ['video', null]);
  assert.equal((await submit(PRESENTER)).deduplicated, 'succeeded', 'the same take and image are not bought again');
  assert.deepEqual(falCounts(), [2, 1, 2]);
});

test('a new take or image puts the presenter film out of date, and one changed while the job waited is not paid for', async () => {
  const change = { take: recordTake, image: () => uploadImage('orange') };
  for (const [name, edited] of Object.entries(change)) {
    const before = falCounts();
    await runtime.stop(500);
    const { job } = await submit({ ...PRESENTER, force: true });
    await edited();
    assert.match((await visuals()).blockedReason!, /presenter image changed after the presenter video was made/, name);
    await restart();
    const refused = await settle(job);
    assert.equal(refused.state, 'failed', name);
    assert.match(refused.error!.message, /changed after this video was queued/, name);
    assert.deepEqual(falCounts(), before, `${name}: no upload and no request`);
  }
});

test('a presenter job stopped while fal.ai works is collected later: its files are still there, and it is paid once', async () => {
  const [uploads, posts, deletes] = falCounts();
  fal.status = 'IN_PROGRESS';
  const { job } = await submit(PRESENTER);
  await untilTask(job.id);
  await runtime.stop(500);
  const waiting = (await getJobById(db.sql, job.id))!;
  assert.deepEqual([waiting.state, waiting.providerUploads.length], ['queued', 2]);
  assert.deepEqual(falCounts(), [uploads + 2, posts + 1, deletes], 'nothing is deleted while the task runs');

  fal.status = 'COMPLETED';
  await restart();
  const done = await settle(job);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(falCounts(), [uploads + 2, posts + 1, deletes + 2]);
  assert.deepEqual(fal.deletes.slice(deletes), waiting.providerUploads);
  assert.deepEqual((await getJobById(db.sql, job.id))!.providerUploads, []);
  assert.equal((await visuals()).blockedReason, null);
});

test('Retry after our own time limit polls the same presenter task', async () => {
  const [uploads, posts, deletes] = falCounts();
  const { videoPollTimeoutMs } = config;
  config.videoPollTimeoutMs = 20;
  fal.status = 'IN_PROGRESS';
  const slow = await make({ ...PRESENTER, force: true });
  config.videoPollTimeoutMs = videoPollTimeoutMs;
  fal.status = 'COMPLETED';
  assert.match(slow.error!.message, /not charged again/);
  assert.deepEqual(falCounts(), [uploads + 2, posts + 1, deletes]);
  const done = await settle((await service.retry(slow.id, principal, {})).job);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(falCounts(), [uploads + 2, posts + 1, deletes + 2]);
});

test('cancelling a presenter job stops the task and deletes its files', async () => {
  const [uploads, posts, deletes] = falCounts();
  fal.status = 'IN_PROGRESS';
  const { job } = await submit({ ...PRESENTER, force: true });
  await untilTask(job.id);
  await service.cancel(job.id, admin);
  assert.equal((await settle(job)).state, 'cancelled');
  fal.status = 'COMPLETED';
  assert.equal(fal.cancels, 1);
  assert.deepEqual(falCounts(), [uploads + 2, posts + 1, deletes + 2]);
});

test('a presenter film of the wrong length, or that is no video, is charged but never used', async () => {
  const kept = (await activeVersion(db.sql, CODE, 'video'))!.id;
  const short = path.join(dataDir, 'short.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=72x128:r=10:d=10', '-pix_fmt', 'yuv420p', short]);
  for (const [film, message] of [
    [fs.readFileSync(short), /^The presenter video came back at 10 seconds for a 27 second voiceover\. It was not used\.$/],
    [Buffer.concat([mp4.subarray(0, 32), Buffer.alloc(4096)]), /could not read the finished presenter video/],
  ] as const) {
    const posts = fal.posts.length;
    fal.film = () => film;
    const job = await make({ ...PRESENTER, force: true });
    fal.film = () => mp4;
    assert.equal(job.state, 'failed');
    assert.match(job.error!.message, message);
    assert.equal(job.error!.retryable, false);
    assert.equal(fal.posts.length, posts + 1, 'not bought again by itself');
    assert.notEqual((await getJobById(db.sql, job.id))!.spentAt, null);
    const [failed] = await listVersions(db.sql, CODE, { kind: 'video' });
    assert.deepEqual([failed.status, failed.details.reason], ['failed', 'unusable']);
    assert.equal(fs.existsSync(resolveArtifactFilePath(CODE, failed.filename, dataDir)), false);
  }
  assert.equal((await activeVersion(db.sql, CODE, 'video'))!.id, kept);
});
