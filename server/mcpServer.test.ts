import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { handleMcpJsonRpc, handleMcpStdioLine, MCP_PROTOCOL_VERSION } from './mcpServer';
import { runWithContext } from './requestContext';
import { setLogDestination } from './logger';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { setSqlForTests } from './db/pool';
import { bootstrapFixture, withExistingStoryboard } from './testSupport/fixtureStart';
import { applyWriteBatch, readSnapshot, recordPublishReceipts } from './db/workspaceRepository';
import { mcpTestHooks, MCP_TOOLS, MCP_TOOL_ROLES, mcpToolDenial } from './mcpServer';
import { SERVICE_PRINCIPAL, type Principal } from './auth/context';
import { createTestUser, principalFor } from './testSupport/authHarness';

interface McpDb { db: TestDatabase; tempDir: string; close(): Promise<void> }

async function openMcpDb(prefix = 'mustangmation-mcp-'): Promise<McpDb> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapFixture(db.sql, { dataDir: tempDir });
  return {
    db, tempDir,
    async close() {
      mcpTestHooks.beforeCommit = undefined;
      setSqlForTests(null);
      await db.drop();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function withMcpDb(fn: (ctx: { db: TestDatabase; tempDir: string }) => Promise<void>): Promise<void> {
  const ctx = await openMcpDb();
  try {
    await fn(ctx);
  } finally {
    await ctx.close();
  }
}

async function callTool(tempDir: string, name: string, args: Record<string, unknown>, id = 900, identity: Principal = SERVICE_PRINCIPAL) {
  const response = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    { dataDir: tempDir, identity },
  );
  const result = response?.result as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) as Record<string, any> };
}

test('MCP JSON-RPC initialize, tools/list, resources/list, and resources/read work end-to-end', () => withMcpDb(async ({ db, tempDir }) => {
  {
    const init = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal((init?.result as { protocolVersion: string }).protocolVersion, MCP_PROTOCOL_VERSION);

    const tools = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const text = (res?.result as { contents: { text: string }[] }).contents[0].text;
    assert.match(text, /62–68 s vertical video/i);
  }
}));

test('MCP tools/call pull_next_topic, run_qa_gate, and apply_telemetry_feedback mutate disk state cleanly', () => withMcpDb(async ({ db, tempDir }) => {
  {
    const pull = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'pull_next_topic', arguments: { format: 'crosspost-65s' } },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const fbPayload = JSON.parse((fb?.result as { content: { text: string }[] }).content[0].text);
    // Topic 13 feedback promotes Topic 17 (How Fog Forms) to priority #1
    assert.equal(fbPayload.nextQueuedTopic.id, 17);

    const unknown = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 13, method: 'does/not/exist' },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal(unknown?.error?.code, -32601);
  }
}));

test('provider failures come back as tool errors with a category the agent can act on', async (context) => {
  const { tempDir, close } = await openMcpDb('mustangmation-mcp-provider-');
  const saved = { dataDir: process.env.DATA_DIR, key: process.env.GEMINI_API_KEY };
  process.env.DATA_DIR = tempDir;
  process.env.GEMINI_API_KEY = 'test-gemini-credential';
  context.after(() => {
    for (const [name, value] of [['DATA_DIR', saved.dataDir], ['GEMINI_API_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  context.after(close);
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
    { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
  assert.equal(toolLine.user, 'Service', 'log attribution is the acting identity');
  assert.equal(toolLine.correlationId, CID);
  assert.ok(!('route' in toolLine));
  assert.equal(payload.retryable, true);
  assert.match(payload.error, /Overloaded/);
  assert.ok(!payload.error.includes('RAW-PROVIDER-DETAIL'), 'raw provider text must not reach the caller');
  assert.equal(calls, 2, 'one retry with GEMINI_RETRY_ATTEMPTS=2');
  assert.ok(Date.now() - started < 12_000, 'Retry-After is capped by the backoff maximum');
});

test('MCP list_topics and pull_next_topic exclude archived topics by default unless includeArchived is true', () => withMcpDb(async ({ db, tempDir }) => {
  {
    const archived = await applyWriteBatch(db.sql, [{
      op: 'update', kind: 'topic', id: 1, baseVersion: (await readSnapshot(db.sql)).versions.topic[1],
      changes: [
        { field: 'archived', base: undefined, next: true },
        { field: 'archivedAt', base: undefined, next: '2026-12-16T20:00:00.000Z' },
      ],
    }], { atomic: true });
    assert.equal(archived.results[0].status, 'applied', JSON.stringify(archived.results));

    const pull = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'pull_next_topic', arguments: {} } },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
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
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const allInPillar = JSON.parse((withArchived?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(allInPillar.count, 12);
  }
}));

test('MCP inline tool errors are JSON bodies carrying the correlationId', () => withMcpDb(async ({ db, tempDir }) => {
  {
    const CID = '33333333-3333-4333-8333-333333333333';
    const response = await runWithContext({ correlationId: CID, user: 'mcp-bearer' }, () => handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'run_qa_gate', arguments: { topicId: 99999 } } },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    ));
    const result = response?.result as { isError?: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0].text), { error: 'No production run found for topic 99999.', correlationId: CID });
  }
}));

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

test('MCP zero-API authoring guide and save_script / save_storyboard / save_publish_package / save_feedback_actions persist and validate cleanly', () => withMcpDb(async ({ db, tempDir }) => {
  {
    // Tools and resources are advertised
    const toolsRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 40, method: 'tools/list' },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const toolNames = ((toolsRes?.result as { tools: { name: string }[] }).tools).map((t) => t.name);
    for (const name of ['save_script', 'save_storyboard', 'save_publish_package', 'save_feedback_actions']) {
      assert.ok(toolNames.includes(name), `missing tool ${name}`);
    }

    const resourcesRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 41, method: 'resources/list' },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const resourceUris = ((resourcesRes?.result as { resources: { uri: string }[] }).resources).map((r) => r.uri);
    assert.ok(resourceUris.includes('mustangmation://playbook/authoring-guide'));

    // Read authoring guide resource
    const guideRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 42,
        method: 'resources/read',
        params: { uri: 'mustangmation://playbook/authoring-guide' },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const guide = JSON.parse((guideRes?.result as { contents: { text: string }[] }).contents[0].text);
    assert.ok(Array.isArray(guide.zeroApiWorkflow) && guide.zeroApiWorkflow.length >= 6);
    assert.ok(typeof guide.visualTemplates === 'string' && guide.visualTemplates.includes('metric-callout'));
    assert.ok(Array.isArray(guide.banList) && guide.banList.length > 0);
    assert.ok(Array.isArray(guide.criticGateChecklist) && guide.criticGateChecklist.length >= 5);

    // 1. Save Stage 2 script (zero API calls)
    const scriptRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 43,
        method: 'tools/call',
        params: {
          name: 'save_script',
          arguments: {
            topicId: 1,
            format: 'rapid-30s',
            script: {
              topicKeyword: 'rainbows',
              payoffStatement: 'Sunlight splits into a spectrum as it travels through falling rain.',
              sendTriggerLine: 'Send this to the friend who chases rainbows.',
              hookVariants: [
                {
                  id: 'a',
                  label: 'Claim + Result',
                  mechanic: 'spoken claim + result on screen',
                  line: 'Your rainbow is a circle cut short by the ground.',
                  visualCue: '42° arc around a shadow',
                },
                {
                  id: 'b',
                  label: 'Question + Face',
                  mechanic: 'spoken question + face',
                  line: 'Can you see a whole rainbow from the ground?',
                  visualCue: 'Rainbow above a meadow',
                },
                {
                  id: 'c',
                  label: 'Result Visual First',
                  mechanic: 'result visual first + voice',
                  line: 'One sun and a thousand drops paint this arc.',
                  visualCue: 'Metric callout flip',
                },
              ],
              researchStats: [
                { value: '42°', label: 'Red angle in a primary rainbow' },
                { value: '40°', label: 'Violet angle in a primary rainbow' },
              ],
              researchBullets: ['White light contains a range of visible colors.'],
              learningPearls: [{ kind: 'Actionable Rule', text: 'Look away from the sun toward falling rain.' }],
              beats: [
                {
                  id: 'b1',
                  startSec: 0,
                  endSec: 4.5,
                  beatLabel: 'Hook + Proof',
                  voiceover: 'The red edge of your rainbow sits at about 42 degrees.',
                  onScreenHeadline: '42° VS 40°',
                  isProofShot: true,
                },
                {
                  id: 'b2',
                  startSec: 4.5,
                  endSec: 30,
                  beatLabel: 'Mechanism + Loop',
                  voiceover: 'Raindrops bend light, reflect it and bend it again before it reaches you, which is why',
                  onScreenHeadline: 'LIGHT BENDS TWICE',
                  closesLoop: true,
                },
              ],
            },
          },
        },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const scriptPayload = JSON.parse((scriptRes?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(scriptPayload.topicCode, '001');
    assert.equal(scriptPayload.format, 'rapid-30s');
    assert.deepEqual(scriptPayload.bannedTermHits, []);
    assert.ok(scriptPayload.metrics.totalWords > 10);

    // 2. Save Stage 3 storyboard (sanitizing invalid graphicLabel slots & evaluating QA)
    const scenes = [
      {
        sceneNumber: 1,
        startSec: 0,
        endSec: 4.8,
        voiceover: 'The red edge of your rainbow sits at about 42 degrees.',
        visualAction: 'A ray hits the droplet and separates into two colors',
        kineticText: '42° TO THE RED EDGE',
        audioSfx: 'Pop chime',
        visualTemplate: 'metric-callout',
        hasFace: false,
        highlightWords: ['42°', 'RED'],
        graphicLabels: { label: 'RED ANGLE', value: '42°', bogusSlot: 'should-drop' },
        assetPrompt: 'Flat 2.5D mint metric card on dark charcoal',
      },
      {
        sceneNumber: 2,
        startSec: 4.8,
        endSec: 12,
        voiceover: 'The violet edge sits closer to the center at about 40 degrees.',
        visualAction: 'Red and violet arcs stacked vertically',
        kineticText: '40° VS 42°',
        audioSfx: 'Soft whoosh',
        visualTemplate: 'split-comparison',
        hasFace: false,
        highlightWords: ['40°', '42°'],
        graphicLabels: { label: 'RED', value: '42°', compareLabel: 'VIOLET', compareValue: '40°' },
        assetPrompt: 'Stacked comparison card in coral and mint',
      },
      {
        sceneNumber: 3,
        startSec: 12,
        endSec: 19,
        voiceover: 'Inside each raindrop, the beam reflects once from the back.',
        visualAction: 'Ray bounces off the inside of the droplet',
        kineticText: '1 REFLECTION',
        audioSfx: 'Soft click',
        visualTemplate: 'metric-callout',
        hasFace: false,
        highlightWords: ['1', 'REFLECTION'],
        graphicLabels: { label: 'BOUNCES', value: '1' },
        assetPrompt: 'Minimalist droplet and ray diagram',
      },
      {
        sceneNumber: 4,
        startSec: 19,
        endSec: 25,
        voiceover: 'Look toward a passing shower with the sun behind you.',
        visualAction: 'A circular arc slowly appears',
        kineticText: 'LOOK TOWARD THE RAIN',
        audioSfx: 'Rising chime',
        visualTemplate: 'growth-curve',
        hasFace: false,
        highlightWords: ['RAIN'],
        graphicLabels: { label: 'RED ARC', value: '42°' },
        assetPrompt: 'Smooth mint growth curve on dark grid',
      },
      {
        sceneNumber: 5,
        startSec: 25,
        endSec: 30,
        voiceover: 'Send this to a friend who chases rainbows, because that is why',
        visualAction: 'Looping arrow back to opening arc',
        kineticText: 'FIND THE RED EDGE',
        audioSfx: 'Loop swoosh',
        visualTemplate: 'replay-loop',
        hasFace: false,
        highlightWords: ['RED', 'EDGE'],
        graphicLabels: { label: 'CHOOSE AN ARC', value: '40°' },
        assetPrompt: 'Clean circular mint loop arrow',
      },
    ];
    const sbRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 44,
        method: 'tools/call',
        params: {
          name: 'save_storyboard',
          arguments: { topicId: 1, verificationStatus: 'approved', scenes },
        },
      },
      // Approving needs a person behind the token (D-18, P2 CR-01). A personal token works in its owner's account library,
      // so the approver must own the library the service token wrote topic 001 into: the original library, which belongs
      // to the first administrator. A fresh editor would approve in their own private library, where topic 001 does not exist.
      { dataDir: tempDir, identity: principalFor((await createTestUser(db.sql, { role: 'admin' })).user) },
    );
    const sbPayload = JSON.parse((sbRes?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(sbPayload.topicCode, '001');
    assert.equal(sbPayload.storyboard.verificationStatus, 'approved');
    assert.equal(sbPayload.storyboard.scenes[0].graphicLabels.bogusSlot, undefined, 'invalid graphicLabel slot stripped');
    assert.equal(sbPayload.storyboard.scenes[0].graphicLabels.value, '42°');
    // The YouTube copyright check happens after the upload, so it is not one of these
    const failedHardIds = sbPayload.qaGate.checks
      .filter((c: { severity: string; passed: boolean }) => c.severity === 'hard' && !c.passed)
      .map((c: { id: string }) => c.id);
    assert.deepEqual(failedHardIds, []);

    // 3. Save Stage 5 publish package
    const pkgRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 45,
        method: 'tools/call',
        params: {
          name: 'save_publish_package',
          arguments: {
            topicId: 1,
            package: {
              tiktok: { caption: 'Where rainbows come from #science', pinnedComment: 'Which color is on the outside?' },
              youtubeShorts: { title: 'Why Rainbows Have Colors', description: 'Sunlight and raindrops.', relatedVideoLink: '' },
              instagramReels: { caption: 'A whole spectrum in a drop.', coverFrameSpec: '42° bold mint headline' },
              facebookReels: { caption: 'Quick look at the colors of a rainbow.', fastTrackSlotDay: 1 },
            },
          },
        },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const pkgPayload = JSON.parse((pkgRes?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(pkgPayload.topicCode, '001');
    assert.equal(pkgPayload.stage5.package.youtubeShorts.title, 'Why Rainbows Have Colors');

    // 4. Save & immediately apply Stage 5C feedback actions
    const fbRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 46,
        method: 'tools/call',
        params: {
          name: 'save_feedback_actions',
          arguments: {
            topicId: 1,
            applyImmediately: true,
            feedbackActions: [
              {
                id: 'fb-custom-1',
                title: 'Promote rainbow follow-up',
                signalAndResponse: 'High saves on rainbow angles -> bump Topic 5 to top of queue.',
                routedTo: 'Stage 1',
                bumpTopicIds: [5],
              },
              {
                id: 'fb-custom-2',
                title: 'Save high-retention rainbow hook formula',
                signalAndResponse: 'Strong 3s hold -> persist concrete angle hook formula.',
                routedTo: 'Stage 2',
                newHookFormula: {
                  id: 'hook-rainbow-angle',
                  formula: 'Look for the [color] edge at [N] degrees.',
                  bestPillars: 'Pillar 1',
                },
              },
            ],
          },
        },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    const fbPayload = JSON.parse((fbRes?.result as { content: { text: string }[] }).content[0].text);
    assert.equal(fbPayload.savedCount, 2);
    assert.equal(fbPayload.appliedCount, 2);
    assert.equal(fbPayload.nextQueuedTopic.id, 5);

    // Verify disk persistence
    const savedWs = (await readSnapshot(db.sql)).workspace;
    assert.equal(savedWs.runs[1].stage2?.topicKeyword, 'rainbows');
    assert.equal(savedWs.runs[1].stage3?.verificationStatus, 'approved');
    assert.equal(savedWs.runs[1].stage5?.package.tiktok.pinnedComment, 'Which color is on the outside?');
    assert.ok(savedWs.learnedHooks.some((h) => h.id === 'hook-rainbow-angle'));

    // Validation rejections do not corrupt disk state
    const badScript = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 47,
        method: 'tools/call',
        params: { name: 'save_script', arguments: { topicId: 2, script: { beats: [] } } },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal((badScript?.result as { isError?: boolean }).isError, true);

    const badStoryboard = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 48,
        method: 'tools/call',
        params: {
          name: 'save_storyboard',
          arguments: { topicId: 2, scenes: [{ ...scenes[0], startSec: 10, endSec: 5 }] },
        },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal((badStoryboard?.result as { isError?: boolean }).isError, true);

    const badPkg = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 49,
        method: 'tools/call',
        params: { name: 'save_publish_package', arguments: { topicId: 2, package: { tiktok: {} } } },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal((badPkg?.result as { isError?: boolean }).isError, true);

    const missingStage5 = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 50,
        method: 'tools/call',
        params: {
          name: 'save_feedback_actions',
          arguments: {
            topicId: 2,
            feedbackActions: [{ id: 'x', title: 'T', signalAndResponse: 'S', routedTo: 'Stage 1' }],
          },
        },
      },
      { dataDir: tempDir, identity: SERVICE_PRINCIPAL },
    );
    assert.equal((missingStage5?.result as { isError?: boolean }).isError, true);
  }
}));

// ---- D-09: MCP follows the editors' storage, merge and idempotency rules ----

const MUTATING_TOOLS = [
  'generate_script', 'generate_storyboard', 'run_critic_gate', 'synthesize_voiceover', 'render_master_mp4',
  'run_qa_gate', 'generate_publish_package', 'apply_telemetry_feedback', 'save_script', 'save_storyboard',
  'save_publish_package', 'save_feedback_actions',
];

async function editorWrite(db: TestDatabase, kind: 'topic' | 'run', id: number, mutate: (value: any) => any) {
  const snap = await readSnapshot(db.sql);
  const base = kind === 'topic' ? snap.workspace.topics.find((t) => t.id === id)! : snap.workspace.runs[id];
  const next = mutate(structuredClone(base));
  const { diffItem } = await import('../src/utils/itemFields');
  return applyWriteBatch(db.sql, [{
    op: 'update', kind, id, baseVersion: snap.versions[kind][id], changes: diffItem(kind, id, base, next),
  }], { atomic: true });
}

test('MCP tools/list advertises an optional idempotencyKey on every mutating tool', () => withMcpDb(async ({ tempDir }) => {
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { dataDir: tempDir, identity: SERVICE_PRINCIPAL });
  const tools = (res?.result as { tools: { name: string; inputSchema: { properties: Record<string, { type?: string }>; required?: string[] } }[] }).tools;
  for (const name of MUTATING_TOOLS) {
    const tool = tools.find((t) => t.name === name)!;
    assert.equal(tool.inputSchema.properties.idempotencyKey?.type, 'string', name);
    assert.ok(!(tool.inputSchema.required ?? []).includes('idempotencyKey'), name);
  }
}));

test('apply_telemetry_feedback replays by idempotencyKey and rejects key reuse with different arguments', () => withMcpDb(async ({ db, tempDir }) => {
  const key = 'telemetry-key-0001';
  const first = await callTool(tempDir, 'apply_telemetry_feedback', { topicId: 13, mode: 'apply_existing', idempotencyKey: key });
  assert.equal(first.isError, false, JSON.stringify(first.body));
  const hooksAfterFirst = (await readSnapshot(db.sql)).workspace.learnedHooks.length;
  const second = await callTool(tempDir, 'apply_telemetry_feedback', { topicId: 13, mode: 'apply_existing', idempotencyKey: key });
  assert.deepEqual(second.body, first.body);
  assert.equal((await readSnapshot(db.sql)).workspace.learnedHooks.length, hooksAfterFirst);
  const reused = await callTool(tempDir, 'apply_telemetry_feedback', { topicId: 12, mode: 'apply_existing', idempotencyKey: key });
  assert.equal(reused.isError, true);
  assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED', JSON.stringify(reused.body));
}));

test('an editor batch and an MCP write to different items both survive', () => withMcpDb(async ({ db, tempDir }) => {
  const [editor, mcp] = await Promise.all([
    editorWrite(db, 'topic', 13, (t) => ({ ...t, title: 'Editor renamed this topic' })),
    callTool(tempDir, 'apply_telemetry_feedback', { topicId: 13, mode: 'apply_existing' }),
  ]);
  assert.equal(editor.results[0].status, 'applied', JSON.stringify(editor.results));
  assert.equal(mcp.isError, false, JSON.stringify(mcp.body));
  const ws = (await readSnapshot(db.sql)).workspace;
  assert.equal(ws.topics.find((t) => t.id === 13)!.title, 'Editor renamed this topic');
  assert.ok(ws.runs[13].stage5!.feedbackActions.every((a) => a.applied));
}));

test('save_script and an editor title change on the same topic merge; save_script never moves the view', () => withMcpDb(async ({ db, tempDir }) => {
  const seedScript = (await readSnapshot(db.sql)).workspace.runs[13].stage2!;
  const [editor, mcp] = await Promise.all([
    editorWrite(db, 'topic', 1, (t) => ({ ...t, title: 'Editor title for topic 1' })),
    callTool(tempDir, 'save_script', { topicId: 1, format: 'rapid-30s', script: seedScript }),
  ]);
  assert.equal(editor.results[0].status, 'applied', JSON.stringify(editor.results));
  assert.equal(mcp.isError, false, JSON.stringify(mcp.body));
  const ws = (await readSnapshot(db.sql)).workspace;
  const topic = ws.topics.find((t) => t.id === 1)!;
  assert.equal(topic.title, 'Editor title for topic 1');
  assert.equal(topic.status, 'scripting');
  assert.equal(ws.runs[1].stage2?.topicKeyword, seedScript.topicKeyword);
  assert.ok(!('activeTopicId' in ws));
}));

test('save_storyboard clashing with an editor on the same field returns EDIT_CONFLICT and saves nothing', () => withMcpDb(async ({ db, tempDir }) => {
  const before = (await readSnapshot(db.sql)).workspace;
  const scenes = before.runs[13].stage3!.scenes.map((s, i) => (i === 0 ? { ...s, kineticText: 'MCP VERSION' } : s));
  mcpTestHooks.beforeCommit = async () => {
    mcpTestHooks.beforeCommit = undefined;
    await editorWrite(db, 'run', 13, (r) => ({
      ...r, stage3: { ...r.stage3, scenes: r.stage3.scenes.map((s: any, i: number) => (i === 0 ? { ...s, kineticText: 'EDITOR VERSION' } : s)) },
    }));
  };
  const result = await callTool(tempDir, 'save_storyboard', { topicId: 13, scenes });
  assert.equal(result.isError, true, JSON.stringify(result.body));
  assert.equal(result.body.code, 'EDIT_CONFLICT');
  assert.match(result.body.error, /Re-read the workspace/);
  assert.ok(result.body.correlationId);
  const after = (await readSnapshot(db.sql)).workspace;
  assert.equal(after.runs[13].stage3!.scenes[0].kineticText, 'EDITOR VERSION');
  assert.deepEqual(after.runs[13].stage4, before.runs[13].stage4);
  assert.equal(after.topics.find((t) => t.id === 13)!.status, before.topics.find((t) => t.id === 13)!.status);
}));

test('EDIT_CONFLICT is not stored under the idempotencyKey: the same-key retry after re-reading succeeds', () => withMcpDb(async ({ db, tempDir }) => {
  const before = (await readSnapshot(db.sql)).workspace;
  const scenes = before.runs[13].stage3!.scenes.map((s, i) => (i === 0 ? { ...s, kineticText: 'MCP VERSION' } : s));
  mcpTestHooks.beforeCommit = async () => {
    mcpTestHooks.beforeCommit = undefined;
    await editorWrite(db, 'run', 13, (r) => ({
      ...r, stage3: { ...r.stage3, scenes: r.stage3.scenes.map((s: any, i: number) => (i === 0 ? { ...s, kineticText: 'EDITOR VERSION' } : s)) },
    }));
  };
  const args = { topicId: 13, scenes, idempotencyKey: 'conflict-key-0001' };
  const first = await callTool(tempDir, 'save_storyboard', args);
  assert.equal(first.body.code, 'EDIT_CONFLICT', JSON.stringify(first.body));
  assert.match(first.body.error, /reusing it is fine/);
  const rows = await db.sql`select 1 from studio.idempotency_keys where key = 'conflict-key-0001'`;
  assert.equal(rows.length, 0, 'the conflict released the key');
  const retry = await callTool(tempDir, 'save_storyboard', args);
  assert.equal(retry.isError, false, JSON.stringify(retry.body));
  assert.equal((await readSnapshot(db.sql)).workspace.runs[13].stage3!.scenes[0].kineticText, 'MCP VERSION');
}));

test('an isError tool result is not stored under the idempotencyKey', () => withMcpDb(async ({ db, tempDir }) => {
  const first = await callTool(tempDir, 'generate_script', { topicId: 999999, idempotencyKey: 'iserror-key-0001' });
  assert.equal(first.isError, true);
  const rows = await db.sql`select 1 from studio.idempotency_keys where key = 'iserror-key-0001'`;
  assert.equal(rows.length, 0);
}));

test('save_publish_package replays by idempotencyKey and keeps existing publish receipts', () => withMcpDb(async ({ db, tempDir }) => {
  const pkg = (await readSnapshot(db.sql)).workspace.runs[13].stage5!.package;
  await recordPublishReceipts(db.sql, 13, [{
    id: 'receipt-1', platform: 'TikTok', platformId: 'tiktok', externalPostId: 'ext-1', status: 'published', publishedAt: '2026-12-16T00:00:00.000Z',
  }]);
  const args = { topicId: 13, package: { ...pkg, tiktok: { ...pkg.tiktok, pinnedComment: 'Pinned by MCP' } }, idempotencyKey: 'package-key-0001' };
  const first = await callTool(tempDir, 'save_publish_package', args);
  assert.equal(first.isError, false, JSON.stringify(first.body));
  const [{ n: afterFirst }] = await db.sql<{ n: number }[]>`select version as n from studio.runs where topic_id = 13`;
  const second = await callTool(tempDir, 'save_publish_package', args);
  assert.deepEqual(second.body, first.body);
  const [{ n: afterSecond }] = await db.sql<{ n: number }[]>`select version as n from studio.runs where topic_id = 13`;
  assert.equal(afterSecond, afterFirst, 'the replay wrote nothing');
  const run = (await readSnapshot(db.sql)).workspace.runs[13];
  assert.equal(run.stage5!.package.tiktok.pinnedComment, 'Pinned by MCP');
  assert.equal(run.stage5!.receipts?.length, 1);
}));

test('save_feedback_actions with applyImmediately is applied once per idempotencyKey', () => withMcpDb(async ({ db, tempDir }) => {
  const args = {
    topicId: 13, applyImmediately: true, idempotencyKey: 'feedback-key-0001',
    feedbackActions: [
      { id: 'fb-a', title: 'Bump', signalAndResponse: 'High saves -> bump topic 5.', routedTo: 'Stage 1', bumpTopicIds: [5] },
      {
        id: 'fb-b', title: 'Hook', signalAndResponse: 'Strong hold -> keep formula.', routedTo: 'Stage 2',
        newHookFormula: { id: 'hook-replay-check', formula: 'Your [x] costs $[N].', bestPillars: 'Pillar 1' },
      },
    ],
  };
  const first = await callTool(tempDir, 'save_feedback_actions', args);
  assert.equal(first.isError, false, JSON.stringify(first.body));
  assert.equal(first.body.appliedCount, 2);
  const hooks = (await readSnapshot(db.sql)).workspace.learnedHooks.filter((h) => h.id === 'hook-replay-check').length;
  assert.equal(hooks, 1);
  const second = await callTool(tempDir, 'save_feedback_actions', args);
  assert.deepEqual(second.body, first.body);
  const after = (await readSnapshot(db.sql)).workspace;
  assert.equal(after.learnedHooks.filter((h) => h.id === 'hook-replay-check').length, 1);
}));

test('the workspace summary resource carries no activeTopicId', () => withMcpDb(async ({ tempDir }) => {
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'mustangmation://workspace/summary' } }, { dataDir: tempDir, identity: SERVICE_PRINCIPAL });
  const text = (res?.result as { contents: { text: string }[] }).contents[0].text;
  assert.ok(!text.includes('activeTopicId'));
  assert.ok(text.includes('totalTopics'));
}));

const EDITOR: Principal = {
  kind: 'user', userId: '00000000-0000-4000-8000-000000000001', email: 'e@ex.co', displayName: 'Edie Editor',
  role: 'editor', sessionId: null, method: 'mcp_token',
};

test('MCP_TOOL_ROLES covers exactly the advertised tools, all editor-level', () => {
  assert.deepEqual(Object.keys(MCP_TOOL_ROLES).sort(), MCP_TOOLS.map((t) => t.name).sort());
  assert.ok(Object.values(MCP_TOOL_ROLES).every((r) => r === 'editor'));
});

test('MCP: tools/call and resources/read without identity are -32001; discovery still works', async () => {
  const call = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics', arguments: {} } });
  assert.equal(call?.error?.code, -32001);
  assert.equal(call?.error?.message, 'Unauthorized: sign in with a personal MCP token.');
  const read = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'mustangmation://playbook/system-prompt' } });
  assert.equal(read?.error?.code, -32001);
  for (const method of ['initialize', 'ping', 'tools/list', 'resources/list']) {
    const r = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 3, method });
    assert.ok(r?.result, method);
  }
});

test('mcpToolDenial: missing identity and insufficient role', () => {
  assert.equal(mcpToolDenial(null, 'editor')?.code, -32001);
  assert.equal(mcpToolDenial(EDITOR, 'admin')?.code, -32003);
  assert.equal(mcpToolDenial(EDITOR, 'admin')?.message, 'Forbidden: your role cannot use this tool.');
  assert.equal(mcpToolDenial(EDITOR, 'editor'), null);
});

test('MCP: a tool call writes one mcp.tool_called audit row without arguments', () => withMcpDb(async ({ db }) => {
  const res = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics', arguments: { query: 'secret-needle' } } },
    { identity: SERVICE_PRINCIPAL },
  );
  assert.ok(res?.result);
  const rows = await db.sql<{ actor_label: string; method: string; target_id: string; outcome: string; details: unknown }[]>`
    select actor_label, method, target_id, outcome, details from studio.audit_events where action = 'mcp.tool_called'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_label, 'Service');
  assert.equal(rows[0].method, 'service');
  assert.equal(rows[0].target_id, 'list_topics');
  assert.equal(rows[0].outcome, 'success');
  assert.equal(JSON.stringify(rows[0]).includes('secret-needle'), false);
}));

test('MCP stdio: identity is resolved per line; a failing resolver blocks tools/call but not initialize', async () => {
  const bad = async (): Promise<Principal> => { throw new Error('revoked'); };
  const init = await handleMcpStdioLine('{"jsonrpc":"2.0","id":1,"method":"initialize"}', { resolveIdentity: bad });
  assert.ok(init?.result);
  const call = await handleMcpStdioLine('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_topics"}}', { resolveIdentity: bad });
  assert.equal(call?.error?.code, -32001);
});

// ---- Phase 4: MCP tools run on the durable job service ----

import { SCENE_CLIPS_RETIRED } from './jobs/handlers/sceneClip';
import type { JobService } from './jobs/service';
import { jobError } from './jobs/errors';
import { makeJob } from '../src/utils/jobFixture';
import { storyboardApprovalRevision } from './provenance/revisions';
import type { JobSubmitResponse, JobView } from '../src/types/jobs';

interface FakeJobs { service: JobService; submits: { input: any; principal: any }[]; waits: number[]; cancels: string[] }

function fakeJobs(opts: { job?: JobView; submitError?: Error; cancelError?: Error } = {}): FakeJobs {
  const base = opts.job ?? makeJob({ id: 'job-1', state: 'queued' });
  const submits: FakeJobs['submits'] = [];
  const waits: number[] = [];
  const cancels: string[] = [];
  let created: JobView | null = null;
  const service: JobService = {
    async submit(input, principal) {
      submits.push({ input, principal });
      if (opts.submitError) throw opts.submitError;
      created ??= { ...base, id: `job-${submits.length}` };
      return { job: created, deduplicated: null, chained: null } satisfies JobSubmitResponse;
    },
    async cancel(jobId) {
      cancels.push(jobId);
      if (opts.cancelError) throw opts.cancelError;
      return { job: { ...base, id: jobId, state: 'cancelled' }, effect: 'cancelled_queued' };
    },
    async retry() { throw new Error('unused'); },
    async planVideo() { throw new Error('unused'); },
    async generateVideo() { throw new Error('unused'); },
    async get(jobId) { return { ...base, id: jobId }; },
    async list() { return { active: [base], recent: [], olderCursor: null }; },
    async wait(jobId, ms) { waits.push(ms); return { ...base, id: jobId }; },
  };
  return { service, submits, waits, cancels };
}

const succeededRender = (): JobView => makeJob({
  id: 'job-r', state: 'succeeded', artifactVersionId: 77,
  result: {
    kind: 'render', artifactVersionId: 77,
    master: { filename: 'VID_013_master.mp4', downloadUrl: '/api/media/download/013/VID_013_master.mp4', report: { passedAllHardChecks: true } } as never,
  },
});

async function callWith(jobService: JobService, tempDir: string, name: string, args: Record<string, unknown>, identity: Principal = SERVICE_PRINCIPAL) {
  const response = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 901, method: 'tools/call', params: { name, arguments: args } },
    { dataDir: tempDir, identity, jobService },
  );
  const result = response?.result as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) as Record<string, any> };
}

test('job tools are listed and editor-only', () => withMcpDb(async ({ tempDir }) => {
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { dataDir: tempDir, identity: SERVICE_PRINCIPAL });
  const names = (res?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
  for (const n of ['get_job', 'list_jobs', 'cancel_job', 'generate_scene_clip']) {
    assert.ok(names.includes(n), n);
    assert.equal((MCP_TOOL_ROLES as Record<string, string>)[n], 'editor');
  }
  assert.equal(names.length, MCP_TOOLS.length);
}));

test('render_master_mp4 submits a render job and returns the master fields plus job ids', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs({ job: succeededRender() });
  const out = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13 });
  assert.equal(out.isError, false, JSON.stringify(out.body));
  assert.equal(fake.submits[0].input.kind, 'render');
  assert.equal(fake.submits[0].input.topicId, 13);
  assert.equal(fake.submits[0].input.force, false);
  assert.equal(fake.submits[0].principal.via, 'mcp');
  assert.equal(out.body.filename, 'VID_013_master.mp4');
  assert.ok(out.body.report);
  assert.ok(out.body.downloadUrl);
  assert.equal(out.body.artifactVersionId, 77);
  assert.ok(out.body.jobId);
  assert.equal(fake.waits[0], 300_000);
}));

test('render_master_mp4 waitSeconds 0 returns the queued job; large waits clamp to 900 s', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs();
  const queued = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 0 });
  assert.equal(queued.isError, false);
  assert.equal(queued.body.message, 'The render is queued or running. Call get_job with this jobId to follow it.');
  assert.ok(queued.body.job.id);
  assert.equal(fake.waits[0], 0);
  await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 5000 });
  assert.equal(fake.waits[1], 900_000);
}));

test('a retried MCP call with the same idempotencyKey submits once', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs();
  const key = 'render-key-0001';
  const a = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 0, idempotencyKey: key });
  const b = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 0, idempotencyKey: key });
  assert.equal(fake.submits.length, 1);
  assert.equal(a.body.job.id, b.body.job.id);
}));

test('a same-key retry with a different waitSeconds re-follows the same job; force is still part of the key (P2 WR-09)', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs();
  const key = 'render-wait-key-01';
  const a = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 300, idempotencyKey: key });
  const b = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, waitSeconds: 0, idempotencyKey: key });
  assert.equal(b.isError, false, JSON.stringify(b.body));
  assert.equal(fake.submits.length, 1);
  assert.equal(a.body.job.id, b.body.job.id);
  const forced = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, force: true, waitSeconds: 0, idempotencyKey: key });
  assert.equal(forced.isError, true, 'a New take under a reused key is refused, not silently replayed');
  assert.equal(fake.submits.length, 1);
}));

test('a refused submit (stale narration) is an error result and is not stored under the key', () => withMcpDb(async ({ db, tempDir }) => {
  const stale = jobError(409, 'NARRATION_STALE', 'The narration changed after the voiceover was made.', { changedScenes: [2, 3] });
  const fake = fakeJobs({ submitError: stale });
  const out = await callWith(fake.service, tempDir, 'render_master_mp4', { topicId: 13, idempotencyKey: 'stale-key-0001' });
  assert.equal(out.isError, true);
  assert.equal(out.body.code, 'NARRATION_STALE');
  assert.deepEqual(out.body.changedScenes, [2, 3]);
  assert.match(out.body.error, /narration changed/);
  const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.idempotency_keys`;
  assert.equal(n, 0);
}));

test('synthesize_voiceover submits a tts job and returns no absolute path', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs({
    job: makeJob({
      id: 'job-t', kind: 'tts', state: 'succeeded', artifactVersionId: 5, params: { voice: 'Puck' },
      result: { kind: 'tts', artifactVersionId: 5, filename: 'VID_013_voiceover.wav', downloadUrl: '/api/media/download/013/VID_013_voiceover.wav', generatedAt: '2026-01-01T00:00:00.000Z', provider: 'studio', mimeType: 'audio/wav', fingerprint: 'f', durationSec: 30 },
    }),
  });
  const out = await callWith(fake.service, tempDir, 'synthesize_voiceover', { topicId: 13, voice: 'Puck', force: true });
  assert.equal(fake.submits[0].input.kind, 'tts');
  assert.equal(fake.submits[0].input.voice, 'Puck');
  assert.equal(fake.submits[0].input.force, true);
  assert.equal(out.isError, false);
  assert.equal(out.body.filename, 'VID_013_voiceover.wav');
  assert.equal(out.body.voice, 'Puck');
  assert.equal(out.body.artifactVersionId, 5);
  assert.equal('savedPath' in out.body, false);
}));

test('generate_scene_clip is retired: every caller gets the refusal and nothing is submitted', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs({ job: makeJob({ id: 'job-c', kind: 'scene_clip', sceneNumber: 2 }) });
  for (const args of [{ topicId: 13, sceneNumber: 2, prompt: 'A clip' }, { topicId: 13, sceneNumber: 2, force: true, idempotencyKey: 'clip-key-0001' }]) {
    const out = await callWith(fake.service, tempDir, 'generate_scene_clip', args);
    assert.equal(out.isError, true);
    assert.equal(out.body.error, SCENE_CLIPS_RETIRED);
    assert.equal(out.body.code, 'VALIDATION');
  }
  assert.equal(fake.submits.length, 0);
}));

test('get_job, list_jobs and cancel_job use the service; cancel refusal is an error result', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs();
  assert.equal((await callWith(fake.service, tempDir, 'get_job', { jobId: 'abc' })).body.job.id, 'abc');
  const listed = await callWith(fake.service, tempDir, 'list_jobs', { topicId: 13 });
  assert.equal(listed.body.active.length, 1);
  assert.deepEqual(listed.body.recent, []);
  assert.equal((await callWith(fake.service, tempDir, 'cancel_job', { jobId: 'abc' })).body.effect, 'cancelled_queued');

  const refusing = fakeJobs({ cancelError: jobError(403, 'JOB_CANCEL_FORBIDDEN', 'Only the person who started this job or an admin can cancel it.') });
  const denied = await callWith(refusing.service, tempDir, 'cancel_job', { jobId: 'abc' });
  assert.equal(denied.isError, true);
  assert.equal(denied.body.error, 'Only the person who started this job or an admin can cancel it.');
}));

test('mcp-stdio (no job runtime) returns the queued job with a clear message instead of waiting', () => withMcpDb(async ({ tempDir }) => {
  const fake = fakeJobs();
  const response = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'render_master_mp4', arguments: { topicId: 13 } } },
    { dataDir: tempDir, identity: SERVICE_PRINCIPAL, jobService: fake.service, noJobRuntime: true },
  );
  const body = JSON.parse((response?.result as { content: { text: string }[] }).content[0].text);
  assert.match(body.message, /mcp-stdio runs no job worker/);
  assert.equal(fake.waits[0], 0);
}));

test('save_storyboard with verificationStatus approved records one mcp approval; draft records none', () => withMcpDb(async ({ db, tempDir }) => {
  const seed = (await readSnapshot(db.sql)).workspace.runs[13];
  const scenes = seed.stage3!.scenes;
  const editor = principalFor((await createTestUser(db.sql, { role: 'editor' })).user);
  await withExistingStoryboard(db.sql,editor);
  const before = (await db.sql`select 1 from studio.approvals where topic_id = 13 and source = 'mcp'`).length;
  const draft = await callTool(tempDir, 'save_storyboard', { topicId: 13, format: seed.format, scenes, verificationStatus: 'draft' }, 900, editor);
  assert.equal(draft.isError, false, JSON.stringify(draft.body));
  assert.equal((await db.sql`select 1 from studio.approvals where topic_id = 13 and source = 'mcp'`).length, before);
  const incomplete = await callTool(tempDir, 'save_storyboard', {
    topicId: 13, format: seed.format, scenes: scenes.map(s => ({ ...s, pictorial: true })), verificationStatus: 'approved',
  }, 9001, editor);
  assert.equal(incomplete.isError, true);
  const approved = await callTool(tempDir, 'save_storyboard', { topicId: 13, format: seed.format, scenes, verificationStatus: 'approved' }, 901, editor);
  assert.equal(approved.isError, false, JSON.stringify(approved.body));
  assert.equal(approved.body.approvalRecorded, true);
  const rows = await db.sql<{ revision: string; approved_by: string | null }[]>`select revision, approved_by from studio.approvals where topic_id = 13 and source = 'mcp'`;
  assert.equal(rows.length, before + 1);
  assert.equal(rows[rows.length - 1].approved_by, editor.userId);
  const saved = (await readSnapshot(db.sql)).workspace.runs[13];
  assert.equal(rows[rows.length - 1].revision, storyboardApprovalRevision(saved.format, saved.stage3!.scenes));
}));

test('save_storyboard approved fails closed when the approval cannot be recorded: nothing is saved (P2 CR-01)', () => withMcpDb(async ({ db, tempDir }) => {
  const seed = (await readSnapshot(db.sql)).workspace.runs[13];
  const scenes = seed.stage3!.scenes.map((s, i) => (i === 0 ? { ...s, voiceover: `${s.voiceover} changed` } : s));
  const draft = await callTool(tempDir, 'save_storyboard', { topicId: 13, format: seed.format, scenes: seed.stage3!.scenes, verificationStatus: 'draft' });
  assert.equal(draft.isError, false, JSON.stringify(draft.body));
  const beforeRun = (await readSnapshot(db.sql)).workspace.runs[13];
  // The shared service token names no person, so it cannot approve.
  const approved = await callTool(tempDir, 'save_storyboard', { topicId: 13, format: seed.format, scenes, verificationStatus: 'approved' });
  assert.equal(approved.isError, true);
  assert.equal(approved.body.approvalRecorded, false);
  assert.match(String(approved.body.error), /not saved/);
  const after = (await readSnapshot(db.sql)).workspace.runs[13];
  assert.deepEqual(after.stage3, beforeRun.stage3, 'the save rolled back with the approval');
  assert.equal(after.stage3!.verificationStatus, 'draft');
  assert.equal((await db.sql`select 1 from studio.approvals where topic_id = 13`).length, 0);
}));

test('save_script records citations as attributed editor citations and strips caller grounding', () => withMcpDb(async ({ db, tempDir }) => {
  const seedScript = (await readSnapshot(db.sql)).workspace.runs[13].stage2!;
  const caller: Principal = { ...SERVICE_PRINCIPAL, displayName: 'Service' };
  const script = {
    ...seedScript,
    grounding: { status: 'grounded', provider: 'forged', queriedAt: '2026-01-01T00:00:00.000Z', sources: [] },
    researchStats: [
      {
        value: '1%', label: 'cited',
        citations: [
          { url: 'https://example.org/r', title: 'Report', origin: 'grounding' },
          { url: 'javascript:alert(1)', title: 'Bad' },
        ],
      },
      ...seedScript.researchStats.slice(1).map((s) => ({ value: s.value, label: s.label })),
    ],
  };
  const saved = await callTool(tempDir, 'save_script', { topicId: 1, format: 'rapid-30s', script }, 901, caller);
  assert.equal(saved.isError, false, JSON.stringify(saved.body));
  assert.equal(saved.body.droppedCitations, 1);
  const stored = (await readSnapshot(db.sql)).workspace.runs[1].stage2!;
  const citation = stored.researchStats[0].citations?.[0];
  assert.ok(citation);
  assert.equal(citation.origin, 'editor');
  assert.equal(citation.addedByLabel, 'Service');
  assert.equal(citation.dateKind, 'accessed');
  assert.match(citation.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(stored.researchStats[0].citations?.length, 1);
  assert.equal((stored as { grounding?: unknown }).grounding, undefined);
}));

test('save_script without citations reports zero dropped citations', () => withMcpDb(async ({ db, tempDir }) => {
  const seedScript = (await readSnapshot(db.sql)).workspace.runs[13].stage2!;
  const saved = await callTool(tempDir, 'save_script', { topicId: 1, format: 'rapid-30s', script: seedScript }, 902);
  assert.equal(saved.isError, false, JSON.stringify(saved.body));
  assert.equal(saved.body.droppedCitations, 0);
}));

test('save_storyboard keeps the critic claim flags already on the run (WR-05, D-08)', () => withMcpDb(async ({ db, tempDir }) => {
  const seed = (await readSnapshot(db.sql)).workspace.runs[13];
  const scene = [...seed.stage3!.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber)[0];
  const quote = scene.voiceover.trim().split(/\s+/).slice(0, 3).join(' ');
  const location = { kind: 'scene' as const, ref: `scene:${scene.sceneNumber}:voiceover` };
  const { claimFlagKey } = await import('../src/utils/claimLint');
  const flags = [{ key: claimFlagKey('critic', location, quote), source: 'critic', location, quote, issue: 'Over-precise.' }];
  await editorWrite(db, 'run', 13, (r) => ({ ...r, stage3: { ...r.stage3, claimFlags: flags } }));
  const saved = await callTool(tempDir, 'save_storyboard', { topicId: 13, format: seed.format, scenes: seed.stage3!.scenes, verificationStatus: 'draft' });
  assert.equal(saved.isError, false, JSON.stringify(saved.body));
  const after = (await readSnapshot(db.sql)).workspace.runs[13];
  assert.deepEqual(after.stage3!.claimFlags, flags);
}));
