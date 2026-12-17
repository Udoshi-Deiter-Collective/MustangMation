import { createHash, randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import type { PipelineWorkspaceState, ProductionRun } from '../src/types/pipeline';
import { CONTENT_PILLARS, createInitialTopics } from '../src/data/topics';
import {
  DEFAULT_BAN_LIST,
  INITIAL_AB_HYPOTHESES,
  INITIAL_LEARNED_HOOKS,
  INITIAL_LEARNED_TEMPLATES,
  INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../src/data/sampleRun';
import { computePillarTopicRange } from '../src/utils/taxonomy';
import { LEGACY_WORKSPACE_ID, workspaceId } from './db/workspaceScope';
import { parseWorkspacePayload } from '../src/utils/workspaceSchema';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,48}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]{1,140}$/;

export function getDataDir(overrideDir?: string): string {
  const configured = overrideDir || process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  return path.resolve(configured);
}

export function ensureDirSync(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * Resolves a child path and enforces strict confinement inside `baseDir`.
 */
export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, ...segments);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return resolved;
}

export function assertSafeTopicCode(topicCode: string): string {
  const cleaned = String(topicCode ?? '').trim();
  if (!SAFE_SEGMENT_RE.test(cleaned)) {
    throw Object.assign(
      new Error(`Invalid topic code "${cleaned}". Expected alphanumeric, dash, or underscore.`),
      { statusCode: 400 },
    );
  }
  return cleaned;
}

export function assertSafeFilename(filename: string): string {
  const cleaned = String(filename ?? '').trim();
  if (!SAFE_FILENAME_RE.test(cleaned) || cleaned.includes('..') || cleaned.startsWith('.')) {
    throw new Error(`Invalid filename "${cleaned}".`);
  }
  return cleaned;
}

export function createSeedWorkspace(): PipelineWorkspaceState {
  return {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: {
      13: SAMPLE_RUN_TOPIC_13,
    },
    activeTopicId: 13,
    activeStage: 1,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  };
}

/** A new account starts with one worked example and clean account-level statistics. */
export function createStarterWorkspace(): PipelineWorkspaceState {
  const seed = createSeedWorkspace();
  const topic = seed.topics.find((item) => item.id === SAMPLE_RUN_TOPIC_13.topicId)!;
  const pillar = seed.pillars.find((item) => item.id === topic.pillarId)!;
  return structuredClone({
    ...seed,
    topics: [{ ...topic, priority: 1 }],
    pillars: [{ ...pillar, topicRange: computePillarTopicRange(pillar.id, [topic]) }],
    runs: {
      [topic.id]: { ...SAMPLE_RUN_TOPIC_13, stage5: { ...SAMPLE_RUN_TOPIC_13.stage5!, feedbackActions: [] } },
    },
    learnedHooks: [],
    learnedTemplates: [],
    abHypotheses: [],
    monetization: {
      tiktokFollowers: 0,
      tiktokViews30d: 0,
      tiktokPersonalAccount: true,
      youtubeShortsViews90d: 0,
      youtubeTermsAccepted: false,
      igAccountStatusChecked: '',
      fbReelsPosted30d: 0,
      fbDistinctDays30d: 0,
    },
  });
}

export function getWorkspaceFilePath(dataDir?: string): string {
  const base = getDataDir(dataDir);
  ensureDirSync(base);
  return resolveConfinedPath(base, 'workspace.json');
}

export function getWorkspaceDataDir(dataDir?: string): string {
  const base = getDataDir(dataDir);
  return workspaceId() === LEGACY_WORKSPACE_ID ? base : resolveConfinedPath(base, 'workspaces', workspaceId());
}

export function getRendersRootDir(dataDir?: string): string {
  const rendersDir = resolveConfinedPath(getWorkspaceDataDir(dataDir), 'renders');
  ensureDirSync(rendersDir);
  return rendersDir;
}

export function getTopicRenderDir(topicCode: string, dataDir?: string): string {
  const safeCode = assertSafeTopicCode(topicCode);
  const rendersRoot = getRendersRootDir(dataDir);
  const topicDir = resolveConfinedPath(rendersRoot, `topic_${safeCode}`);
  ensureDirSync(topicDir);
  return topicDir;
}

export function resolveArtifactFilePath(
  topicCode: string,
  filename: string,
  dataDir?: string,
): string {
  const safeCode = assertSafeTopicCode(topicCode);
  const safeName = assertSafeFilename(filename);
  const topicDir = getTopicRenderDir(safeCode, dataDir);
  return resolveConfinedPath(topicDir, safeName);
}

export const WORKSPACE_BACKUP_RE = /^workspace-(\d{4}-\d{2}-\d{2}T[0-9-]+Z)-(\d{4})\.json$/;

export type WorkspaceDocumentRead =
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string }
  | { status: 'ok'; raw: unknown; sha256: string; bytes: number };

/** Reads a workspace document without ever modifying it. Reasons never include absolute paths. */
export function readWorkspaceDocument(filePath: string): WorkspaceDocumentRead {
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { status: 'missing' };
    return { status: 'unreadable', reason: `could not be opened (${code ?? 'unknown'})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(buffer.toString('utf-8'));
  } catch {
    return { status: 'unreadable', reason: 'not valid JSON' };
  }
  const topics = raw && typeof raw === 'object' ? (raw as { topics?: unknown }).topics : undefined;
  if (!Array.isArray(topics) || topics.length === 0) return { status: 'unreadable', reason: 'has no topics' };
  return { status: 'ok', raw, sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length };
}

const KNOWN_WORKSPACE_KEYS = new Set<string>([...Object.keys(createSeedWorkspace()), 'activeTopicId', 'activeStage']);

/**
 * Brings any supported workspace document (current, older sections missing, backup copy) to the validated
 * current shape. The seed supplies defaults for absent sections and sample
 * graphic labels are restored. Unknown top-level keys are returned separately so they survive Export.
 */
export function normalizeWorkspaceDocument(raw: unknown):
  | { ok: true; workspace: PipelineWorkspaceState; extras: Record<string, unknown> }
  | { ok: false; problems: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, problems: ['workspace: expected an object'] };
  const source = raw as Record<string, unknown>;
  const known: Record<string, unknown> = {};
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (KNOWN_WORKSPACE_KEYS.has(key)) known[key] = value;
    else extras[key] = value;
  }
  const merged = { ...createSeedWorkspace(), ...known } as Record<string, unknown>;
  const runsIn = merged.runs;
  if (runsIn && typeof runsIn === 'object' && !Array.isArray(runsIn)) {
    const objectRuns: Record<number, ProductionRun> = {};
    const passthrough: Record<string, unknown> = {};
    for (const [key, run] of Object.entries(runsIn as Record<string, unknown>)) {
      if (run && typeof run === 'object' && !Array.isArray(run)) objectRuns[Number(key)] = run as ProductionRun;
      else passthrough[key] = run;
    }
    let filled: Record<number, ProductionRun> = objectRuns;
    try {
      filled = backfillSampleGraphicLabels(objectRuns);
    } catch {
      // A malformed scene list is reported by schema validation below.
    }
    const runs: Record<string, unknown> = { ...passthrough };
    for (const [key, run] of Object.entries(filled)) {
      const stage4 = run.stage4;
      runs[key] = stage4 && typeof stage4 === 'object' && 'ttsAudioBase64' in stage4
        ? { ...run, stage4: Object.fromEntries(Object.entries(stage4).filter(([k]) => k !== 'ttsAudioBase64')) }
        : run;
    }
    merged.runs = runs;
  }
  const parsed = parseWorkspacePayload(merged);
  return parsed.ok ? { ok: true, workspace: parsed.workspace, extras } : { ok: false, problems: parsed.problems };
}

/**
 * Templates now draw topic figures from scene.graphicLabels instead of fixed Topic 013 text. Workspaces saved
 * earlier hold the Topic 013 storyboard without labels; restore them only for scenes that exactly match a
 * sample scene, so no other topic picks up the sample's figures.
 */
function backfillSampleGraphicLabels(runs: Record<number, ProductionRun>): Record<number, ProductionRun> {
  const sampleScenes = SAMPLE_RUN_TOPIC_13.stage3?.scenes ?? [];
  const result: Record<number, ProductionRun> = {};
  for (const [key, run] of Object.entries(runs)) {
    const scenes = run.stage3?.scenes;
    const needsLabels = scenes?.some((scene) => !scene.graphicLabels && sampleScenes.some((sample) =>
      sample.graphicLabels && sample.visualTemplate === scene.visualTemplate && sample.kineticText === scene.kineticText));
    result[Number(key)] = !needsLabels || !run.stage3 ? run : {
      ...run,
      stage3: {
        ...run.stage3,
        scenes: scenes!.map((scene) => {
          if (scene.graphicLabels) return scene;
          const sample = sampleScenes.find((candidate) =>
            candidate.visualTemplate === scene.visualTemplate && candidate.kineticText === scene.kineticText);
          return sample?.graphicLabels ? { ...scene, graphicLabels: sample.graphicLabels } : scene;
        }),
      },
    };
  }
  return result;
}

export interface RenderArtifactInfo {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

export function listTopicArtifacts(topicCode: string, dataDir?: string): RenderArtifactInfo[] {
  const safeCode = assertSafeTopicCode(topicCode);
  const topicDir = getTopicRenderDir(safeCode, dataDir);
  const entries = fs.readdirSync(topicDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && SAFE_FILENAME_RE.test(e.name) && !e.name.startsWith('.') && !e.name.includes('..'))
    .map((e) => {
      const fullPath = resolveConfinedPath(topicDir, e.name);
      const stat = fs.statSync(fullPath);
      return {
        filename: e.name,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        downloadUrl: `/api/media/download/${encodeURIComponent(safeCode)}/${encodeURIComponent(e.name)}`,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const TOPIC_DIR_RE = /^topic_([a-zA-Z0-9_-]{1,24})$/;

/**
 * Indexes saved render artifacts across all topic render directories in a single disk scan.
 */
export function listAllTopicArtifacts(dataDir?: string): Record<string, RenderArtifactInfo[]> {
  const rendersRoot = getRendersRootDir(dataDir);
  const dirs = fs.readdirSync(rendersRoot, { withFileTypes: true });
  const indexed: Record<string, RenderArtifactInfo[]> = {};
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue;
    const match = TOPIC_DIR_RE.exec(entry.name);
    if (!match) continue;
    try {
      const safeCode = assertSafeTopicCode(match[1]);
      const artifacts = listTopicArtifacts(safeCode, dataDir);
      if (artifacts.length > 0) {
        indexed[safeCode] = artifacts;
      }
    } catch {
      // Ignore directories that do not conform to the confined topic-code pattern.
    }
  }
  return indexed;
}

/**
 * Deletes the confined render artifact directory for a single topic code, if present.
 */
export function deleteTopicArtifacts(topicCode: string, dataDir?: string): { removedFiles: number } {
  const safeCode = assertSafeTopicCode(topicCode);
  const rendersRoot = getRendersRootDir(dataDir);
  const topicDir = resolveConfinedPath(rendersRoot, `topic_${safeCode}`);
  if (!fs.existsSync(topicDir)) {
    return { removedFiles: 0 };
  }
  const entries = fs.readdirSync(topicDir, { withFileTypes: true });
  const removedFiles = entries.filter((entry) => entry.isFile()).length;
  fs.rmSync(topicDir, { recursive: true, force: true });
  return { removedFiles };
}
