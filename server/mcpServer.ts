import fs from 'fs';
import { z } from 'zod';
import type {
  CriticFlag,
  FeedbackLoopAction,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  ProductionRun,
  PublishingPackage,
  Stage2ScriptOutput,
  Stage3StoryboardOutput,
  StoryboardScene,
  VideoFormat,
} from '../src/types/pipeline';
import { SYSTEM_PROMPT_BLOCK } from '../src/data/playbook';
import {
  describeVisualTemplatesForPrompt,
  GRAPHIC_LABEL_MAX_LENGTH,
  GRAPHIC_LABEL_SLOTS,
} from '../src/data/visualTemplates';
import {
  applyFeedbackActionToWorkspace,
  getNextQueuedTopic,
} from '../src/utils/feedbackEngine';
import { buildStage4FromStoryboard, invalidateDownstreamApproval } from '../src/utils/productionRun';
import { estimateScriptMetrics, evaluateQAGate, findBannedTerms } from '../src/utils/qaValidator';
import { parseWorkspacePayload } from '../src/utils/workspaceSchema';
import { listTopicArtifacts, resolveArtifactFilePath } from './storage';
import { getSql } from './db/pool';
import { commitWorkspaceEdit, readItem, readSnapshot } from './db/workspaceRepository';
import { runIdempotentTool } from './idempotency';
import { markIdempotencySpent } from './idempotencySpend';
import { stripView } from '../src/utils/workspaceDiff';
import { probeMediaFile } from './mediaEngine';
import { inspectFrames, inspectFramesArgs, listOverlays, listOverlaysArgs, MAX_INSPECTED_FRAMES } from './frameInspection';
import {
  formatApiError,
  runStage2ScriptGeneration,
  runStage3CriticAudit,
  runStage3StoryboardGeneration,
  runStage5FeedbackGeneration,
  runStage5PackageGeneration,
  sanitizeScenes,
} from './pipelineService';
import { getLogger } from './logger';
import { VIDEO_MODEL_IDS } from '../src/utils/wholeVideo';
import type { JobKind, JobSubmitResponse, JobView } from '../src/types/jobs';
import { SCENE_CLIPS_RETIRED } from './jobs/handlers/sceneClip';
import { jobConfig } from './jobs/config';
import { jobServiceFor, type JobService } from './jobs/service';
import type { JobPrincipal } from './jobs/types';
import { normaliseEditorCitations } from './claimSources';
import { principalToJobPrincipal } from './jobs/views';
import { grantApprovalIn } from './provenance/approvals';
import { panelProblem } from './panelAssets';
import { storyboardApprovalRevision } from './provenance/revisions';
import { principalToActor, recordAuditBestEffort } from './auth/audit';
import type { Principal, RequiredRole } from './auth/context';
import { roleAllows } from './auth/context';
import { withAccountWorkspace } from './db/accountWorkspaces';
import { getCorrelationId, getRequestContext, newCorrelationId, runWithContext, setContextPrincipal, setContextTool } from './requestContext';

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
      'List topics from the Verio production topic queue, optionally filtered by pillarId, status, or search text.',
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
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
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
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'run_critic_gate',
    description:
      'Run Stage 3B (Verification & Refinement Critic Gate) on a topic storyboard to check brand usage, enforce safe zones, and refine pacing.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'synthesize_voiceover',
    description:
      'Start a Stage 4A voiceover as a durable job (same service, de-duplication and audit as the studio). Refuses a stale or unapproved storyboard. Waits up to waitSeconds, otherwise returns the job to follow with get_job.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
        voice: {
          type: 'string',
          enum: ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'],
        },
        force: { type: 'boolean', description: 'Make a new take even if the same inputs were already rendered. Paid providers charge again; recorded in the audit trail.' },
        waitSeconds: { type: 'integer', minimum: 0, maximum: 900, description: 'How long to wait for the job (default 300). 0 returns the queued job immediately.' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'render_master_mp4',
    description:
      'Render an approved storyboard as a 1080×1920 MP4 master as a durable job (same service, de-duplication and audit as the studio) and return the measured file QA report. Refuses stale narration. Waits up to waitSeconds, otherwise returns the job to follow with get_job.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
        force: { type: 'boolean', description: 'Make a new take even if the same inputs were already rendered. Paid providers charge again; recorded in the audit trail.' },
        waitSeconds: { type: 'integer', minimum: 0, maximum: 900, description: 'How long to wait for the job (default 300). 0 returns the queued job immediately.' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'generate_scene_clip',
    description:
      'Retired: the studio makes the whole video in one pass.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
        sceneNumber: { type: 'integer', minimum: 1 },
        prompt: { type: 'string', description: 'Optional, Runway and Veo only (max 1000 characters). Google Omni clips are made from the approved storyboard; edit the scene instead.' },
        force: { type: 'boolean', description: 'Make a new take even if the same inputs were already rendered. Paid providers charge again; recorded in the audit trail.' },
        waitSeconds: { type: 'integer', minimum: 0, maximum: 900, description: 'How long to wait for the job (default 0). 0 returns the queued job immediately.' },
      },
      required: ['topicId', 'sceneNumber'],
    },
  },
  {
    name: 'generate_video',
    description:
      'Start one paid AI video of the whole approved storyboard as a durable job. It supplies the picture; the rendered master adds the voiceover, captions and brand mark. Needs "Full video in one pass" as the video generation route in Admin. Returns the queued job by default; pass waitSeconds to wait, or follow it with get_job.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer' },
        model: { type: 'string', enum: [...VIDEO_MODEL_IDS], description: 'Optional. Defaults to the preferred model that can make the storyboard in one pass.' },
        force: { type: 'boolean', description: 'Make a new take even if the same storyboard was already generated. Charges again; recorded in the audit trail.' },
        waitSeconds: { type: 'integer', minimum: 0, maximum: 900, description: 'How long to wait for the job (default 0). 0 returns the queued job immediately.' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'get_job',
    description: 'Read one durable job: state, step, progress, result or error.',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
    },
  },
  {
    name: 'list_jobs',
    description: 'List active and recent durable jobs, optionally for one topic.',
    inputSchema: {
      type: 'object',
      properties: { topicId: { type: 'integer' } },
    },
  },
  {
    name: 'cancel_job',
    description: 'Cancel a queued or running job. Only the person who started it, or an admin, can cancel it.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        jobId: { type: 'string' },
      },
      required: ['jobId'],
    },
  },
  {
    name: 'run_qa_gate',
    description:
      'Evaluate the Stage 4 Automated QA Gate (and optional FFprobe binary audit if an MP4 master exists on disk) for a topic ID.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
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
    name: 'inspect_frames',
    description:
      'Look at still frames of a topic\'s finished video. Returns JPEG images with the frame number and sampleTimeSec of each. Read-only. Pass sampleTimeSec to list_overlays to match the text on screen.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
        source: { type: 'string', enum: ['master', 'video'], description: 'master (default) is the finished video; video is the generated AI picture before captions and voice.' },
        times: { type: 'array', items: { type: 'number', minimum: 0 }, maxItems: MAX_INSPECTED_FRAMES, description: 'Seconds to look at. Use this or frames; with neither, four evenly spaced frames are returned.' },
        frames: { type: 'array', items: { type: 'integer', minimum: 0 }, maxItems: MAX_INSPECTED_FRAMES, description: 'Zero-based frame numbers to look at.' },
        maxSize: { type: 'integer', minimum: 128, maximum: 1920, description: 'Longest side of each image in pixels (default 640).' },
        includeImage: { type: 'boolean', description: 'false returns the frame times and video size without images.' },
      },
      required: ['topicId'],
    },
  },
  {
    name: 'list_overlays',
    description:
      'List the captions, figures, labels and brand mark placed on a topic\'s rendered video, with position, timing and whether each is inside the safe zone. Read-only. Uploaded videos and older renders have no recorded positions.',
    inputSchema: {
      type: 'object',
      properties: {
        topicId: { type: 'integer' },
        timeSec: { type: 'number', minimum: 0, description: 'Only what is on screen at this moment.' },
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
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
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
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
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
  {
    name: 'save_script',
    description:
      'Persist an agent-authored Stage 2 script (stats, pearls, 3 hook variants, payoff, send trigger, and timed beats) directly into the workspace without calling any external LLM API. Each research stat may carry optional citations: [{ url, title, date?, dateKind? }]; they are recorded as editor citations attributed to you, and invalid ones are dropped (see droppedCitations in the result). Read mustangmation://playbook/authoring-guide first for constraints.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer', description: 'Numeric topic ID (1–144+).' },
        format: {
          type: 'string',
          enum: ['crosspost-65s', 'rapid-30s'],
          description: 'Target video format (default crosspost-65s).',
        },
        script: {
          type: 'object',
          description:
            'Stage 2 script payload containing topicKeyword, payoffStatement, sendTriggerLine, hookVariants (a/b/c), researchStats, researchBullets, learningPearls, beats, and optional selectedHookId / targetWpm.',
          properties: {
            topicKeyword: { type: 'string' },
            payoffStatement: { type: 'string' },
            sendTriggerLine: { type: 'string' },
            selectedHookId: { type: 'string', enum: ['a', 'b', 'c'] },
            targetWpm: { type: 'number' },
            hookVariants: { type: 'array' },
            researchStats: { type: 'array' },
            researchBullets: { type: 'array' },
            learningPearls: { type: 'array' },
            beats: { type: 'array' },
          },
          required: [
            'topicKeyword',
            'payoffStatement',
            'sendTriggerLine',
            'hookVariants',
            'researchStats',
            'researchBullets',
            'learningPearls',
            'beats',
          ],
        },
      },
      required: ['topicId', 'script'],
    },
  },
  {
    name: 'save_storyboard',
    description:
      'Persist an agent-authored Stage 3 storyboard directly into the workspace (sanitizing graphicLabels, initializing Stage 4 manifest, and returning live QA Gate results) without calling any external LLM API. Pass verificationStatus: "approved" once self-audited against the Critic Gate checklist and prepare a timed voiceover before rendering with Remotion. An approved save records an approval in your name, so it needs a personal MCP token; if the approval cannot be recorded, nothing is saved and the call returns an error.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer', description: 'Numeric topic ID.' },
        format: {
          type: 'string',
          enum: ['crosspost-65s', 'rapid-30s'],
          description: 'Optional format override if creating a new run without Stage 2.',
        },
        verificationStatus: {
          type: 'string',
          enum: ['draft', 'revision_requested', 'approved'],
          description: 'Storyboard approval status (default draft; set to approved after Critic audit to unlock render_master_mp4).',
        },
        scenes: {
          type: 'array',
          description: 'Ordered Stage 3 storyboard scenes (6–8 panels covering 62–68s for crosspost-65s or 27–32s for rapid-30s).',
        },
        criticFlags: {
          type: 'array',
          description: 'Optional Critic Gate findings logged alongside the storyboard.',
        },
      },
      required: ['topicId', 'scenes'],
    },
  },
  {
    name: 'save_publish_package',
    description:
      'Persist an agent-authored Stage 5 cross-platform publishing package (TikTok, YouTube Shorts, Instagram Reels, Facebook Reels) and optional 48h telemetry directly into the workspace without calling any external LLM API.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer', description: 'Numeric topic ID.' },
        package: {
          type: 'object',
          properties: {
            tiktok: { type: 'object' },
            youtubeShorts: { type: 'object' },
            instagramReels: { type: 'object' },
            facebookReels: { type: 'object' },
          },
          required: ['tiktok', 'youtubeShorts', 'instagramReels', 'facebookReels'],
        },
        telemetry: {
          type: 'array',
          description: 'Optional 48h platform telemetry rows to persist alongside the package.',
        },
      },
      required: ['topicId', 'package'],
    },
  },
  {
    name: 'save_feedback_actions',
    description:
      'Persist agent-authored Stage 5C feedback loop actions for a topic (optionally applying them immediately to bump queue priorities and add learned hooks/templates) without calling any external LLM API.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional. Reuse the same value when retrying this exact call so it is not executed (or charged) twice. 8-128 characters: letters, digits, . _ : -' },
        topicId: { type: 'integer', description: 'Numeric topic ID.' },
        feedbackActions: {
          type: 'array',
          description: 'Array of FeedbackLoopAction items routed to Stage 1, Stage 2, or Stage 3.',
        },
        applyImmediately: {
          type: 'boolean',
          description: 'If true, immediately apply all unapplied actions to the workspace queue and playbooks.',
        },
      },
      required: ['topicId', 'feedbackActions'],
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
    uri: 'mustangmation://playbook/authoring-guide',
    name: 'Zero-API Authoring Guide',
    description:
      'Complete Brand Visual Bible, visual templates, graphicLabel slots, Critic Gate checklist, ban list, learned hooks/templates, and zero-API MCP workflow for authoring episodes directly in-session (e.g. Claude Code Pro).',
    mimeType: 'application/json',
  },
  {
    uri: 'mustangmation://topics/queue',
    name: 'Priority Topic Queue',
    description: 'Top 25 queued topics ordered by Stage 1 priority.',
    mimeType: 'application/json',
  },
] as const;

/** What a client started with --compact sees: two functions that reach the whole catalogue above. */
export const MCP_COMPACT_TOOLS = [
  {
    name: 'search_studio_tools',
    description: 'Find Verio studio tools. An exact tool name returns its full input schema; other words return matching names and descriptions; an empty query lists all.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'run_studio_tool',
    description: 'Run a tool found with search_studio_tools. Some tools change saved work or spend provider credits; read the description first.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, arguments: { type: 'object', description: 'Arguments matching that tool\'s input schema.' } },
      required: ['name'],
    },
  },
] as const;

function searchStudioTools(raw: unknown) {
  const query = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const exact = MCP_TOOLS.find((tool) => tool.name === query);
  if (exact) return textResult({ tools: [exact] });
  const words = query.split(/\s+/).filter(Boolean);
  const tools = MCP_TOOLS
    .filter((tool) => { const text = `${tool.name} ${tool.description}`.toLowerCase(); return words.every((word) => text.includes(word)); })
    .map(({ name, description }) => ({ name, description }));
  return textResult({ tools });
}

/** Test-only seam; empty in production and not reachable from MCP input. */
export const mcpTestHooks: { beforeCommit?: (toolName: string) => Promise<void> | void } = {};

// View fields only satisfy the shared type; they are never persisted (stripView) and MCP never moves an editor's view.
function toPipelineState(data: Awaited<ReturnType<typeof readSnapshot>>['workspace']): PipelineWorkspaceState {
  return { ...data, activeTopicId: data.topics[0]?.id ?? 0, activeStage: 1 };
}

async function loadMcpWorkspace(): Promise<PipelineWorkspaceState> {
  return toPipelineState((await readSnapshot(getSql())).workspace);
}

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

function invalidArguments(error: z.ZodError) {
  const problems = error.issues.slice(0, 5).map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message));
  return textResult({ error: 'Invalid arguments.', code: 'VALIDATION', problems }, true);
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

export const MCP_TOOL_ROLES = {
  list_topics: 'editor',
  pull_next_topic: 'editor',
  generate_script: 'editor',
  generate_storyboard: 'editor',
  run_critic_gate: 'editor',
  synthesize_voiceover: 'editor',
  render_master_mp4: 'editor',
  run_qa_gate: 'editor',
  inspect_frames: 'editor',
  list_overlays: 'editor',
  generate_publish_package: 'editor',
  apply_telemetry_feedback: 'editor',
  save_script: 'editor',
  save_storyboard: 'editor',
  save_publish_package: 'editor',
  save_feedback_actions: 'editor',
  get_job: 'editor',
  list_jobs: 'editor',
  cancel_job: 'editor',
  generate_scene_clip: 'editor',
  generate_video: 'editor',
} as const satisfies Record<string, RequiredRole>;

export interface McpJsonRpcError {
  code: number;
  message: string;
}

/** Null when the caller may proceed; otherwise the JSON-RPC error to answer with. */
export function mcpToolDenial(identity: Principal | null, required: RequiredRole): McpJsonRpcError | null {
  if (!identity) return { code: -32001, message: 'Unauthorized: sign in with a personal MCP token.' };
  if (!roleAllows(identity.role, required)) return { code: -32003, message: 'Forbidden: your role cannot use this tool.' };
  return null;
}

export async function handleMcpJsonRpc(
  input: unknown,
  options: {
    dataDir?: string;
    identity?: Principal | null;
    /** Tests inject a fake; production resolves the shared job service. */
    jobService?: JobService;
    /** True for mcp-stdio, which runs no job runtime: jobs it submits are executed by the web process. */
    noJobRuntime?: boolean;
    /** Advertise MCP_COMPACT_TOOLS instead of the full catalogue. */
    compact?: boolean;
  } = {},
): Promise<JsonRpcResponse | null> {
  if (options.identity?.kind === 'user' && isRequestObject(input) &&
      (input.method === 'resources/read' || input.method === 'tools/call')) {
    try {
      return await withAccountWorkspace(getSql(), options.identity, () => handleMcpRequest(input, options));
    } catch (err) {
      const { error, correlationId } = formatApiError(err);
      return { jsonrpc: '2.0', id: requestId(input), error: { code: -32603, message: error, data: { correlationId } } };
    }
  }
  return handleMcpRequest(input, options);
}

async function handleMcpRequest(
  input: unknown,
  options: { dataDir?: string; identity?: Principal | null; jobService?: JobService; noJobRuntime?: boolean; compact?: boolean } = {},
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
        return { jsonrpc: '2.0', id, result: { tools: options.compact ? MCP_COMPACT_TOOLS : MCP_TOOLS } };

      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };

      case 'resources/read': {
        const denied = mcpToolDenial(options.identity ?? null, 'editor');
        if (denied) return { jsonrpc: '2.0', id, error: denied };
        setContextPrincipal({ userId: options.identity!.userId, displayName: options.identity!.displayName, role: options.identity!.role });
        const uri = String(req.params?.uri ?? '');
        const workspace = await loadMcpWorkspace();
        if (uri === 'mustangmation://playbook/system-prompt') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'text/plain', text: SYSTEM_PROMPT_BLOCK }],
            },
          };
        }
        if (uri === 'mustangmation://playbook/authoring-guide') {
          const guide = {
            zeroApiWorkflow: [
              '1. Call pull_next_topic (or list_topics) to pick the next queued topic and inspect its title, pillar, and learningPearl.',
              '2. Author the Stage 2 script in-session following the retention rules and call save_script.',
              '3. Author the Stage 3 storyboard in-session using the visual templates and topic-specific graphicLabels, self-audit against the Critic Gate checklist, and call save_storyboard with verificationStatus: "approved".',
              '4. Check the returned qaGate object; fix any failed hard checks and re-save if needed.',
              '5. Use Studio local narration for this free workflow. Call synthesize_voiceover if a current timed take is missing. Wait for success before calling render_master_mp4 for the 1080x1920 30fps MP4.',
              '6. Call run_qa_gate to verify both script/storyboard QA and the FFprobe binary report.',
              '7. Author platform-specific TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels metadata in-session and call save_publish_package.',
              '8. Optionally after 48h telemetry, author feedback actions and call save_feedback_actions with applyImmediately: true.',
            ],
            systemPromptBlock: SYSTEM_PROMPT_BLOCK,
            formats: {
              'crosspost-65s': {
                durationSec: '62.0–68.0',
                shotCount: '6–8 panels (default 8)',
                wordBudgetAt165Wpm: '160–185 words',
                windows: [
                  '0–1s: Frame-1 hook (first spoken word <= 0.33s) + headline <= 6 words',
                  '1–3s: Specific checkable promise + exact topic keyword aloud',
                  '3–5s: Concrete proof number/stat before 5.0s (TikTok CRP gate)',
                  '5–15s: First full value point + open 1 curiosity loop',
                  '15–45s: 3–4 numbered beats (~7–8s each), closing secondary loop',
                  '45–60s: Biggest payoff promised at 0–3s + spoken send trigger',
                  '60–65s: Real bonus beat, then a clear ending that does not lead back to the opening',
                ],
              },
              'rapid-30s': {
                durationSec: '27.0–32.0',
                shotCount: '6–8 panels (default 6)',
                wordBudgetAt165Wpm: '72–85 words',
                windows: [
                  '0–3s: Hook + topic keyword',
                  '3–11s: Mechanism + concrete proof before 5.0s',
                  '11–20s: Psychology / visual metaphor',
                  '20–26s: Actionable learning pearl / catch',
                  '26–30s: A clear ending: the takeaway and send trigger, with no loop back to the opening',
                ],
              },
            },
            brandVisualBible: {
              resolution: '1080x1920 (9:16), 30fps, H.264/AAC',
              palette: {
                background: '#0E1117',
                keyIdeas: '#00F5A0',
                warnings: '#FF4D6D',
                kineticTypography: '#FFFFFF',
              },
              safeZone: 'x 90–990 px, y 270–1250 px (captions at y 950–1250 px, <= 2 lines, <= 6 words per line)',
              nonFaceRule: 'Include at least one non-face diagram/demo scene before 30s (hasFace: false).',
            },
            visualTemplates: describeVisualTemplatesForPrompt(),
            graphicLabelSlots: GRAPHIC_LABEL_SLOTS,
            graphicLabelMaxLength: GRAPHIC_LABEL_MAX_LENGTH,
            criticGateChecklist: [
              'Pacing & Clutter: stacked top/bottom comparisons instead of cramped side-by-side mobile layouts; kineticText <= 10 words.',
              'Keep advertiser-supplied product and brand names in commercials. Use generic UI labels for educational content.',
              'Safe Zone: captions and visual graphics fit inside x 90–990, y 270–1250.',
              'Negative Prompt Ban List: zero occurrences of any term in banList.',
              'Retention Rules: frame-1 speech (<= 0.33s), concrete proof < 5.0s, a clear ending with no loop back to the opening, exact format duration & shot count.',
              'On-screen Figures: every scene graphicLabels fills the chosen template required slots with this topic own numbers matching voiceover.',
            ],
            banList: workspace.banList,
            learnedHooks: workspace.learnedHooks,
            learnedTemplates: workspace.learnedTemplates,
          };
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(guide, null, 2) }],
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
        // Unwrapped first, so the role check, audit row and idempotency all see the tool that really runs.
        const called = options.compact && req.params?.name === 'run_studio_tool'
          ? isRequestObject(req.params.arguments) ? req.params.arguments : {}
          : req.params;
        const toolName = String(called?.name ?? '');
        const identity = options.identity ?? null;
        const required: RequiredRole = (MCP_TOOL_ROLES as Record<string, RequiredRole>)[toolName] ?? 'editor';
        const denied = mcpToolDenial(identity, required);
        if (denied || !identity) return { jsonrpc: '2.0', id, error: denied ?? { code: -32001, message: 'Unauthorized: sign in with a personal MCP token.' } };
        setContextPrincipal({ userId: identity.userId, displayName: identity.displayName, role: identity.role });
        const args = (called?.arguments ?? {}) as Record<string, unknown>;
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
          const { idempotencyKey, ...toolArgs } = args;
          // isError results (missing topic, missing storyboard, ...) are not stored under the key: the agent fixes the
          // precondition and retries the same call.
          const result = options.compact && toolName === 'search_studio_tools'
            ? searchStudioTools(toolArgs.query)
            : JOB_TOOLS.has(toolName)
            ? await executeJobTool(toolName, toolArgs, idempotencyKey, identity, options.jobService ?? jobServiceFor(getSql(), options.dataDir), options.noJobRuntime === true)
            : await runIdempotentTool('mcp.' + toolName, idempotencyKey, toolArgs, () =>
              executeMcpTool(toolName, toolArgs, options?.dataDir, identity), { store: (value) => value.isError !== true && !INSPECTION_TOOLS.has(toolName) });
          const failed = (result as { isError?: boolean }).isError === true;
          logToolCall(failed);
          await auditToolCall(identity, toolName, failed);
          return { jsonrpc: '2.0', id, result };
        } catch (toolError) {
          // MCP reports tool failures as results so the agent can read them; the category says whether to retry.
          const { status: _status, ...formatted } = formatApiError(toolError);
          const body = formatted.code === 'EDIT_CONFLICT'
            ? { ...formatted, error: `${formatted.error} Re-read the workspace (list_topics or the workspace resource) and call the tool again; conflicts are not stored under the idempotencyKey, so reusing it is fine.` }
            : formatted;
          logToolCall(true);
          await auditToolCall(identity, toolName, true);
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
export async function handleMcpStdioLine(
  line: string,
  options: { dataDir?: string; resolveIdentity?: () => Promise<Principal>; compact?: boolean } = {},
): Promise<JsonRpcResponse | null> {
  const trimmed = line.trim();
  if (!trimmed) return null;
  return runWithContext({ correlationId: newCorrelationId(), user: 'mcp-stdio' }, async () => {
    let identity: Principal | null = null;
    if (options.resolveIdentity) {
      try {
        identity = await options.resolveIdentity();
        setContextPrincipal({ userId: identity.userId, displayName: identity.displayName, role: identity.role });
      } catch (err) {
        getLogger().warn({ transport: 'stdio', reason: err instanceof Error ? err.message : 'unknown' }, 'mcp stdio identity refused');
      }
    }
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
      return await handleMcpJsonRpc(parsed, { dataDir: options.dataDir, identity, noJobRuntime: true, compact: options.compact });
    } catch (err) {
      const { error, correlationId } = formatApiError(err);
      return { jsonrpc: '2.0', id: requestId(parsed), error: { code: -32603, message: error, data: { correlationId } } };
    }
  });
}

/** Tool name and outcome only; arguments are editorial content and never audited. */
async function auditToolCall(identity: Principal, toolName: string, failed: boolean): Promise<void> {
  await recordAuditBestEffort({
    action: 'mcp.tool_called',
    outcome: failed ? 'failure' : 'success',
    actor: principalToActor(identity),
    method: identity.kind === 'service' ? 'service' : 'mcp_token',
    target: { type: 'mcp_tool', id: toolName },
  });
}

/** Read-only, and their images are too large to keep under an idempotency key. */
const INSPECTION_TOOLS = new Set(['inspect_frames', 'list_overlays']);
const JOB_TOOLS = new Set(['render_master_mp4', 'synthesize_voiceover', 'generate_scene_clip', 'generate_video', 'get_job', 'list_jobs', 'cancel_job']);
const JOB_LABEL: Record<JobKind, string> = { render: 'render', tts: 'voiceover', scene_clip: 'scene clip', video: 'video' };
const TOOL_KIND: Record<string, JobKind> = {
  render_master_mp4: 'render', synthesize_voiceover: 'tts', generate_scene_clip: 'scene_clip', generate_video: 'video',
};

function jobWaitMs(raw: unknown, defaultMs: number): number {
  const { mcpWaitMaxMs } = jobConfig();
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return Math.min(defaultMs, mcpWaitMaxMs);
  return Math.min(Math.max(0, Math.floor(raw) * 1000), mcpWaitMaxMs);
}

function jobErrorBody(err: unknown): Record<string, unknown> {
  const { status: _status, ...formatted } = formatApiError(err);
  const details = (formatted as { details?: Record<string, unknown> }).details;
  return details && 'changedScenes' in details ? { ...formatted, changedScenes: details.changedScenes } : formatted;
}

/** Agent-facing shape of a finished (or still active) job. Render keeps the MasterRenderResult fields agents rely on. */
function formatJobToolResult(view: JobView, opts: { noRuntime?: boolean } = {}) {
  const ids = { jobId: view.id };
  if (view.state === 'succeeded' && view.result) {
    const r = view.result;
    if (r.kind === 'render') return textResult({ ...r.master, ...ids, artifactVersionId: r.artifactVersionId }, !r.master.report.passedAllHardChecks);
    if (r.kind === 'tts') {
      return textResult({
        topicCode: view.topicCode, voice: view.params.voice ?? null, filename: r.filename, downloadUrl: r.downloadUrl,
        generatedAt: r.generatedAt, ...ids, artifactVersionId: r.artifactVersionId,
      });
    }
    if (r.kind === 'video') return textResult({ topicCode: view.topicCode, downloadUrl: r.downloadUrl, model: r.model, durationSec: r.durationSec, ...ids, artifactVersionId: r.artifactVersionId });
    return textResult({ ...r.clip, ...ids, artifactVersionId: r.artifactVersionId });
  }
  if (view.state === 'failed' || view.state === 'interrupted' || view.state === 'cancelled') {
    return textResult({
      error: view.error?.message ?? `The ${JOB_LABEL[view.kind]} ${view.state}.`,
      code: view.error?.code ?? view.state.toUpperCase(),
      jobId: view.id,
      state: view.state,
      correlationId: view.error?.correlationId ?? getCorrelationId() ?? newCorrelationId(),
    }, true);
  }
  const message = opts.noRuntime
    ? `The ${JOB_LABEL[view.kind]} is queued. mcp-stdio runs no job worker, so the studio web server runs it; call get_job with this jobId to follow it.`
    : `The ${JOB_LABEL[view.kind]} is queued or running. Call get_job with this jobId to follow it.`;
  return textResult({ job: view, message });
}

async function executeJobTool(
  toolName: string,
  args: Record<string, unknown>,
  idempotencyKey: unknown,
  identity: Principal,
  service: JobService,
  noRuntime: boolean,
) {
  const principal: JobPrincipal = principalToJobPrincipal(identity, 'mcp');
  const correlationId = getCorrelationId() ?? null;
  const cfg = jobConfig();

  if (toolName === 'get_job') {
    if (typeof args.jobId !== 'string' || !args.jobId) return textResult('get_job requires a jobId.', true);
    return textResult({ job: await service.get(args.jobId, principal) });
  }
  if (toolName === 'list_jobs') {
    const topicId = typeof args.topicId === 'number' && Number.isInteger(args.topicId) ? args.topicId : undefined;
    const { active, recent } = await service.list(principal, topicId === undefined ? {} : { topicId });
    return textResult({ active, recent });
  }
  if (toolName === 'cancel_job') {
    if (typeof args.jobId !== 'string' || !args.jobId) return textResult('cancel_job requires a jobId.', true);
    const jobId = args.jobId;
    const outcome = await runIdempotentTool('mcp.cancel_job', idempotencyKey, args, () => service.cancel(jobId, principal, { correlationId }), { settings: { lockSeconds: 30 } });
    return textResult({ job: outcome.job, effect: outcome.effect });
  }

  const kind = TOOL_KIND[toolName];
  // The tool stays listed so an older caller is told why, rather than getting "unknown tool".
  if (kind === 'scene_clip') return textResult({ error: SCENE_CLIPS_RETIRED, code: 'VALIDATION' }, true);
  const input: Record<string, unknown> = { kind, topicId: args.topicId, force: args.force === true };
  if (kind === 'tts' && typeof args.voice === 'string') input.voice = args.voice;
  if (kind === 'video' && args.model !== undefined) input.model = args.model;
  // The submission is the idempotent, paid part: a retried call with the same key returns the same job. Waiting is not
  // stored, so a long wait never holds the key and a retry just re-follows the same job. Refusals are returned as
  // markers (not thrown) so they are released rather than stored under the key.
  // Only the submission inputs are hashed (P2 WR-09): waitSeconds changes how long this call waits, not what is
  // submitted, so a retry with the same key and a different wait (e.g. 0 after a client-side timeout) gets the same
  // job. `force` stays in the hash: it changes what is submitted (a new, paid take), so reusing a key across it is a
  // key-reuse error rather than a silently ignored "New take".
  type Submitted = JobSubmitResponse | { refused: Record<string, unknown> };
  const { waitSeconds: _wait, ...submitArgs } = args;
  const submitted = await runIdempotentTool<Submitted>('mcp.' + toolName, idempotencyKey, submitArgs, async () => {
    try {
      return await service.submit(input, principal, { correlationId });
    } catch (err) {
      const status = (err as { statusCode?: unknown }).statusCode;
      if (typeof status === 'number' && status < 500) return { refused: jobErrorBody(err) };
      throw err;
    }
  }, { settings: { lockSeconds: 30 }, store: (value) => !('refused' in value) });
  if ('refused' in submitted) return textResult(submitted.refused, true);

  const waitMs = noRuntime ? 0 : jobWaitMs(args.waitSeconds, kind === 'video' ? 0 : cfg.mcpWaitDefaultMs);
  const view = await service.wait(submitted.job.id, waitMs, principal);
  return formatJobToolResult(view, { noRuntime });
}

async function executeMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  dataDir?: string,
  identity: Principal | null = null,
) {
  const snapshot = await readSnapshot(getSql());
  const workspace = toPipelineState(snapshot.workspace);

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
        target_demographic: 'General audience',
        format:
          format === 'crosspost-65s'
            ? '62–68s cross-post vertical master (1080x1920, 30fps)'
            : '30-second vertical video (9:16)',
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
      markIdempotencySpent();

      const updated = {
        ...workspace,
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
      await commitWorkspaceEdit(getSql(), snapshot, stripView(updated));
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
      markIdempotencySpent();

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
      await commitWorkspaceEdit(getSql(), snapshot, stripView(updated));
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
        ...(run.stage3.characters ? { characters: run.stage3.characters } : {}),
      });
      markIdempotencySpent();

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
      await commitWorkspaceEdit(getSql(), snapshot, stripView(updated));
      return textResult(approvedStoryboard);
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

    case 'inspect_frames': {
      const parsed = inspectFramesArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      const topic = workspace.topics.find((t) => t.id === parsed.data.topicId);
      if (!topic) return textResult(`Topic ID ${parsed.data.topicId} not found.`, true);
      const { summary, images } = await inspectFrames(getSql(), topic.topicCode, parsed.data, dataDir);
      const text = textResult({ topicCode: topic.topicCode, ...summary });
      return { ...text, content: [...text.content, ...images.map((data) => ({ type: 'image', data, mimeType: 'image/jpeg' }))] };
    }

    case 'list_overlays': {
      const parsed = listOverlaysArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      const topic = workspace.topics.find((t) => t.id === parsed.data.topicId);
      if (!topic) return textResult(`Topic ID ${parsed.data.topicId} not found.`, true);
      return textResult({ topicCode: topic.topicCode, ...(await listOverlays(getSql(), topic.topicCode, parsed.data.timeSec)) });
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
      markIdempotencySpent();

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
              ...(run.stage5?.publishedAt ? { publishedAt: run.stage5.publishedAt } : {}),
            },
            updatedAt: new Date().toISOString(),
          },
        },
      };
      await commitWorkspaceEdit(getSql(), snapshot, stripView(updated));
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
        markIdempotencySpent();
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
      await commitWorkspaceEdit(getSql(), snapshot, stripView(nextWorkspace));

      return textResult({
        appliedCount: actions.length,
        nextQueuedTopic: getNextQueuedTopic(nextWorkspace.topics),
        learnedHooksCount: nextWorkspace.learnedHooks.length,
        learnedTemplatesCount: nextWorkspace.learnedTemplates.length,
      });
    }

    case 'save_script': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      if (!topic) return textResult(`Topic ID ${topicId} not found.`, true);
      const rawScript = args.script;
      if (!isRequestObject(rawScript)) {
        return textResult('save_script requires a "script" object payload.', true);
      }

      const existingRun = workspace.runs[topic.id];
      const format: VideoFormat =
        args.format === 'rapid-30s'
          ? 'rapid-30s'
          : args.format === 'crosspost-65s'
            ? 'crosspost-65s'
            : existingRun?.format ?? 'crosspost-65s';

      const selectedHookId =
        rawScript.selectedHookId === 'b' || rawScript.selectedHookId === 'c' ? rawScript.selectedHookId : 'a';
      const targetWpm =
        typeof rawScript.targetWpm === 'number' && Number.isFinite(rawScript.targetWpm) && rawScript.targetWpm > 0
          ? rawScript.targetWpm
          : 165;

      // D-01/D-02: MCP authors can attach sources, but they are always editor citations attributed to the caller;
      // a caller-supplied `grounding` record would pass as search evidence, so it is never stored.
      const { grounding: _callerGrounding, ...scriptWithoutGrounding } = rawScript;
      const normalisedCitations = normaliseEditorCitations(scriptWithoutGrounding.researchStats, {
        byLabel: identity?.displayName ?? 'MCP',
        today: new Date().toISOString().slice(0, 10),
      });
      const scriptCandidate = {
        ...scriptWithoutGrounding,
        ...(Array.isArray(normalisedCitations.stats) ? { researchStats: normalisedCitations.stats } : {}),
        format,
        generatedAt:
          typeof rawScript.generatedAt === 'string' && rawScript.generatedAt.trim()
            ? rawScript.generatedAt.trim()
            : new Date().toISOString(),
        selectedHookId,
        targetWpm,
      } as Stage2ScriptOutput;

      if (!Array.isArray(scriptCandidate.beats) || scriptCandidate.beats.length === 0) {
        return textResult('save_script requires at least one beat in script.beats.', true);
      }
      if (!Array.isArray(scriptCandidate.hookVariants) || scriptCandidate.hookVariants.length === 0) {
        return textResult('save_script requires at least one hook variant in script.hookVariants.', true);
      }

      const candidateWorkspace = {
        ...workspace,
        topics: workspace.topics.map((t) =>
          t.id === topic.id ? { ...t, status: 'scripting' as const } : t,
        ),
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...(existingRun
              ? invalidateDownstreamApproval(existingRun, topic.topicCode)
              : { topicId: topic.id, format }),
            format,
            stage2: scriptCandidate,
            updatedAt: new Date().toISOString(),
          },
        },
      };

      const parsed = parseWorkspacePayload(candidateWorkspace);
      if (!parsed.ok) {
        return textResult({ error: 'Invalid Stage 2 script payload.', problems: parsed.problems }, true);
      }

      await mcpTestHooks.beforeCommit?.(toolName);
      await commitWorkspaceEdit(getSql(), snapshot, stripView(parsed.workspace));
      const savedScript = parsed.workspace.runs[topic.id].stage2!;
      const allCopy = [
        savedScript.payoffStatement,
        savedScript.sendTriggerLine,
        ...savedScript.hookVariants.map((h) => h.line),
        ...savedScript.beats.map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
      ];
      return textResult({
        topicCode: topic.topicCode,
        format,
        droppedCitations: normalisedCitations.dropped,
        script: savedScript,
        metrics: estimateScriptMetrics(savedScript.beats, savedScript.targetWpm),
        bannedTermHits: findBannedTerms(allCopy, parsed.workspace.banList),
      });
    }

    case 'save_storyboard': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      if (!topic) return textResult(`Topic ID ${topicId} not found.`, true);
      if (!Array.isArray(args.scenes) || args.scenes.length === 0) {
        return textResult('save_storyboard requires a non-empty "scenes" array.', true);
      }
      if (!args.scenes.every((entry) => isRequestObject(entry))) {
        return textResult('Every entry in save_storyboard.scenes must be an object.', true);
      }

      const existingRun = workspace.runs[topic.id];
      const format: VideoFormat =
        args.format === 'rapid-30s'
          ? 'rapid-30s'
          : args.format === 'crosspost-65s'
            ? 'crosspost-65s'
            : existingRun?.format ?? 'crosspost-65s';

      const verificationStatus: Stage3StoryboardOutput['verificationStatus'] =
        args.verificationStatus === 'approved' || args.verificationStatus === 'revision_requested'
          ? args.verificationStatus
          : 'draft';

      const rawScenes = args.scenes as unknown as StoryboardScene[];
      for (const scene of rawScenes) {
        if (
          typeof scene.startSec !== 'number' ||
          typeof scene.endSec !== 'number' ||
          !Number.isFinite(scene.startSec) ||
          !Number.isFinite(scene.endSec) ||
          scene.endSec <= scene.startSec
        ) {
          return textResult(
            `Scene ${String(scene.sceneNumber ?? '?')} must have finite startSec and endSec with endSec > startSec.`,
            true,
          );
        }
      }

      if (verificationStatus === 'approved') {
        const problem = await panelProblem(topic.topicCode, rawScenes, dataDir);
        if (problem) return textResult(problem, true);
      }
      const sanitized = sanitizeScenes(rawScenes);
      const criticFlags = Array.isArray(args.criticFlags) ? (args.criticFlags as CriticFlag[]) : [];
      const storyboard: Stage3StoryboardOutput = {
        generatedAt: new Date().toISOString(),
        verificationStatus,
        scenes: sanitized,
        criticFlags,
        // An MCP save replaces scenes, not the critic's notes on the wording, so those are carried forward (WR-05).
        ...(existingRun?.stage3?.claimFlags ? { claimFlags: existingRun.stage3.claimFlags } : {}),
        ...(existingRun?.stage3?.characters ? { characters: existingRun.stage3.characters } : {}),
      };

      const stage4 = buildStage4FromStoryboard(topic.topicCode, storyboard, existingRun?.stage4);
      const updatedRun = {
        ...(existingRun ?? { topicId: topic.id, format }),
        format,
        stage3: storyboard,
        stage4,
        updatedAt: new Date().toISOString(),
      };

      const candidateWorkspace = {
        ...workspace,
        topics: workspace.topics.map((t) =>
          t.id === topic.id ? { ...t, status: 'storyboard' as const } : t,
        ),
        runs: {
          ...workspace.runs,
          [topic.id]: updatedRun,
        },
      };

      const parsed = parseWorkspacePayload(candidateWorkspace);
      if (!parsed.ok) {
        return textResult({ error: 'Invalid Stage 3 storyboard payload.', problems: parsed.problems }, true);
      }

      await mcpTestHooks.beforeCommit?.(toolName);
      const approve = verificationStatus === 'approved';
      let approvalFailure: Error | null = null;
      try {
        // An approved save and its approval row commit together (P2 CR-01): a save that says "approved" with no row
        // would read as approved in the workspace but never pass the render gate, so either both land or neither.
        await commitWorkspaceEdit(getSql(), snapshot, stripView(parsed.workspace), approve ? {
          onCommit: async (tx) => {
            const stored = (await readItem(tx, 'run', topic.id))?.value as ProductionRun | undefined;
            try {
              await grantApprovalIn(tx, {
                topicId: topic.id,
                topicCode: topic.topicCode,
                stage: 'storyboard',
                revision: storyboardApprovalRevision(stored?.format ?? format, stored?.stage3?.scenes ?? []),
                artifactVersionId: null,
                details: {},
                principal: identity,
                source: 'mcp',
                correlationId: getCorrelationId() ?? null,
              });
            } catch (err) {
              approvalFailure = err instanceof Error ? err : new Error('The approval could not be recorded.');
              throw approvalFailure;
            }
          },
        } : {});
      } catch (err) {
        if (!approvalFailure) throw err;
        getLogger().warn({ topicId: topic.id, code: (approvalFailure as { code?: unknown }).code }, 'mcp storyboard approval could not be recorded');
        return textResult({
          error: `The storyboard was not saved, because its approval could not be recorded: ${(approvalFailure as Error).message} `
            + 'Nothing was changed. Fix the cause and call save_storyboard again, or save it as a draft.',
          approvalRecorded: false,
        }, true);
      }
      const savedRun = parsed.workspace.runs[topic.id];
      const approvalRecorded: boolean | undefined = approve ? true : undefined;
      return textResult({
        topicCode: topic.topicCode,
        format,
        storyboard: savedRun.stage3,
        qaGate: evaluateQAGate(savedRun, parsed.workspace.banList),
        ...(approvalRecorded === undefined ? {} : { approvalRecorded }),
      });
    }

    case 'save_publish_package': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      if (!topic) return textResult(`Topic ID ${topicId} not found.`, true);

      const publishPackageSchema = z.object({
        tiktok: z.object({
          caption: z.string().min(1).max(4_000),
          pinnedComment: z.string().min(1).max(2_000),
        }),
        youtubeShorts: z.object({
          title: z.string().min(1).max(200),
          description: z.string().min(1).max(5_000),
          relatedVideoLink: z.string().max(1_000),
        }),
        instagramReels: z.object({
          caption: z.string().min(1).max(4_000),
          coverFrameSpec: z.string().min(1).max(2_000),
        }),
        facebookReels: z.object({
          caption: z.string().min(1).max(4_000),
          fastTrackSlotDay: z.number().int().min(1).max(31),
        }),
      });

      const pkgParsed = publishPackageSchema.safeParse(args.package);
      if (!pkgParsed.success) {
        const problems = pkgParsed.error.issues
          .slice(0, 5)
          .map((issue) => `package.${issue.path.join('.')}: ${issue.message}`);
        return textResult({ error: 'Invalid Stage 5 publishing package.', problems }, true);
      }

      const existingRun = workspace.runs[topic.id];
      const format: VideoFormat = existingRun?.format ?? 'crosspost-65s';
      const telemetry: PlatformTelemetryRow[] = Array.isArray(args.telemetry)
        ? (args.telemetry as PlatformTelemetryRow[])
        : existingRun?.stage5?.telemetry ?? [];

      const stage5 = {
        ...existingRun?.stage5,
        generatedAt: new Date().toISOString(),
        package: pkgParsed.data as PublishingPackage,
        telemetry,
        feedbackActions: existingRun?.stage5?.feedbackActions ?? [],
      };

      const candidateWorkspace = {
        ...workspace,
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...(existingRun ?? { topicId: topic.id, format }),
            stage5,
            updatedAt: new Date().toISOString(),
          },
        },
      };

      const parsed = parseWorkspacePayload(candidateWorkspace);
      if (!parsed.ok) {
        return textResult({ error: 'Invalid Stage 5 workspace payload.', problems: parsed.problems }, true);
      }

      await mcpTestHooks.beforeCommit?.(toolName);
      await commitWorkspaceEdit(getSql(), snapshot, stripView(parsed.workspace));
      return textResult({
        topicCode: topic.topicCode,
        stage5: parsed.workspace.runs[topic.id].stage5,
      });
    }

    case 'save_feedback_actions': {
      const topicId = Number(args.topicId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      const run = workspace.runs[topicId];
      if (!topic || !run?.stage5) {
        return textResult(
          `Topic ${topicId} has no Stage 5 publish package yet. Call save_publish_package or generate_publish_package first.`,
          true,
        );
      }

      const feedbackActionSchema = z.object({
        id: z.string().min(1).max(200),
        title: z.string().min(1).max(4_000),
        signalAndResponse: z.string().min(1).max(4_000),
        routedTo: z.enum(['Stage 1', 'Stage 2', 'Stage 3']),
        applied: z.boolean().optional().default(false),
        bumpTopicIds: z.array(z.number().int().nonnegative().max(1_000_000)).max(100).optional(),
        newVisualTemplate: z
          .object({
            id: z.string().min(1).max(200),
            name: z.string().min(1).max(200),
            description: z.string().min(1).max(4_000),
          })
          .optional(),
        newHookFormula: z
          .object({
            id: z.string().min(1).max(200),
            formula: z.string().min(1).max(4_000),
            bestPillars: z.string().min(1).max(200),
          })
          .optional(),
      });

      const actionsParsed = z.array(feedbackActionSchema).min(1).max(50).safeParse(args.feedbackActions);
      if (!actionsParsed.success) {
        const problems = actionsParsed.error.issues
          .slice(0, 5)
          .map((issue) => `feedbackActions.${issue.path.join('.')}: ${issue.message}`);
        return textResult({ error: 'Invalid Stage 5C feedbackActions payload.', problems }, true);
      }

      const actions = actionsParsed.data as FeedbackLoopAction[];
      let nextWorkspace = {
        ...workspace,
        runs: {
          ...workspace.runs,
          [topic.id]: {
            ...run,
            stage5: {
              ...run.stage5,
              feedbackActions: actions,
            },
            updatedAt: new Date().toISOString(),
          },
        },
      };

      let appliedCount = 0;
      if (args.applyImmediately === true) {
        for (const action of actions) {
          if (!action.applied) {
            nextWorkspace = applyFeedbackActionToWorkspace(nextWorkspace, topic.id, action.id);
            appliedCount += 1;
          }
        }
      }

      const parsed = parseWorkspacePayload(nextWorkspace);
      if (!parsed.ok) {
        return textResult({ error: 'Invalid Stage 5C feedback workspace payload.', problems: parsed.problems }, true);
      }

      await mcpTestHooks.beforeCommit?.(toolName);
      await commitWorkspaceEdit(getSql(), snapshot, stripView(parsed.workspace));
      return textResult({
        topicCode: topic.topicCode,
        savedCount: actions.length,
        appliedCount,
        nextQueuedTopic: getNextQueuedTopic(parsed.workspace.topics),
        learnedHooksCount: parsed.workspace.learnedHooks.length,
        learnedTemplatesCount: parsed.workspace.learnedTemplates.length,
      });
    }

    default:
      return textResult(`Unknown MCP tool: ${toolName}`, true);
  }
}
