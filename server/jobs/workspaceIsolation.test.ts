import { withExistingStoryboard } from '../testSupport/fixtureStart';
/**
 * Two accounts, each with its own starter Topic 013, against real PostgreSQL: durable jobs, artifact versions,
 * approvals, provenance and retention never cross from one account workspace into another, and the original library
 * keeps its own adopted media and approvals.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import express from 'express';
import type { JobListResponse, JobSubmitResponse, JobView } from '../../src/types/jobs';
import type { ProductionRun } from '../../src/types/pipeline';
import type { TopicProvenance } from '../../src/types/provenance';
import { stripView } from '../../src/utils/workspaceDiff';
import type { UserRow } from '../auth/users';
import { accountWorkspaceId } from '../db/accountWorkspaces';
import { setSqlForTests, type Sql } from '../db/pool';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';
import { readItem } from '../db/workspaceRepository';
import { LEGACY_WORKSPACE_ID, workspaceId } from '../db/workspaceScope';
import { apiErrorHandler } from '../errorHandler';
import { handleMcpJsonRpc } from '../mcpServer';
import type { runStage4TtsSynthesis } from '../pipelineService';
import { pcmToWav } from '../providerClient';
import { adoptLegacyArtifacts } from '../provenance/adoption';
import { latestApprovals } from '../provenance/approvals';
import { activateVersion, completeVersion, failVersion, getVersion, listVersions, reserveVersion } from '../provenance/artifacts';
import { registerProvenanceRoutes } from '../provenance/routes';
import { accountWorkspaceScope } from '../registerRoutes';
import { correlationMiddleware, newCorrelationId, runWithContext } from '../requestContext';
import { runRetentionPurge } from '../retention';
import { createSeedWorkspace } from '../storage';
import { createTestUser, principalFor, withPrincipal } from '../testSupport/authHarness';
import { jobConfig, type JobConfig } from './config';
import { createTtsHandler } from './handlers/tts';
import { getJobById, type JobRecord } from './repository';
import { registerJobRoutes } from './routes';
import { createJobRuntime } from './runtime';
import { createJobService } from './service';

after(async () => {
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

const config: JobConfig = {
  ...jobConfig({}),
  pollIntervalMs: 30,
  heartbeatSeconds: 1,
  leaseSeconds: 3,
  retry: { maxAttempts: 1, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 },
};
const WAV = pcmToWav(Buffer.alloc(24000 * 2 * 2), 24000);
const VOICEOVER_V1 = 'VID_013_voiceover_v1.wav';

function inWorkspace<T>(id: string, fn: () => T): T {
  return runWithContext({ correlationId: newCorrelationId(), user: 'Test', workspaceId: id }, fn);
}

function topicDir(dataDir: string, ws: string): string {
  return ws === LEGACY_WORKSPACE_ID
    ? path.join(dataDir, 'renders', 'topic_013')
    : path.join(dataDir, 'workspaces', ws, 'renders', 'topic_013');
}

async function startApp(sql: Sql, user: UserRow, register: (app: express.Express) => void): Promise<{ base: string; close: () => Promise<void> }> {
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(withPrincipal(principalFor(user)));
  // The production middleware: every /api/jobs and /api/topics request runs in the caller's account workspace.
  app.use('/api', accountWorkspaceScope(sql));
  register(app);
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function settled(sql: Sql, id: string, timeoutMs = 15000): Promise<JobRecord> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const job = await getJobById(sql, id);
    if (job && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.state)) return job;
    if (Date.now() > end) throw new Error(`job ${id} did not finish (state ${job?.state})`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('two accounts with Topic 013: jobs, versions, approvals, provenance and retention stay in their own workspace', async () => {
  const db = await createTestDatabase();
  const { sql } = db;
  setSqlForTests(sql);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-iso-'));
  const closers: Array<() => Promise<void>> = [];
  try {
    // The original library: Topic 013 with a pre-Phase-4 voiceover on disk and an approved storyboard.
    const legacy = structuredClone(stripView(createSeedWorkspace()));
    const legacyRun = legacy.runs[13] as ProductionRun;
    legacyRun.stage4 = { ...legacyRun.stage4!, ttsGeneratedAt: '2026-12-01T00:00:00.000Z', ttsProvider: 'studio' };
    await sql.begin((tx) => replaceWorkspaceData(tx, legacy));
    fs.mkdirSync(topicDir(dataDir, LEGACY_WORKSPACE_ID), { recursive: true });
    fs.writeFileSync(path.join(topicDir(dataDir, LEGACY_WORKSPACE_ID), 'VID_013_voiceover.wav'), WAV);
    const adopted = await adoptLegacyArtifacts(sql, { dataDir });
    assert.equal(adopted.versions, 1);
    assert.equal(adopted.approvals, 1);

    // Two editors: each gets a private library holding its own copy of Topic 013.
    const ana = (await createTestUser(sql, { displayName: 'Ana' })).user;
    const bea = (await createTestUser(sql, { displayName: 'Bea' })).user;
    const wsA = await accountWorkspaceId(sql, { userId: ana.id, displayName: ana.displayName });
    const wsB = await accountWorkspaceId(sql, { userId: bea.id, displayName: bea.displayName });
    assert.notEqual(wsA, wsB);
    await withExistingStoryboard(sql,principalFor(ana));
    await withExistingStoryboard(sql,principalFor(bea));
    assert.ok(wsA !== LEGACY_WORKSPACE_ID && wsB !== LEGACY_WORKSPACE_ID);

    const synthesized: Array<{ ws: string; text: string }> = [];
    const synthesize: typeof runStage4TtsSynthesis = async (params) => {
      synthesized.push({ ws: workspaceId(), text: params.text });
      return { audioBase64: WAV.toString('base64'), mimeType: 'audio/wav', generatedAt: new Date().toISOString(), provider: 'studio' };
    };
    const tts = createTtsHandler({
      sql, dataDir, config, synthesize,
      settings: () => ({ provider: 'studio', voice: 'Kore', style: '', model: null, elevenLabsVoiceId: null }),
    });
    const handlers = { tts };
    const service = createJobService({ sql, handlers, config });
    const register = (app: express.Express): void => {
      registerJobRoutes(app, { sql, dataDir, service });
      registerProvenanceRoutes(app, { sql, dataDir });
    };
    const appA = await startApp(sql, ana, register);
    closers.push(appA.close);
    const appB = await startApp(sql, bea, register);
    closers.push(appB.close);
    const provenanceOf = async (base: string): Promise<TopicProvenance> => {
      const res = await fetch(`${base}/api/topics/13/provenance`);
      assert.equal(res.status, 200);
      return (await res.json()) as TopicProvenance;
    };

    // New accounts inherit none of the original library's versions or approvals, and per-topic adoption writes nothing.
    for (const base of [appA.base, appB.base]) {
      const p = await provenanceOf(base);
      assert.deepEqual(p.versions, []);
      assert.equal(p.chain[0].state, 'not_approved', 'a starter run saying "approved" is not an approval');
      assert.equal(p.chain[0].legacy, false);
    }
    const rowsIn = async (table: 'artifact_versions' | 'approvals' | 'jobs', ws: string): Promise<number> =>
      (await sql<{ n: number }[]>`select count(*)::int as n from ${sql('studio.' + table)} where workspace_id = ${ws}`)[0].n;
    assert.equal(await rowsIn('artifact_versions', wsA), 0);
    assert.equal(await rowsIn('approvals', wsA), 0);
    assert.equal(await rowsIn('artifact_versions', LEGACY_WORKSPACE_ID), 1);
    assert.equal(await rowsIn('approvals', LEGACY_WORKSPACE_ID), 1);

    // Ana approves her storyboard; Bea's Topic 013 and the original library are unaffected.
    const before = await provenanceOf(appA.base);
    const approve = await fetch(`${appA.base}/api/topics/13/approvals`, json({ stage: 'storyboard', revision: before.chain[0].currentRevision }));
    assert.equal(approve.status, 201);
    assert.equal((await provenanceOf(appA.base)).chain[0].state, 'approved');
    assert.equal((await provenanceOf(appB.base)).chain[0].state, 'not_approved');
    assert.equal(await rowsIn('approvals', wsA), 1);
    assert.equal(await rowsIn('approvals', wsB), 0);
    assert.equal((await inWorkspace(wsB, () => latestApprovals(sql, 13))).storyboard, null);
    assert.equal((await inWorkspace(LEGACY_WORKSPACE_ID, () => latestApprovals(sql, 13))).storyboard?.source, 'migrated');

    // The same voiceover submit in each account is two jobs, never one deduplicated job.
    const submit = async (base: string): Promise<JobSubmitResponse> => {
      const res = await fetch(`${base}/api/jobs`, json({ kind: 'tts', topicId: 13 }));
      assert.equal(res.status, 202);
      return (await res.json()) as JobSubmitResponse;
    };
    const subA = await submit(appA.base);
    const subB = await submit(appB.base);
    assert.notEqual(subA.job.id, subB.job.id);
    assert.equal(subA.deduplicated, null);
    assert.equal(subB.deduplicated, null);
    // Within one account the same submit still deduplicates.
    const again = await submit(appA.base);
    assert.equal(again.job.id, subA.job.id);
    assert.equal(again.deduplicated, 'running');
    const [rowA, rowB] = [await getJobById(sql, subA.job.id), await getJobById(sql, subB.job.id)];
    assert.equal(rowA?.workspaceId, wsA);
    assert.equal(rowB?.workspaceId, wsB);
    assert.notEqual(rowA?.fingerprint, rowB?.fingerprint, 'the fingerprint is scoped to the workspace');
    assert.equal(rowA?.serialKey, rowB?.serialKey, 'serial keys only serialise within a workspace');

    // One account can neither list, read, cancel nor retry the other's job: it does not exist for them (404).
    const listB = (await (await fetch(`${appB.base}/api/jobs`)).json()) as JobListResponse;
    assert.deepEqual(listB.active.map((j) => j.id), [subB.job.id]);
    const listA = (await (await fetch(`${appA.base}/api/jobs?topicId=13`)).json()) as JobListResponse;
    assert.deepEqual(listA.active.map((j) => j.id), [subA.job.id]);
    const getOther = await fetch(`${appB.base}/api/jobs/${subA.job.id}`);
    assert.equal(getOther.status, 404);
    assert.equal(((await getOther.json()) as { code?: string }).code, 'JOB_NOT_FOUND');
    const cancelOther = await fetch(`${appB.base}/api/jobs/${subA.job.id}/cancel`, json({}));
    assert.equal(cancelOther.status, 404);
    const retryOther = await fetch(`${appB.base}/api/jobs/${subA.job.id}/retry`, json({}));
    assert.equal(retryOther.status, 404);
    assert.equal((await getJobById(sql, subA.job.id))?.cancelRequestedAt, null, 'the foreign cancel changed nothing');
    assert.equal((await fetch(`${appA.base}/api/jobs/${subA.job.id}`)).status, 200);

    // The MCP job tools follow the same rule for a personal token: the other account's job does not exist.
    const mcp = async (user: UserRow, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }> => {
      const res = await handleMcpJsonRpc(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { dataDir, identity: principalFor(user), jobService: service, noJobRuntime: true },
      );
      const result = res?.result as { isError?: boolean; content: { text: string }[] };
      return { isError: result.isError === true, body: JSON.parse(result.content[0].text) as Record<string, unknown> };
    };
    for (const [tool, args] of [['get_job', { jobId: subA.job.id }], ['cancel_job', { jobId: subA.job.id }]] as const) {
      const out = await mcp(bea, tool, args);
      assert.equal(out.isError, true, tool);
      assert.equal(out.body.code, 'JOB_NOT_FOUND', tool);
    }
    const mcpList = await mcp(bea, 'list_jobs', {});
    assert.deepEqual((mcpList.body.active as JobView[]).map((j) => j.id), [subB.job.id]);
    // An MCP submit deduplicates onto the caller's own job, never onto the other account's.
    const mcpSubmit = await mcp(bea, 'synthesize_voiceover', { topicId: 13, waitSeconds: 0 });
    assert.equal((mcpSubmit.body.job as JobView).id, subB.job.id);

    // The shared runtime runs each job against its own account's run and writes into that account's data directory.
    const runtime = createJobRuntime({ sql, handlers, config, dataDir });
    runtime.start();
    let doneA: JobRecord;
    let doneB: JobRecord;
    try {
      [doneA, doneB] = await Promise.all([settled(sql, subA.job.id), settled(sql, subB.job.id)]);
    } finally {
      await runtime.stop(1000);
    }
    assert.equal(doneA.state, 'succeeded', doneA.errorMessage ?? '');
    assert.equal(doneB.state, 'succeeded', doneB.errorMessage ?? '');
    assert.deepEqual(synthesized.map((s) => s.ws).sort(), [wsA, wsB].sort(), 'each synthesis ran in its job\'s workspace');

    const versionIdA = doneA.artifactVersionId!;
    const versionIdB = doneB.artifactVersionId!;
    assert.notEqual(versionIdA, versionIdB);
    const versionA = await inWorkspace(wsA, () => getVersion(sql, versionIdA));
    const versionB = await inWorkspace(wsB, () => getVersion(sql, versionIdB));
    // Version numbers and file names start at 1 independently in each account.
    for (const [v, ws] of [[versionA, wsA], [versionB, wsB]] as const) {
      assert.equal(v?.workspaceId, ws);
      assert.equal(v?.version, 1);
      assert.equal(v?.filename, VOICEOVER_V1);
      assert.equal(v?.status, 'active');
    }
    // A version id of another account reads as missing.
    assert.equal(await inWorkspace(wsB, () => getVersion(sql, versionIdA)), null);
    assert.ok(fs.existsSync(path.join(topicDir(dataDir, wsA), VOICEOVER_V1)));
    assert.ok(fs.existsSync(path.join(topicDir(dataDir, wsB), VOICEOVER_V1)));
    assert.equal(fs.existsSync(path.join(topicDir(dataDir, LEGACY_WORKSPACE_ID), VOICEOVER_V1)), false);

    const runOf = async (ws: string): Promise<ProductionRun> =>
      (await inWorkspace(ws, () => readItem(sql, 'run', 13)))!.value as ProductionRun;
    assert.equal((await runOf(wsA)).stage4?.ttsVersionId, versionIdA);
    assert.equal((await runOf(wsB)).stage4?.ttsVersionId, versionIdB);
    assert.equal((await runOf(LEGACY_WORKSPACE_ID)).stage4?.ttsVersionId, undefined, 'the original library run is untouched');

    // Provenance is per account: each sees only its own voiceover, the original library only its adopted one.
    const provA = await provenanceOf(appA.base);
    const provB = await provenanceOf(appB.base);
    assert.deepEqual(provA.versions.map((v) => v.id), [versionIdA]);
    assert.deepEqual(provB.versions.map((v) => v.id), [versionIdB]);
    assert.equal(provA.narration.activeVoiceoverVersionId, versionIdA);
    const legacyVersions = await inWorkspace(LEGACY_WORKSPACE_ID, () => listVersions(sql, '013'));
    assert.deepEqual(legacyVersions.map((v) => [v.filename, v.legacy]), [['VID_013_voiceover.wav', true]]);

    // A finished job of the other account is still invisible.
    const finishedOther = await fetch(`${appA.base}/api/jobs/${subB.job.id}`);
    assert.equal(finishedOther.status, 404);
    const recentA = (await (await fetch(`${appA.base}/api/jobs`)).json()) as JobListResponse;
    assert.deepEqual(recentA.recent.map((j: JobView) => j.id), [subA.job.id]);

    // Retention: Ana's old failed master and Bea's active master share a file name. Purging Ana's removes only her
    // file; Bea's row and file, and the original library's file of the same name, are never touched.
    const master = await inWorkspace(wsA, async () => {
      const v = await reserveVersion(sql, {
        topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null, provider: null, model: null,
        createdBy: ana.id, createdByLabel: 'Ana',
      });
      await failVersion(sql, v.id, {});
      return v;
    });
    const kept = await inWorkspace(wsB, async () => {
      const v = await reserveVersion(sql, {
        topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null, provider: null, model: null,
        createdBy: bea.id, createdByLabel: 'Bea',
      });
      await completeVersion(sql, v.id, { details: { passedAllHardChecks: true } });
      return (await activateVersion(sql, v.id)).activated;
    });
    assert.equal(master.filename, kept.filename);
    assert.equal(master.version, 1);
    assert.equal(kept.version, 1);
    await sql`update studio.artifact_versions set created_at = now() - interval '30 days' where id = ${master.id}`;
    for (const ws of [wsA, wsB, LEGACY_WORKSPACE_ID]) fs.writeFileSync(path.join(topicDir(dataDir, ws), master.filename), 'x'.repeat(10));

    const report = await runRetentionPurge(sql, {
      dataDir, config: { failedDays: 7, supersededDays: 30, jobDays: 90, intervalHours: 24 }, force: true,
    });
    assert.equal(report.versions, 1);
    assert.equal(report.filesDeleted, 1);
    assert.equal(fs.existsSync(path.join(topicDir(dataDir, wsA), master.filename)), false);
    assert.ok(fs.existsSync(path.join(topicDir(dataDir, wsB), master.filename)), 'the other account\'s file survives');
    assert.ok(fs.existsSync(path.join(topicDir(dataDir, LEGACY_WORKSPACE_ID), master.filename)), 'the original library\'s file survives');
    assert.equal((await inWorkspace(wsA, () => getVersion(sql, master.id)))?.status, 'purged');
    assert.equal((await inWorkspace(wsB, () => getVersion(sql, kept.id)))?.status, 'active');
    for (const ws of [wsA, wsB]) assert.ok(fs.existsSync(path.join(topicDir(dataDir, ws), VOICEOVER_V1)));
    assert.ok(fs.existsSync(path.join(topicDir(dataDir, LEGACY_WORKSPACE_ID), 'VID_013_voiceover.wav')));
  } finally {
    for (const close of closers) await close();
    setSqlForTests(null);
    await db.drop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('schema: workspaces are separate key spaces and references never cross them', async () => {
  const db = await createTestDatabase();
  const { sql } = db;
  const [wsA, wsB] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const fp = 'a'.repeat(64);
  const job = async (ws: string, dependsOn: string | null = null): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`
      insert into studio.jobs (id, workspace_id, kind, topic_id, topic_code, fingerprint, serial_key, depends_on, created_by_label, created_via)
      values (gen_random_uuid(), ${ws}, 'render', 13, '013', ${dependsOn ? 'b'.repeat(64) : fp}, 'render:013', ${dependsOn}, 'Test', 'api')
      returning id`;
    return row.id;
  };
  const version = async (ws: string): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`
      insert into studio.artifact_versions (workspace_id, topic_code, kind, version, filename, status, created_by_label)
      values (${ws}, '013', 'master', 1, 'VID_013_1080x1920_30fps_master_v1.mp4', 'active', 'Test') returning id`;
    return row.id;
  };
  const code = (expected: string) => (err: unknown) => (err as { code?: string }).code === expected;
  try {
    // Equal fingerprints, version numbers, file names and "active" slots coexist across workspaces, not within one.
    const jobA = await job(wsA);
    await job(wsB);
    await assert.rejects(() => job(wsA), code('23505'));
    const versionA = await version(wsA);
    await version(wsB);
    await assert.rejects(() => version(wsA), code('23505'));
    // A dependency, a job's version and an approval's version must belong to the same workspace.
    await assert.rejects(() => job(wsB, jobA), code('23503'));
    await job(wsA, jobA);
    await assert.rejects(() => sql`update studio.jobs set artifact_version_id = ${versionA} where workspace_id = ${wsB}`, code('23503'));
    await assert.rejects(() => sql`
      insert into studio.approvals (workspace_id, topic_id, stage, revision, artifact_version_id, approved_by_label, source)
      values (${wsB}, 13, 'master', ${fp}, ${versionA}, 'Test', 'user')`, code('23503'));
    await sql`
      insert into studio.approvals (workspace_id, topic_id, stage, revision, artifact_version_id, approved_by_label, source)
      values (${wsA}, 13, 'master', ${fp}, ${versionA}, 'Test', 'user')`;
    // Rows written without a workspace belong to the original library.
    const [legacy] = await sql<{ workspace_id: string }[]>`
      insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label)
      values ('013', 'voiceover', 1, 'VID_013_voiceover_v1.wav', 'active', 'Test') returning workspace_id`;
    assert.equal(legacy.workspace_id, LEGACY_WORKSPACE_ID);
  } finally {
    await db.drop();
  }
});
