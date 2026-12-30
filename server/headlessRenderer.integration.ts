import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MasterRenderResult } from '../src/types/media';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { narrationTimeline } from '../src/utils/narrationTimeline';
import { alignWithFlite, placeOnMaster } from './captionAlign';
import { fitVoiceover, measureLeadTrim, synthesizeLocalSpeech } from './headlessAudio';
import { pcmToWav } from './providerClient';
import { handleMcpJsonRpc } from './mcpServer';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createJobRuntime, setCurrentJobRuntime } from './jobs/runtime';
import { createJobService } from './jobs/service';
import { SERVICE_PRINCIPAL } from './auth/context';
import { resolveArtifactFilePath } from './storage';
import { createTestDatabase } from './db/testDb';
import { setSqlForTests } from './db/pool';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { applyWriteBatch, readSnapshot } from './db/workspaceRepository';
import { adoptLegacyArtifacts } from './provenance/adoption';
import { grantApproval } from './provenance/approvals';
import { storyboardApprovalRevision } from './provenance/revisions';
import { createTestUser, principalFor } from './testSupport/authHarness';

test('renders the rapid sample and a 65-second MCP fixture with all eleven file checks passing', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-test-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapFixture(db.sql, { dataDir });
    // As at studio boot: the one-time legacy adoption records the seed's pre-tracking storyboard approvals (P2 CR-01).
    await adoptLegacyArtifacts(db.sql, { dataDir });
    const workspace = (await readSnapshot(db.sql)).workspace;
    const seed = workspace.runs[13];
    const topic = workspace.topics.find((entry) => entry.id === 13)!;
    // The rapid sample renders through the durable job service, the only render path.
    const config = { ...jobConfig({RENDER_ENGINE:'canvas'}), pollIntervalMs: 100 };
    const handlers = createJobHandlers({ sql: db.sql, dataDir, config });
    const rapidRuntime = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
    const jobPrincipal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;
    const service = createJobService({ sql: db.sql, handlers, config });
    setCurrentJobRuntime(rapidRuntime);
    rapidRuntime.start();
    try {
      const submitted = await service.submit({ kind: 'render', topicId: 13 }, jobPrincipal);
      const deadline = Date.now() + 180_000;
      let view = await service.get(submitted.job.id, jobPrincipal);
      while (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(view.state)) {
        assert.ok(Date.now() < deadline, 'rapid render did not finish');
        await new Promise((resolve) => setTimeout(resolve, 250));
        view = await service.get(submitted.job.id, jobPrincipal);
      }
      assert.equal(view.state, 'succeeded', JSON.stringify(view.error));
      const rapid = (view.result as { kind: 'render'; master: MasterRenderResult }).master;
      assert.equal(rapid.report.durationSec, 30);
      assert.equal(rapid.report.passedAllHardChecks, true, JSON.stringify(rapid.report.qaChecks.filter((c) => !c.passed)));
      assert.equal(rapid.narration, 'local-synthesis');
      assert.equal(rapid.report.qaChecks.length, 11);
      assert.equal(rapid.report.qaSchema, 'measured-1');
      const byId = (id: string) => rapid.report.qaChecks.find((c) => c.id === id);
      for (const check of rapid.report.qaChecks) assert.equal(check.passed, true, `${check.id}: ${check.measured}`);
      assert.ok(byId('bin-fonts'), 'fonts check present');
      assert.match(byId('bin-loudness')!.measured, /LUFS/);
      assert.match(rapid.filename, /_master_v1\.mp4$/);
    } finally {
      await rapidRuntime.stop(2000);
      setCurrentJobRuntime(null);
    }

    const crosspost = { ...topic, id: 145, topicCode: '145', title: 'Cross-post fixture' };
    const storyboard = seed.stage3!;
    const scenes = Array.from({ length: 15 }, (_, index) => ({
      ...storyboard.scenes[index % storyboard.scenes.length],
      sceneNumber: index + 1,
      startSec: index * (65 / 15),
      endSec: (index + 1) * (65 / 15),
    }));
    const created = await applyWriteBatch(db.sql, [
      { op: 'create', kind: 'topic', id: 145, value: crosspost as unknown as Record<string, unknown> },
      { op: 'create', kind: 'run', id: 145, value: { ...seed, topicId: 145, format: 'crosspost-65s', stage3: { ...storyboard, scenes } } as unknown as Record<string, unknown> },
    ], { atomic: true });
    assert.ok(created.results.every((r) => r.status === 'applied'), JSON.stringify(created.results));
    // A topic created after boot is approved only by a recorded, attributed approval.
    const { user } = await createTestUser(db.sql, { role: 'editor' });
    await grantApproval(db.sql, {
      topicId: 145, topicCode: '145', stage: 'storyboard', revision: storyboardApprovalRevision('crosspost-65s', scenes),
      artifactVersionId: null, details: {}, principal: principalFor(user), source: 'user', correlationId: null,
    });
    // The agent path runs through the durable job service; a runtime in this process plays the worker.
    const runtime = createJobRuntime({ sql: db.sql, handlers: createJobHandlers({ sql: db.sql, dataDir, config }), config, dataDir });
    setCurrentJobRuntime(runtime);
    runtime.start();
    let result: MasterRenderResult & { jobId: string; artifactVersionId: number };
    try {
      const response = await handleMcpJsonRpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'render_master_mp4', arguments: { topicId: 145, waitSeconds: 300 } },
      }, { dataDir, identity: SERVICE_PRINCIPAL, jobService: service });
      const body = response?.result as { isError?: boolean; content: { text: string }[] } | undefined;
      assert.ok(body, JSON.stringify(response));
      assert.ok(!body.isError, body.content[0].text);
      result = JSON.parse(body.content[0].text);
    } finally {
      await runtime.stop(2000);
      setCurrentJobRuntime(null);
    }
    assert.equal(result.report.durationSec, 65);
    assert.equal(result.report.qaChecks.length, 11);
    assert.equal(result.report.passedAllHardChecks, true);
    assert.match(result.filename, /^VID_145_1080x1920_30fps_master_v1\.mp4$/);
    assert.ok(result.jobId);
    assert.equal(typeof result.artifactVersionId, 'number');
    const artifact = await stat(resolveArtifactFilePath('145', result.filename, dataDir));
    assert.equal(artifact.size, result.report.sizeBytes);
    assert.equal((await readSnapshot(db.sql)).workspace.runs[145].stage4?.masterRender?.filename, result.filename);
    const [artifacts] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.render_artifacts where topic_code = '145' and source = 'studio-render'`;
    assert.equal(artifacts.n, 1);
    const [active] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.artifact_versions where topic_code = '145' and kind = 'master' and status = 'active'`;
    assert.equal(active.n, 1);
  } finally {
    setSqlForTests(null);
    await db.drop();
    await rm(dataDir, { force: true, recursive: true });
  }
});

// The stale-run guarantee (RUN_CHANGED, unrelated edits kept) is covered by server/jobs/handlers/render.integration.ts.

test('a storyboard whose first proof figure appears after 5 seconds fails the proof check and is saved under the failed name', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-late-proof-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapFixture(db.sql, { dataDir });
    const seed = (await readSnapshot(db.sql)).workspace.runs[13];
    const stripDigits = (value: unknown): unknown => {
      if (typeof value === 'string') return value.replace(/[0-9]/g, '');
      if (Array.isArray(value)) return value.map(stripDigits);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, stripDigits(inner)]));
      }
      return value;
    };
    const storyboard = seed.stage3!;
    const scenes = storyboard.scenes.map((scene) => {
      if (scene.startSec >= 6) return scene;
      const { sceneNumber, startSec, endSec, ...text } = scene;
      return { ...(stripDigits(text) as typeof text), sceneNumber, startSec, endSec };
    });
    const { renderHeadlessMaster } = await import('./headlessRenderer');
    const result = await renderHeadlessMaster({
      topicCode: '013', title: 'Late proof fixture', format: 'rapid-30s', storyboard: { ...storyboard, scenes },
      engine: 'canvas', includeBrandMark: false, dataDir, voiceoverPath: null, routing: { voiceover: 'studio', captions: 'studio' },
    });
    const proof = result.report.qaChecks.find((check) => check.id === 'bin-proof');
    assert.equal(proof?.status, 'fail', JSON.stringify(proof));
    assert.equal(result.report.passedAllHardChecks, false);
    assert.match(result.filename, /_failed/);
  } finally {
    setSqlForTests(null);
    await db.drop();
    await rm(dataDir, { force: true, recursive: true });
  }
});

test('a metric-callout storyboard with no stat fails the proof check: SCENE 01 and digit captions are not proof', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-no-proof-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapFixture(db.sql, { dataDir });
    const storyboard = (await readSnapshot(db.sql)).workspace.runs[13].stage3!;
    // Every scene falls back to the default metric-callout card, which draws "SCENE 0n"; the narration keeps a year
    // and a count so captions carry digits too. Nothing on screen is a figure value.
    const scenes = storyboard.scenes.map((scene, index) => ({
      ...scene,
      visualTemplate: 'metric-callout' as const,
      graphicLabels: {},
      kineticText: ['WHY RAINBOWS FORM', 'LIGHT CHANGES COURSE', 'WATER SPLITS LIGHT', 'FIND THE ANGLE', 'COLORS APPEAR'][index % 5],
      voiceover: index === 0 ? 'In 2024 we saw rainbows on 3 days.' : scene.voiceover.replace(/[0-9]/g, ''),
      highlightWords: [],
    }));
    const { renderHeadlessMaster } = await import('./headlessRenderer');
    const result = await renderHeadlessMaster({
      topicCode: '013', title: 'No proof fixture', format: 'rapid-30s', storyboard: { ...storyboard, scenes },
      engine: 'canvas', includeBrandMark: false, dataDir, voiceoverPath: null, routing: { voiceover: 'studio', captions: 'studio' },
    });
    const proof = result.report.qaChecks.find((check) => check.id === 'bin-proof');
    assert.equal(proof?.status, 'fail', JSON.stringify(proof));
    assert.equal(proof?.measured, 'None found');
    assert.match(result.filename, /_failed/);
  } finally {
    setSqlForTests(null);
    await db.drop();
    await rm(dataDir, { force: true, recursive: true });
  }
});

test('a studio take sets the length and scene cuts of its master, which passes all eleven checks', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-clock-'));
  try {
    const { renderHeadlessMaster } = await import('./headlessRenderer');
    const planned = SAMPLE_RUN_TOPIC_13.stage3!;
    // The sample's own script speaks for about 24 s; one more line brings the take inside the 27-32 s window.
    const scenes = planned.scenes.map((scene, i) => Object.freeze(i === planned.scenes.length - 1
      ? { ...scene, voiceover: `Try it with two cups and compare the marks in the morning, then tell us what you saw. ${scene.voiceover}` }
      : { ...scene }));
    const storyboard = Object.freeze({ ...planned, verificationStatus: 'approved' as const, scenes: Object.freeze(scenes) as unknown as typeof scenes });
    const text = scenes.map((scene) => scene.voiceover).join(' ');
    const speech = await synthesizeLocalSpeech(text);
    // A second of silence after the last word: fitting the file's length would speed the take up and shift every word.
    const take = pcmToWav(Buffer.concat([speech.subarray(44), Buffer.alloc(48000 * 2)]), 48000);
    const takePath = path.join(dataDir, 'take.wav');
    await writeFile(takePath, take);
    const aligned = await alignWithFlite(text);
    assert.equal(aligned?.source, 'flite');
    const leadTrimSec = await measureLeadTrim(takePath);
    const timeline = narrationTimeline(scenes, placeOnMaster(aligned.words, { offsetSec: 0, speed: 1, leadTrimSec }), 'rapid-30s', 'flite');
    assert.ok(!('problem' in timeline), JSON.stringify(timeline));
    assert.ok(Math.abs(timeline.durationSec - 30) > 0.1, `the take must not happen to match the plan: ${timeline.durationSec}`);

    const result = await renderHeadlessMaster({
      topicCode: '013', title: 'Narration clock fixture', format: 'rapid-30s', storyboard, dataDir,
      voiceoverPath: takePath, voiceoverProvider: 'studio', voiceoverVersion: { id: 1, fingerprint: 'f'.repeat(64) },
      routing: { voiceover: 'studio', captions: 'studio' }, timeline,
    });
    assert.ok(Math.abs(result.report.durationSec - timeline.durationSec) < 0.05, `${result.report.durationSec} vs ${timeline.durationSec}`);
    assert.equal(result.report.qaChecks.length, 11);
    assert.deepEqual(result.report.qaChecks.filter((check) => !check.passed), []);
    assert.equal(result.narration, 'saved-voiceover');
    assert.equal(result.narrationTiming?.speed, timeline.speed);

    const fast = await fitVoiceover(takePath, 28, undefined, 1.1);
    assert.equal(fast.timing.speed, 1.1);
    const heard = fast.pcm.length / 2 / 48000;
    assert.ok(Math.abs(fast.timing.sourceSec / heard - 1.1) < 1.1 * 0.005, `applied tempo ${fast.timing.sourceSec / heard}`);
  } finally {
    await rm(dataDir, { force: true, recursive: true });
  }
});
