import fs from 'fs';
import type { VideoFormat } from '../src/types/pipeline';
import { SYSTEM_PROMPT_BLOCK } from '../src/data/sampleRun';
import {
  applyFeedbackActionToWorkspace,
  getNextQueuedTopic,
} from '../src/utils/feedbackEngine';
import { buildStage4FromStoryboard, invalidateDownstreamApproval } from '../src/utils/productionRun';
import { evaluateQAGate } from '../src/utils/qaValidator';
import {
  getWorkspaceRevision,
  listTopicArtifacts,
  loadWorkspaceFromDisk,
  resolveArtifactFilePath,
  saveWorkspaceToDisk,
} from './storage';
import { renderWorkspaceMaster } from './headlessRenderer';
import { probeMediaFile } from './mediaEngine';
import {
  formatApiError,
  runStage2ScriptGeneration,
  runStage3CriticAudit,
  runStage3StoryboardGeneration,
  runStage4TtsSynthesis,
  runStage5FeedbackGeneration,
  runStage5PackageGeneration,
} from './pipelineService';
import { getLogger } from './logger';
import { getCorrelationId, getRequestContext, newCorrelationId, runWithContext, setContextTool } from './requestContext';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const MCP_SERVER_INFO = {
  name: 'mustangmation-studio',
  version: '1.0.0',
};

export const MCP_TOOLS = [
  {
    name: 'list_topics',
    description:
      'List topics from the Mustangmation production topic queue, optionally filtered by pillarId, status, or search text.',
    inputSchema: {
      type: 'object',
      properties: {
        pillarId: { type: 'integer', description: 'Optional content pillar ID (1–12).' },
        status: {
          type: 'string',
          enum: ['queued', 'scripting', 'storyboard', 'producing', 'published'],
        },
        includeArchived: {
          type: 'boolean',
          description: 'Include archived topics (default false).',
        },
        query: { type: 'string', description: 'Optional substring match on title or pearl.' },
        limit: { type: 'integer', description: 'Max topics to return (default 20).' },
      },
    },
  },
  {
    name: 'pull_next_topic',
    description:
      'Pull the highest-priority queued topic from Stage 1 and return its structured Stage 1 -> Stage 2 JSON seed.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['crosspost-65s', 'rapid-30s'],
          description: 'Target video format (default crosspost-65s).',
        },
      },
    },
  },
  {
    name: 'generate_script',
    description:
      'Run Stage 2 (AI Script Writer) via Gemini to produce fact-checked stats, learning pearls, 3 hook variants, and timed beats for a topic ID, persisting the run to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer', description: 'Numeric topic ID (1–144+).' },
        format: { type: 'string', enum: ['crosspost-65s', 'rapid-30s'] },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'generate_storyboard',
    description:
      'Run Stage 3A (AI Animator) via Gemini to compile a Brand Visual Bible 9:16 storyboard from an existing Stage 2 script.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'run_critic_gate',
    description:
      'Run Stage 3B (Verification & Refinement Critic Gate) on a topic storyboard to eliminate brand trademarks, enforce safe zones, and refine pacing.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'synthesize_voiceover',
    description:
      'Run Stage 4A Gemini TTS synthesis for a topic storyboard and save the WAV voiceover directly to data/renders/topic_<code)/.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
        voice: {
          type: 'string',
          enum: ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'],
        },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'render_master_mp4',
    description: 'Render an approved storyboard as a 1080×1920 MP4 and return the measured file QA report.',
    inputSchema: {
      type: 'object',
      properties: { topicId: { type: 'integer' } },
      required: ['topicId'],
    },
  },
  {
    name: 'run_qa_gate',
    description:
      'Evaluate the Stage 4 Automated QA Gate (and optional FFprobe binary audit if an MP4 master exists on disk) for a topic ID.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
        filename: {
          type: 'string',
          description: 'Optional MP4 artifact filename under data/renders/topic_<code>/ to probe with FFprobe.',
        },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'generate_publish_package',
    description:
      'Run Stage 5A (AI Publisher) to generate platform-tailored metadata for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'apply_telemetry_feedback',
    description:
      'Run Stage 5C feedback loop: either apply existing feedback actions for a topic ID or generate new feedback actions from stored 48h telemetry.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
        mode: {
          type: 'string',
          enum: ['apply_existing', 'analyze_with_ai'],
          description: 'Default apply_existing.',
        },
      },
      required: ['topicId'],
    },
  },
] as const;

export const MCP_RESOURCES = [
  {
    uri: 'mustangmation://workspace/summary',
    name: 'Workspace Summary',
    description: 'Live counts of topics, active topic, learned hooks/templates, and monetization status.',
    mimeType: 'application/json',
  },
  {
    uri: 'mustangmation://playbook/system-prompt',
    name: 'Paste-In System-Prompt Block',
    description: 'Master 62–68s short-form constraint prompt from the Retention Playbook.',
    mimeType: 'text/plain',
  },
  {
    uri: 'mustangmation://topics/queue',
    name: 'Priority Topic Queue',
    description: 'Top 25 queued topics ordered by Stage 1 priority.',
    mimeType: 'application/json',
  },
] as const;

function withCorrelation(payload: unknown): unknown {
  const correlationId = getCorrelationId() ?? newCorrelationId();
  if (typeof payload === 'string') return { error: payload, correlationId };
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return 'correlationId' in payload ? payload : { ...payload, correlationId };
  }
  return { error: payload, correlationId };
}

function textResult(payload: unknown, isError = false) {
  const body = isError ? withCorrelation(payload) : payload;
  return {
    content: [
      {
        type: 'text',
        text: typeof body === 'string' ? body : JSON.stringify(body, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function isRequestObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON-RPC ids are strings, numbers or null; anything else is not echoed back. */
function requestId(value: unknown): string | number | null {
  if (!isRequestObject(value)) return null;
  const { id } = value;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

export async function handleMcpJsonRpc(
  input: unknown,
  options?: { dataDir?: string },
): Promise<JsonRpcResponse | null> {
  // Inputs come straight from JSON.parse (stdio) or the body parser, so `null`, arrays and
  // primitives must be rejected before any property access.
  const id = requestId(input);
  if (!isRequestObject(input) || input.jsonrpc !== '2.0' || typeof input.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.', data: { correlationId: getCorrelationId() ?? newCorrelationId() } },
    };
  }
  const req = input as unknown as JsonRpcRequest;

  // Notifications have no id and expect no response body
  if (req.method === 'notifications/initialized' && req.id === undefined) {
    return null;
  }

  try {
    switch (req.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            serverInfo: MCP_SERVER_INFO,
            capabilities: {
              tools: {},
              resources: {},
            },
          },
        };

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };

      case 'resources/read': {
        const uri = String(req.params?.uri ?? '');
        const workspace = loadWorkspaceFromDisk(options?.dataDir);
        if (uri === 'mustangmation://playbook/system-prompt') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'text/plain', text: SYSTEM_PROMPT_BLOCK }],
            },
          };
        }
        if (uri === 'mustangmation://workspace/summary') {
          const activeTopics = workspace.topics.filter((t) => !t.archived);
          const activePillars = workspace.pillars.filter((p) => !p.archived);
          const summary = {
            totalTopics: activeTopics.length,
            archivedTopics: workspace.topics.length - activeTopics.length,
            totalPillars: activePillars.length,
            archivedPillars: workspace.pillars.length - activePillars.length,
            publishedCount: activeTopics.filter((t) => t.status === 'published').length,
            activeTopicId: workspace.activeTopicId,
            nextQueuedTopic: getNextQueuedTopic(workspace.topics),
            learnedHooksCount: workspace.learnedHooks.length,
            learnedTemplatesCount: workspace.learnedTemplates.length,
            banListCount: workspace.banList.length,
            monetization: workspace.monetization,
          };
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                { uri, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) },
              ],
            },
          };
        }
        if (uri === 'mustangmation://topics/queue') {
          const queued = [...workspace.topics]
            .filter((t) => !t.archived && t.status === 'queued')
            .sort((a, b) => a.priority - b.priority)
            .slice(0, 25);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                { uri, mimeType: 'application/json', text: JSON.stringify(queued, null, 2) },
              ],
            },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        };
      }

      case 'tools/call': {
        const toolName = String(req.params?.name ?? '');
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
        setContextTool(toolName);
        const started = performance.now();
        // Tool arguments are editorial content and are never logged.
        const logToolCall = (isError: boolean) =>
          getLogger()[isError ? 'warn' : 'info'](
            {
              tool: toolName,
              status: isError ? 'error' : 'ok',
              durationMs: Number((performance.now() - started).toFixed(1)),
              user: getRequestContext()?.user ?? null,
            },
            'mcp tool call',
          );
        try {
          const result = await executeMcpTool(toolName, args, options?.dataDir);
          logToolCall((result as { isError?: boolean }).isError === true);
          return { jsonrpc: '2.0', id, result };
        } catch (toolError) {
          // MCP reports tool failures as results so the agent can read them; the category says whether to retry.
          const { status: _status, ...body } = formatApiError(toolError);
          logToolCall(true);
          return { jsonrpc: '2.0', id, result: textResult(body, true) };
        }
      }

      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
    }
  } catch (err) {
    const { error, correlationId } = formatApiError(err);
    return { jsonrpc: '2.0', id, error: { code: -32603, message: error, data: { correlationId } } };
  }
}

/**
 * One newline-delimited stdio JSON-RPC message, handled in its own correlation context. Malformed
 * JSON is a -32700 parse error with a fixed message; anything thrown afterwards becomes -32603 via
 * formatApiError (logged in full), so raw exception text never reaches the client.
 */
export async function handleMcpStdioLine(line: string, options?: { dataDir?: string }): Promise<JsonRpcResponse | null> {
  const trimmed = line.trim();
  if (!trimmed) return null;
  return runWithContext({ correlationId: newCorrelationId(), user: 'mcp-stdio' }, async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      getLogger().warn({ transport: 'stdio' }, 'mcp stdio parse error');
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: the message is not valid JSON.', data: { correlationId: getCorrelationId() } },
      };
    }
    try {
      return await handleMcpJsonRpc(parsed, options);
    } catch (err) {
      const { error, correlationId } = formatApiError(err);
      return { jsonrpc: '2.0', id: requestId(parsed), error: { code: -32603, message: error, data: { correlationId } } };
    }
  });
}

async function executeMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  dataDir?: string,
) {
  const workspace = loadWorkspaceFromDisk(dataDir);

  switch (toolName) {
    case 'list_topics': {
      const pillarId = typeof args.pillarId === 'number' ? args.pillarId : undefined;
      const status = typeof args.status === 'string' ? args.status : undefined;
      const includeArchived = Boolean(args.includeArchived);
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const limit =
        typeof args.limit === 'number' && args.limit > 0 ? args.limit : 20;

      const filtered = [...workspace.topics]
        .sort((a, b) => a.priority - b.priority)
        .filter((t) => (includeArchived ? true : !t.archived))
        .filter((t) => (pillarId ? t.pillarId === pillarId : true))
        .filter((t) => (status ? t.status === status : true))
        .filter((t) =>
          query
            ? t.title.toLowerCase().includes(query) ||
              t.learningPearl.toLowerCase().includes(query) ||
              t.topicCode.includes(query)
            : true,
        )
        .slice(0, limit);

      return textResult({ count: filtered.length, topics: filtered });
    }

    case 'pull_next_topic': {
      const next = getNextQueuedTopic(workspace.topics);
      if (!next) {
        return textResult({ message: 'No queued topics remain.' }, true);
      }
      const pillar = workspace.pillars.find((p) => p.id === next.pillarId) ?? workspace.pillars[0];
      const format: VideoFormat = args.format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';
      return textResult({
        topic_id: next.topicCode,
        numeric_id: next.id,
        pillar: `Pillar ${pillar.code}: ${pillar.name}`,
        title: next.title,
        target_demographic: 'Global, Ages 17–27',
        format:
          format === 'crosspost-65s'
            ? '62–68s cross-post vertical 2.5D master (1080x1920, 30fps)'
            : '30-second vertical 2.5D motion graphic (9:16)',
        goal: next.learningPearl,
        queue_priority: next.priority,
      });
    }

    case 'generate_script': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      if (!topic) return textResult(`Topic ID ${topicId} not found.`, true);
      const pillar = workspace.pillars.find((p) => p.id === topic.pillarId) ?? workspace.pillars[0];
      const format: VideoFormat = args.format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';

      const script = await runStage2ScriptGeneration({
        topic,
        pillarName: `Pillar ${pillar.code}: ${pillar.name}`,
        format,
        learnedHooks: workspace.learnedHooks,
        banList: workspace.banList,
      });

      const updated = {
        ...workspace,
        activeTopicId: topic.id,
        topics: workspace.topics.map((t) =>
          t.id === topic.id ? { ...t, status: 'scripting' as const } : t,
        ),
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...(workspace.runs[topic.id] ? invalidateDownstreamApproval(workspace.runs[topic.id], topic.topicCode) : {
              topicId: topic.id,
              format,
            }),
            format,
            stage2: script,
            updatedAt: new Date().toISOString(),
          },
        },
      };
      saveWorkspaceToDisk(updated, dataDir, getWorkspaceRevision(workspace));
      return textResult(script);
    }

    case 'generate_storyboard': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage2) {
        return textResult(
          `Topic ${topicId} does not have a Stage 2 script yet. Call generate_script first.`,
          true,
        );
      }

      const storyboard = await runStage3StoryboardGeneration({
        topic,
        script: run.stage2,
        learnedTemplates: workspace.learnedTemplates,
      });

      const updated = {
        ...workspace,
        topics: workspace.topics.map((t) =>
          t.id === topic.id ? { ...t, status: 'storyboard' as const } : t,
        ),
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...run,
            stage3: storyboard,
            stage4: buildStage4FromStoryboard(topic.topicCode, storyboard, run.stage4),
            updatedAt: new Date().toISOString(),
          },
        },
      };
      saveWorkspaceToDisk(updated, dataDir, getWorkspaceRevision(workspace));
      return textResult(storyboard);
    }

    case 'run_critic_gate': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage3?.scenes?.length) {
        return textResult(
          `Topic ${topicId} does not have a Stage 3 storyboard yet. Call generate_storyboard first.`,
          true,
        );
      }

      const critic = await runStage3CriticAudit({
        topic,
        scenes: run.stage3.scenes,
        format: run.format,
        banList: workspace.banList,
      });

      const approvedStoryboard = {
        ...run.stage3,
        scenes: critic.refinedScenes,
        criticFlags: critic.criticFlags.map((f) => ({ ...f, resolved: true })),
        verificationStatus: 'approved' as const,
      };

      const updated = {
        ...workspace,
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...run,
            stage3: approvedStoryboard,
            stage4: buildStage4FromStoryboard(topic.topicCode, approvedStoryboard, run.stage4),
            updatedAt: new Date().toISOString(),
          },
        },
      };
      saveWorkspaceToDisk(updated, dataDir, getWorkspaceRevision(workspace));
      return textResult(approvedStoryboard);
    }

    case 'synthesize_voiceover': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      const scenes = run?.stage3?.scenes ?? [];
      if (!topic || !run?.stage3 || !scenes.length) {
        return textResult(`Topic ${topicId} requires storyboard scenes before TTS synthesis.`, true);
      }
      const combinedText = scenes.map((s) => s.voiceover).join(' ');
      const voice = typeof args.voice === 'string' ? args.voice : 'Kore';

      const tts = await runStage4TtsSynthesis({ text: combinedText, voice });
      const filename = `VID_${topic.topicCode}_voiceover.wav`;
      const wavPath = resolveArtifactFilePath(topic.topicCode, filename, dataDir);
      fs.writeFileSync(wavPath, Buffer.from(tts.audioBase64, 'base64'));
      const stage4 = run.stage4 ?? buildStage4FromStoryboard(topic.topicCode, run.stage3);
      saveWorkspaceToDisk({
        ...workspace,
        runs: {
          ...workspace.runs,
          [topicId]: {
            ...run,
            updatedAt: new Date().toISOString(),
            stage4: {
              ...stage4,
              masterRender: undefined,
              youtubeUnlistedVerified: false,
              manifest: { ...stage4.manifest, youtube_unlisted_verified: false },
              ttsMimeType: tts.mimeType,
              ttsGeneratedAt: tts.generatedAt,
              ttsProvider: tts.provider,
            },
          },
        },
      }, dataDir, getWorkspaceRevision(workspace));


      return textResult({
        topicCode: topic.topicCode,
        voice,
        filename,
        savedPath: wavPath,
        downloadUrl: `/api/media/download/${encodeURIComponent(topic.topicCode)}/${encodeURIComponent(filename)}`,
        generatedAt: tts.generatedAt,
      });
    }

    case 'render_master_mp4': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((candidate) => candidate.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage3) return textResult(`No storyboard found for topic ${topicId}.`, true);
      const result = await renderWorkspaceMaster(topic, run, dataDir);
      return textResult(result, !result.report.passedAllHardChecks);
    }

    case 'run_qa_gate': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run) {
        return textResult(`No production run found for topic ${topicId}.`, true);
      }
      const scriptQa = evaluateQAGate(run, workspace.banList);
      const artifacts = listTopicArtifacts(topic.topicCode, dataDir);

      let binaryProbe = null;
      const requestedFile =
        typeof args.filename === 'string'
          ? args.filename
          : artifacts.find((a) => a.filename.endsWith('.mp4'))?.filename;

      if (requestedFile) {
        const fullPath = resolveArtifactFilePath(topic.topicCode, requestedFile, dataDir);
        if (fs.existsSync(fullPath)) {
          binaryProbe = await probeMediaFile({
            filePath: fullPath,
            filename: requestedFile,
            format: run.format,
          });
        }
      }

      return textResult({
        topicCode: topic.topicCode,
        scriptAndStoryboardQA: scriptQa,
        artifacts,
        binaryProbe,
      });
    }

    case 'generate_publish_package': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage2) {
        return textResult(`Topic ${topicId} needs Stage 2 script before generating publish package.`, true);
      }
      const pillar = workspace.pillars.find((p) => p.id === topic.pillarId) ?? workspace.pillars[0];
      const pkg = await runStage5PackageGeneration({
        topic,
        pillarName: `Pillar ${pillar.code}: ${pillar.name}`,
        script: run.stage2,
      });

      const updated = {
        ...workspace,
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...run,
            stage5: {
              generatedAt: pkg.generatedAt,
              package: pkg.package,
              telemetry: run.stage5?.telemetry ?? [],
              feedbackActions: run.stage5?.feedbackActions ?? [],
            },
            updatedAt: new Date().toISOString(),
          },
        },
      };
      saveWorkspaceToDisk(updated, dataDir, getWorkspaceRevision(workspace));
      return textResult(pkg);
    }

    case 'apply_telemetry_feedback': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage5) {
        return textResult(`Topic ${topicId} has no Stage 5 telemetry or feedback state.`, true);
      }

      const mode = args.mode === 'analyze_with_ai' ? 'analyze_with_ai' : 'apply_existing';
      let nextWorkspace = workspace;

      if (mode === 'analyze_with_ai') {
        const candidates = workspace.topics
          .filter((t) => !t.archived && t.status === 'queued' && t.id !== topic.id)
          .map((t) => ({ id: t.id, title: t.title, learningPearl: t.learningPearl }));
        const generated = await runStage5FeedbackGeneration({
          topic,
          telemetry: run.stage5.telemetry,
          candidateTopics: candidates,
        });
        nextWorkspace = {
          ...workspace,
          runs: {
            ...workspace.runs,
            [topic.id]: {
              ...run,
              stage5: {
                ...run.stage5,
                feedbackActions: generated.feedbackActions,
              },
              updatedAt: new Date().toISOString(),
            },
          },
        };
      }

      const actions = nextWorkspace.runs[topic.id]?.stage5?.feedbackActions ?? [];
      for (const action of actions) {
        if (!action.applied) {
          nextWorkspace = applyFeedbackActionToWorkspace(nextWorkspace, topic.id, action.id);
        }
      }
      saveWorkspaceToDisk(nextWorkspace, dataDir, getWorkspaceRevision(workspace));

      return textResult({
        appliedCount: actions.length,
        nextQueuedTopic: getNextQueuedTopic(nextWorkspace.topics),
        learnedHooksCount: nextWorkspace.learnedHooks.length,
        learnedTemplatesCount: nextWorkspace.learnedTemplates.length,
      });
    }

    default:
      return textResult(`Unknown MCP tool: ${toolName}`, true);
  }
}
