import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { handleMcpJsonRpc, handleMcpStdioLine, MCP_PROTOCOL_VERSION } from './mcpServer';
import { runWithContext } from './requestContext';
import { setLogDestination } from './logger';
import { loadWorkspaceFromDisk, saveWorkspaceToDisk } from './storage';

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

test('provider failures come back as tool errors with a category the agent can act on', async (context) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-mcp-provider-'));
  const saved = { dataDir: process.env.DATA_DIR, key: process.env.GEMINI_API_KEY };
  process.env.DATA_DIR = tempDir;
  process.env.GEMINI_API_KEY = 'test-gemini-credential';
  context.after(() => {
    for (const [name, value] of [['DATA_DIR', saved.dataDir], ['GEMINI_API_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { code: 503, message: 'RAW-PROVIDER-DETAIL high demand', status: 'UNAVAILABLE' } }), {
      status: 503, headers: { 'content-type': 'application/json', 'retry-after': '120' },
    });
  });
  process.env.GEMINI_RETRY_ATTEMPTS = '2';
  context.after(() => { delete process.env.GEMINI_RETRY_ATTEMPTS; });

  const started = Date.now();
  const CID = '22222222-2222-4222-8222-222222222222';
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  context.after(() => setLogDestination('stdout'));
  const response = await runWithContext({ correlationId: CID, user: 'mcp-stdio' }, () => handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'generate_script', arguments: { topicId: 1, format: 'rapid-30s' } } },
    { dataDir: tempDir },
  ));
  const result = response?.result as { isError?: boolean; content: { text: string }[] };
  assert.equal(result?.isError, true, JSON.stringify(response));
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.category, 'overloaded');
  assert.equal(payload.correlationId, CID);
  const toolLine = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === 'mcp tool call');
  assert.ok(toolLine, 'tool call line logged');
  assert.equal(toolLine.tool, 'generate_script');
  assert.equal(toolLine.status, 'error');
  assert.equal(typeof toolLine.durationMs, 'number');
  assert.equal(toolLine.user, 'mcp-stdio');
  assert.equal(toolLine.correlationId, CID);
  assert.ok(!('route' in toolLine));
  assert.equal(payload.retryable, true);
  assert.match(payload.error, /Overloaded/);
  assert.ok(!payload.error.includes('RAW-PROVIDER-DETAIL'), 'raw provider text must not reach the caller');
  assert.equal(calls, 2, 'one retry with GEMINI_RETRY_ATTEMPTS=2');
  assert.ok(Date.now() - started < 12_000, 'Retry-After is capped by the backoff maximum');
});

test('MCP list_topics and pull_next_topic exclude archived topics by default unless includeArchived is true', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-mcp-archived-'));
  try {
    const ws = loadWorkspaceFromDisk(tempDir);
    saveWorkspaceToDisk(
      {
        ...ws,
        topics: ws.topics.map((t) =>
          t.id === 1 ? { ...t, archived: true, archivedAt: '2026-12-16T20:00:00.000Z' } : t,
        ),
      },
      tempDir,
    );

    const pull = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'pull_next_topic', arguments: {} } },
      { dataDir: tempDir },
    );
    const seed = JSON.parse((pull?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(seed.topic_id, '002');

    const defaultList = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: { name: 'list_topics', arguments: { pillarId: 1, limit: 20 } },
      },
      { dataDir: tempDir },
    );
    const activeOnly = JSON.parse((defaultList?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(activeOnly.count, 11);

    const withArchived = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 32,
        method: 'tools/call',
        params: { name: 'list_topics', arguments: { pillarId: 1, includeArchived: true, limit: 20 } },
      },
      { dataDir: tempDir },
    );
    const allInPillar = JSON.parse((withArchived?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(allInPillar.count, 12);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MCP inline tool errors are JSON bodies carrying the correlationId', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-mcp-inline-'));
  try {
    const CID = '33333333-3333-4333-8333-333333333333';
    const response = await runWithContext({ correlationId: CID, user: 'mcp-bearer' }, () => handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'run_qa_gate', arguments: { topicId: 99999 } } },
      { dataDir: tempDir },
    ));
    const result = response?.result as { isError?: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0].text), { error: 'No production run found for topic 99999.', correlationId: CID });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('MCP stdio: null and non-object messages are -32600 invalid requests with a safe message and correlationId', async () => {
  for (const line of ['null', '42', '"tools/list"', '[]', 'true', '{"jsonrpc":"2.0"}', '{"jsonrpc":"1.0","id":7,"method":"ping"}']) {
    const response = await handleMcpStdioLine(line);
    assert.ok(response, line);
    assert.equal(response.error?.code, -32600, line);
    assert.equal(response.error?.message, 'Invalid JSON-RPC 2.0 request.', line);
    assert.match(String((response.error?.data as { correlationId?: string }).correlationId), UUID_RE, line);
    assert.ok(!JSON.stringify(response).includes('TypeError'), line);
    assert.ok(!JSON.stringify(response).includes('Cannot read'), line);
  }
  const versioned = await handleMcpStdioLine('{"jsonrpc":"1.0","id":7,"method":"ping"}');
  assert.equal(versioned?.id, 7);
  const objectId = await handleMcpStdioLine('{"jsonrpc":"1.0","id":{"x":1},"method":"ping"}');
  assert.equal(objectId?.id, null, 'non-scalar ids are not echoed');
});

test('MCP stdio: malformed JSON is a -32700 parse error with a fixed message', async () => {
  const response = await handleMcpStdioLine('{"jsonrpc": "2.0", "id": 1, "method": ');
  assert.equal(response?.id, null);
  assert.equal(response?.error?.code, -32700);
  assert.equal(response?.error?.message, 'Parse error: the message is not valid JSON.');
  assert.match(String((response?.error?.data as { correlationId?: string }).correlationId), UUID_RE);
  assert.ok(!JSON.stringify(response).includes('Unexpected'), 'raw JSON.parse text must not leak');
});

test('MCP stdio: blank lines are ignored and valid requests get a result with their id', async () => {
  assert.equal(await handleMcpStdioLine('   '), null);
  const pong = await handleMcpStdioLine(' {"jsonrpc":"2.0","id":"p-1","method":"ping"} ');
  assert.deepEqual(pong, { jsonrpc: '2.0', id: 'p-1', result: {} });
});

test('MCP handler rejects null input directly without throwing', async () => {
  const response = await handleMcpJsonRpc(null);
  assert.equal(response?.error?.code, -32600);
  assert.equal(response?.id, null);
});
