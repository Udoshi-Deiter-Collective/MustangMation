import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LEGACY_WORKSPACE_ID } from '../../db/workspaceScope';
import test, { after, before } from 'node:test';
import type { JobStepId } from '../../../src/types/jobs';
import type { ProductionRun } from '../../../src/types/pipeline';
import { diffItem } from '../../../src/utils/itemFields';
import { narrationStaleMessage } from '../../../src/utils/provenanceCopy';
import { bootstrapStorage } from '../../db/firstStart';
import { setSqlForTests } from '../../db/pool';
import { createTestDatabase, type TestDatabase } from '../../db/testDb';
import { applyWriteBatch, readItem, readSnapshot } from '../../db/workspaceRepository';
import { RUN_CHANGED_MESSAGE } from '../../headlessRenderer';
import { pcmToWav } from '../../providerClient';
import { adoptLegacyArtifacts } from '../../provenance/adoption';
import {
  activateVersion, activeVersion, completeVersion, listVersions, reserveVersion,
} from '../../provenance/artifacts';
import { jobFingerprint, runRevisions, sceneNarrationHashes } from '../../provenance/revisions';
import { getTopicRenderDir, resolveArtifactFilePath } from '../../storage';
import { jobConfig, type JobConfig } from '../config';
import { enqueueJob, getJobById, requestCancel, type JobRecord } from '../repository';
import { createJobRuntime } from '../runtime';
import type { JobContext, JobHandler, JobPrincipal } from '../types';
import { createJobService } from '../service';
import { createRenderHandler } from './render';
import { createTtsHandler } from './tts';

const TOPIC = 13;
const CODE = '013';
const principal: JobPrincipal = { userId: null, label: 'Test', role: 'editor', via: 'api' };
const baseConfig: JobConfig = {
  ...jobConfig({}),
  pollIntervalMs: 50,
  heartbeatSeconds: 1,
  leaseSeconds: 3,
  retry: { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 60_000 },
};

let dataDir: string;
let db: TestDatabase;

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-job-'));
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapStorage(db.sql, { dataDir });
  // As at studio boot: the one-time legacy adoption records the seed's pre-tracking storyboard approvals (P2 CR-01).
  await adoptLegacyArtifacts(db.sql, { dataDir });
});

after(async () => {
  setSqlForTests(null);
  await db.drop();
  await rm(dataDir, { force: true, recursive: true });
});

async function waitFor<T>(fn: () => Promise<T | null | false>, timeoutMs = 120_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const waitTerminal = (id: string): Promise<JobRecord> =>
  waitFor(async () => {
    const j = await getJobById(db.sql, id);
    return j && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(j.state) ? j : null;
  });

interface Harness {
  handler: ReturnType<typeof createRenderHandler>;
  steps: JobStepId[];
  progress: number[];
  onStep?: (step: JobStepId) => Promise<void>;
  stop(): Promise<void>;
  submit(topicId?: number): Promise<JobRecord>;
  rt: ReturnType<typeof createJobRuntime>;
}

function harness(config: JobConfig = baseConfig): Harness {
  const handler = createRenderHandler({ sql: db.sql, dataDir, config });
  const h = { steps: [] as JobStepId[], progress: [] as number[] } as Harness;
  const wrapped: JobHandler = {
    ...handler,
    prepare: (input, p) => handler.prepare(input, p),
    run: (ctx: JobContext) => handler.run({
      ...ctx,
      setStep: async (step) => { h.steps.push(step); await ctx.setStep(step); await h.onStep?.(step); },
      setProgress: (pct) => { h.progress.push(pct); ctx.setProgress(pct); },
    }),
  };
  h.handler = handler;
  h.rt = createJobRuntime({ sql: db.sql, handlers: { render: wrapped }, config, dataDir });
  h.rt.start();
  h.stop = () => h.rt.stop(500);
  h.submit = async (topicId = TOPIC) => {
    const p = await handler.prepare({ kind: 'render', topicId, force: true }, principal);
    const { job } = await enqueueJob(db.sql, {
      workspaceId: LEGACY_WORKSPACE_ID, kind: 'render', topicId: p.topicId, topicCode: p.topicCode, sceneNumber: null,
      fingerprint: jobFingerprint('render', p.topicCode, p.fingerprintInputs), serialKey: p.serialKey, forced: true,
      paid: p.paid, provider: p.provider, params: p.params, steps: p.steps, maxAttempts: config.retry.maxAttempts,
      dependsOn: null, createdBy: null, createdByLabel: 'Test', createdVia: 'api', correlationId: null,
    }, handler);
    h.rt.kick('render');
    return job;
  };
  return h;
}

const topicDir = (): string => getTopicRenderDir(CODE, dataDir);
const workDirs = (): string[] => fs.readdirSync(topicDir()).filter((n) => n.startsWith('.render-'));

async function currentRun(): Promise<ProductionRun> {
  return (await readItem(db.sql, 'run', TOPIC))!.value as ProductionRun;
}

test('renders a versioned master with real steps, progress and provenance revisions', async () => {
  const h = harness();
  try {
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'succeeded', done.errorMessage ?? '');
    const order = ['narration', 'captions', 'encoding', 'qa_checks'] as const;
    assert.deepEqual(h.steps.filter((s) => (order as readonly string[]).includes(s)), [...order]);
    assert.ok(h.progress.some((p) => p > 0 && p < 100), JSON.stringify(h.progress.slice(0, 5)));

    const master = await activeVersion(db.sql, CODE, 'master');
    assert.ok(master);
    assert.equal(master.version, 1);
    assert.equal(master.filename, 'VID_013_1080x1920_30fps_master_v1.mp4');
    assert.ok(fs.existsSync(resolveArtifactFilePath(CODE, master.filename, dataDir)));

    const run = await currentRun();
    const revs = runRevisions(run, (await readItem(db.sql, 'topic', TOPIC))!.value!['title' as never] as string)!;
    assert.equal(master.storyboardRevision, revs.storyboard);
    assert.equal(master.captionRevision, revs.captions);
    assert.equal(master.visualRevision, revs.visuals);
    assert.ok(master.inputRevision);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.render_artifacts where topic_code = ${CODE} and filename = ${master.filename}`;
    assert.equal(n, 1);
    assert.equal(run.stage4?.masterRender?.filename, master.filename);
    assert.deepEqual(done.result, { kind: 'render', master: run.stage4?.masterRender, artifactVersionId: master.id });
    assert.equal(await h.handler.reuseSucceeded(done), true);
  } finally {
    await h.stop();
  }
});

test('a forced second render supersedes v1 without touching its file; reuse follows the file', async () => {
  const h = harness();
  try {
    const first = (await activeVersion(db.sql, CODE, 'master'))!;
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'succeeded', done.errorMessage ?? '');
    const second = (await activeVersion(db.sql, CODE, 'master'))!;
    assert.equal(second.version, 2);
    const versions = await listVersions(db.sql, CODE, { kind: 'master' });
    assert.equal(versions.find((v) => v.id === first.id)?.status, 'superseded');
    assert.ok(fs.existsSync(resolveArtifactFilePath(CODE, first.filename, dataDir)));

    assert.equal(await h.handler.reuseSucceeded(done), true);
    fs.renameSync(resolveArtifactFilePath(CODE, second.filename, dataDir), path.join(dataDir, 'moved.mp4'));
    assert.equal(await h.handler.reuseSucceeded(done), false);
    fs.renameSync(path.join(dataDir, 'moved.mp4'), resolveArtifactFilePath(CODE, second.filename, dataDir));
  } finally {
    await h.stop();
  }
});

test('an unapproved storyboard is refused with 400 before any job or version exists', async () => {
  const handler = createRenderHandler({ sql: db.sql, dataDir, config: baseConfig });
  const seed = await currentRun();
  const topic = (await readItem(db.sql, 'topic', TOPIC))!.value as Record<string, unknown>;
  const created = await applyWriteBatch(db.sql, [
    { op: 'create', kind: 'topic', id: 146, value: { ...topic, id: 146, topicCode: '146' } },
    { op: 'create', kind: 'run', id: 146, value: { ...seed, topicId: 146, stage3: { ...seed.stage3!, verificationStatus: 'draft' } } as unknown as Record<string, unknown> },
  ], { atomic: true });
  assert.ok(created.results.every((r) => r.status === 'applied'), JSON.stringify(created.results));
  await assert.rejects(
    handler.prepare({ kind: 'render', topicId: 146 }, principal),
    (e: { statusCode?: number; message: string }) => e.statusCode === 400 && e.message === 'Approve a storyboard before rendering a master.',
  );
  const [{ jobs }] = await db.sql<{ jobs: number }[]>`select count(*)::int as jobs from studio.jobs where topic_id = 146`;
  assert.equal(jobs, 0);
  assert.equal((await listVersions(db.sql, '146')).length, 0);
});

test('cancel during encoding kills FFmpeg, cancels the version and removes the work directory', async () => {
  const h = harness();
  try {
    let cancelled = false;
    h.onStep = async (step) => {
      if (step !== 'encoding' || cancelled) return;
      cancelled = true;
      // Cancel shortly after encoding starts so FFmpeg is running.
      setTimeout(() => { void requestCancel(db.sql, job.id, LEGACY_WORKSPACE_ID, 'Test').then(() => h.rt.cancelLocal(job.id)); }, 500);
    };
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'cancelled');
    const version = (await listVersions(db.sql, CODE, { kind: 'master' }))[0];
    assert.equal(version.status, 'cancelled');
    assert.equal(fs.existsSync(resolveArtifactFilePath(CODE, version.filename, dataDir)), false);
    assert.deepEqual(workDirs(), []);
    const processes = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    assert.equal(processes.includes(topicDir()), false, 'an ffmpeg process still references the topic directory');
    assert.equal((await activeVersion(db.sql, CODE, 'master'))?.version, 2);
  } finally {
    await h.stop();
  }
});

test('a render timeout is a retryable TIMED_OUT failure that cleans up', async () => {
  const h = harness({ ...baseConfig, renderTimeoutMs: 1000 });
  try {
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorCode, 'TIMED_OUT');
    assert.equal(done.attempt, 2);
    assert.deepEqual(workDirs(), []);
    const failed = (await listVersions(db.sql, CODE, { kind: 'master' })).filter((v) => v.status === 'failed');
    assert.ok(failed.length >= 2);
    assert.equal((await activeVersion(db.sql, CODE, 'master'))?.version, 2);
  } finally {
    await h.stop();
  }
});

test('an edit to render inputs during the render fails with RUN_CHANGED and keeps the previous master', async () => {
  const h = harness();
  try {
    let edited = false;
    h.onStep = async (step) => {
      if (step !== 'encoding' || edited) return;
      edited = true;
      const stored = (await readItem(db.sql, 'run', TOPIC))!;
      const before = stored.value as ProductionRun;
      const scenes = before.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, kineticText: `${s.kineticText} now` } : s));
      const next: ProductionRun = { ...before, stage3: { ...before.stage3!, scenes } };
      const res = await applyWriteBatch(db.sql, [{
        op: 'update', kind: 'run', id: TOPIC, baseVersion: stored.version, changes: diffItem('run', TOPIC, before, next),
      }], { atomic: true });
      assert.ok(res.results.every((r) => r.status === 'applied'));
    };
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorCode, 'RUN_CHANGED');
    assert.match(done.errorMessage ?? '', /run changed/i);
    assert.ok(RUN_CHANGED_MESSAGE.length > 0);
    const latest = (await listVersions(db.sql, CODE, { kind: 'master' }))[0];
    assert.equal(latest.status, 'failed');
    assert.equal(latest.details.reason, 'run_changed');
    assert.equal((await activeVersion(db.sql, CODE, 'master'))?.version, 2);
  } finally {
    await h.stop();
  }
});

test('a stale work directory is removed when the next render starts', async () => {
  const stale = path.join(topicDir(), '.render-abc');
  fs.mkdirSync(stale);
  fs.writeFileSync(path.join(stale, 'junk.pcm'), 'x');
  const h = harness();
  try {
    const job = await h.submit();
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'succeeded', done.errorMessage ?? '');
    assert.equal(fs.existsSync(stale), false);
    assert.deepEqual(workDirs(), []);
  } finally {
    await h.stop();
  }
});

test('a queued render whose fingerprinted inputs changed is refused before rendering (WR-02)', async () => {
  const handler = createRenderHandler({ sql: db.sql, dataDir, config: baseConfig });
  const p = await handler.prepare({ kind: 'render', topicId: TOPIC, force: true }, principal);
  assert.deepEqual((p.params as { routing?: unknown }).routing, { voiceover: 'studio', captions: 'studio' });
  const { job } = await enqueueJob(db.sql, {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'render', topicId: p.topicId, topicCode: p.topicCode, sceneNumber: null,
    fingerprint: jobFingerprint('render', p.topicCode, p.fingerprintInputs), serialKey: p.serialKey, forced: true,
    paid: p.paid, provider: p.provider, params: p.params, steps: p.steps, maxAttempts: 1,
    dependsOn: null, createdBy: null, createdByLabel: 'Test', createdVia: 'api', correlationId: null,
  }, handler);
  const toggleBrandMark = async (): Promise<void> => {
    const stored = (await readItem(db.sql, 'run', TOPIC))!;
    const before = stored.value as ProductionRun;
    const audioDirection = { ...before.stage4!.audioDirection, includeBrandMark: !(before.stage4!.audioDirection.includeBrandMark ?? true) };
    const next: ProductionRun = { ...before, stage4: { ...before.stage4!, audioDirection } };
    const res = await applyWriteBatch(db.sql, [{
      op: 'update', kind: 'run', id: TOPIC, baseVersion: stored.version, changes: diffItem('run', TOPIC, before, next),
    }], { atomic: true });
    assert.ok(res.results.every((r) => r.status === 'applied'), JSON.stringify(res.results));
  };
  const mastersBefore = (await listVersions(db.sql, CODE, { kind: 'master' })).length;
  await toggleBrandMark();
  const rt = createJobRuntime({ sql: db.sql, handlers: { render: handler }, config: baseConfig, dataDir });
  rt.start();
  try {
    const done = await waitTerminal(job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.errorCode, 'RUN_CHANGED');
    assert.equal((await listVersions(db.sql, CODE, { kind: 'master' })).length, mastersBefore, 'nothing was rendered');
  } finally {
    await rt.stop(500);
    await toggleBrandMark();
  }
});

test('a render is refused with 409 NARRATION_STALE naming the changed scenes', async () => {
  const handler = createRenderHandler({ sql: db.sql, dataDir, config: baseConfig });
  const run = await currentRun();
  const hashes = sceneNarrationHashes(run.stage3!.scenes);
  const scene2 = hashes.find((h) => h.sceneNumber === 2);
  assert.ok(scene2, 'fixture has a scene 2');
  const baseline = hashes.map((h) => (h.sceneNumber === 2 ? { ...h, hash: 'f'.repeat(64) } : h));
  const reserved = await reserveVersion(db.sql, {
    topicCode: CODE, kind: 'voiceover', sceneNumber: null, fingerprint: 'a'.repeat(64), revisions: {}, jobId: null,
    provider: 'studio', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, reserved.id, { details: { sceneNarration: baseline } });
  await activateVersion(db.sql, reserved.id);
  const jobsBefore = (await db.sql<{ n: number }[]>`select count(*)::int as n from studio.jobs`)[0].n;
  const versionsBefore = (await listVersions(db.sql, CODE)).length;
  await assert.rejects(
    handler.prepare({ kind: 'render', topicId: TOPIC }, principal),
    (e: { statusCode?: number; code?: string; details?: { changedScenes?: number[] }; message: string }) =>
      e.statusCode === 409 && e.code === 'NARRATION_STALE' && JSON.stringify(e.details?.changedScenes) === '[2]'
      && e.message === narrationStaleMessage([2]),
  );
  assert.equal((await db.sql<{ n: number }[]>`select count(*)::int as n from studio.jobs`)[0].n, jobsBefore);
  assert.equal((await listVersions(db.sql, CODE)).length, versionsBefore);
  // Touch the snapshot reader so a regression in the fixture surfaces here rather than in teardown.
  assert.ok((await readSnapshot(db.sql)).workspace.runs[TOPIC]);
});

test('a Gemini voiceover and the render chained to it both succeed', async () => {
  // A 20 s tone, so the take is audible and fits inside the storyboard without a tempo change.
  const pcm = Buffer.alloc(24000 * 20 * 2);
  for (let i = 0; i < pcm.length / 2; i += 1) pcm.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / 24000)), i * 2);
  const tts = createTtsHandler({
    sql: db.sql, dataDir, config: baseConfig,
    settings: () => ({ provider: 'gemini', voice: 'Kore', style: '', model: 'm', elevenLabsVoiceId: null }),
    captionsRoute: () => 'studio',
    synthesize: async () => ({ audioBase64: pcmToWav(pcm, 24000).toString('base64'), mimeType: 'audio/wav', generatedAt: new Date().toISOString(), provider: 'gemini' }),
    transcribe: async () => assert.fail('captions are routed to studio'),
  });
  const handlers = { tts, render: createRenderHandler({ sql: db.sql, dataDir, config: baseConfig }) };
  const service = createJobService({ sql: db.sql, handlers, config: baseConfig });
  const rt = createJobRuntime({ sql: db.sql, handlers, config: baseConfig, dataDir });
  rt.start();
  try {
    const submitted = await service.submit({ kind: 'tts', topicId: TOPIC, then: 'render' }, principal);
    assert.ok(submitted.chained, 'the render waits for the voiceover');
    rt.kick();
    const voiced = await waitTerminal(submitted.job.id);
    assert.equal(voiced.state, 'succeeded', voiced.errorMessage ?? '');
    const rendered = await waitTerminal(submitted.chained.id);
    assert.notEqual(rendered.errorCode, 'RUN_CHANGED');
    assert.equal(rendered.state, 'succeeded', rendered.errorMessage ?? '');
  } finally {
    await rt.stop(500);
  }
});
