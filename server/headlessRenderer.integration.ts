import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MasterRenderResult } from '../src/types/media';
import { renderWorkspaceMaster } from './headlessRenderer';
import { handleMcpJsonRpc } from './mcpServer';
import { loadWorkspaceFromDisk, resolveArtifactFilePath, saveWorkspaceToDisk } from './storage';

test('renders the rapid sample and a 65-second MCP fixture with all six file checks passing', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-render-test-'));
  try {
    const workspace = loadWorkspaceFromDisk(dataDir);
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
    const current = loadWorkspaceFromDisk(dataDir);
    saveWorkspaceToDisk({
      ...current,
      topics: [...current.topics, crosspost],
      runs: {
        ...current.runs,
        145: { ...seed, topicId: 145, format: 'crosspost-65s', stage3: { ...storyboard, scenes } },
      },
    }, dataDir);
    const response = await handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'render_master_mp4', arguments: { topicId: 145 } },
    }, { dataDir });
    const body = response?.result as { isError?: boolean; content: { text: string }[] } | undefined;
    assert.ok(body, JSON.stringify(response));
    assert.ok(!body.isError, body.content[0].text);
    const result: MasterRenderResult = JSON.parse(body.content[0].text);
    assert.equal(result.report.durationSec, 65);
    assert.equal(result.report.qaChecks.length, 6);
    assert.equal(result.report.passedAllHardChecks, true);
    const artifact = await stat(resolveArtifactFilePath('145', result.filename, dataDir));
    assert.equal(artifact.size, result.report.sizeBytes);
    assert.deepEqual(loadWorkspaceFromDisk(dataDir).runs[145].stage4?.masterRender, result);
  } finally {
    await rm(dataDir, { force: true, recursive: true });
  }
});
