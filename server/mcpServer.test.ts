import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { handleMcpJsonRpc, MCP_PROTOCOL_VERSION } from './mcpServer';

test('MCP JSON-RPC initialize, tools/list, resources/list, and resources/read work end-to-end', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-mcp-'));
  try {
    const init = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { dataDir: tempDir },
    );
    assert.equal((init?.result as { protocolVersion: string }).protocolVersion, MCP_PROTOCOL_VERSION);

    const tools = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { dataDir: tempDir },
    );
    const toolNames = ((tools?.result as { tools: { name: string }[] }).tools).map((t) => t.name);
    assert.ok(toolNames.includes('pull_next_topic'));
    assert.ok(toolNames.includes('generate_script'));
    assert.ok(toolNames.includes('run_qa_gate'));
    assert.ok(toolNames.includes('render_master_mp4'));
    assert.ok(toolNames.includes('apply_telemetry_feedback'));

    const res = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'mustangmation://playbook/system-prompt' },
      },
      { dataDir: tempDir },
    );
    const text = (res?.result as { contents: { text: string }[] }).contents[0].text;
    assert.match(text, /62–68 s vertical video/i);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MCP tools/call pull_next_topic, run_qa_gate, and apply_telemetry_feedback mutate disk state cleanly', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-mcp-tools-'));
  try {
    const pull = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'pull_next_topic', arguments: { format: 'crosspost-65s' } },
      },
      { dataDir: tempDir },
    );
    const seed = JSON.parse((pull?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(seed.topic_id, '001');

    const qa = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'run_qa_gate', arguments: { topicId: 13 } },
      },
      { dataDir: tempDir },
    );
    const qaPayload = JSON.parse((qa?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(qaPayload.topicCode, '013');
    assert.equal(qaPayload.scriptAndStoryboardQA.readyToPublish, true);

    const fb = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'apply_telemetry_feedback',
          arguments: { topicId: 13, mode: 'apply_existing' },
        },
      },
      { dataDir: tempDir },
    );
    const fbPayload = JSON.parse((fb?.result as { content: { text: string }[] }).content[0].text);
    // Topic 13 feedback promotes Topic 17 (Interchange Fees) to priority #1
    assert.equal(fbPayload.nextQueuedTopic.id, 17);

    const unknown = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 13, method: 'does/not/exist' },
      { dataDir: tempDir },
    );
    assert.equal(unknown?.error?.code, -32601);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
