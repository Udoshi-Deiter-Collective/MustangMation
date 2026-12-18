import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MasterRenderResult } from '../src/types/media';
import { renderWorkspaceMaster } from './headlessRenderer';
import { handleMcpJsonRpc } from './mcpServer';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createJobRuntime, setCurrentJobRuntime } from './jobs/runtime';
import { SERVICE_PRINCIPAL } from './auth/context';
import { resolveArtifactFilePath } from './storage';
import { createTestDatabase } from './db/testDb';
import { setSqlForTests } from './db/pool';
import { bootstrapStorage } from './db/firstStart';
import { applyWriteBatch, readItem, readSnapshot } from './db/workspaceRepository';

test('renders the rapid sample and a 65-second MCP fixture with all six file checks passing', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-test-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapStorage(db.sql, { dataDir });
    const workspace = (await readSnapshot(db.sql)).workspace;
    const seed = workspace.runs[13];
    const topic = workspace.topics.find((entry) => entry.id === 13)!;
    const rapid = await renderWorkspaceMaster(topic, seed, dataDir);
    assert.equal(rapid.report.durationSec, 30);
    assert.equal(rapid.report.passedAllHardChecks, true);
    assert.equal(rapid.narration, 'local-synthesis');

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
    // The agent path runs through the durable job service; a runtime in this process plays the worker.
    const config = { ...jobConfig(), pollIntervalMs: 100 };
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
      }, { dataDir, identity: SERVICE_PRINCIPAL });
      const body = response?.result as { isError?: boolean; content: { text: string }[] } | undefined;
      assert.ok(body, JSON.stringify(response));
      assert.ok(!body.isError, body.content[0].text);
      result = JSON.parse(body.content[0].text);
    } finally {
      await runtime.stop(2000);
      setCurrentJobRuntime(null);
    }
    assert.equal(result.report.durationSec, 65);
    assert.equal(result.report.qaChecks.length, 6);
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

test('renderWorkspaceMaster refuses a stale run before rendering and keeps unrelated edits', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-stale-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapStorage(db.sql, { dataDir });
    const workspace = (await readSnapshot(db.sql)).workspace;
    const seed = workspace.runs[13];
    const topic = workspace.topics.find((entry) => entry.id === 13)!;
    const stale = { ...seed, stage3: { ...seed.stage3!, scenes: seed.stage3!.scenes.slice(0, 2) } };
    await assert.rejects(renderWorkspaceMaster(topic, stale, dataDir), /The run changed during rendering/);
    assert.equal((await readItem(db.sql, 'run', 13))?.version, (await readSnapshot(db.sql)).versions.run[13]);
  } finally {
    setSqlForTests(null);
    await db.drop();
    await rm(dataDir, { force: true, recursive: true });
  }
});
