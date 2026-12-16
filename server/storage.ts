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
    throw new Error(`Invalid topic code "${cleaned}". Expected alphanumeric, dash, or underscore.`);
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

export function getWorkspaceFilePath(dataDir?: string): string {
  const base = getDataDir(dataDir);
  ensureDirSync(base);
  return resolveConfinedPath(base, 'workspace.json');
}

export function getRendersRootDir(dataDir?: string): string {
  const base = getDataDir(dataDir);
  const rendersDir = resolveConfinedPath(base, 'renders');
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

export function loadWorkspaceFromDisk(dataDir?: string): PipelineWorkspaceState {
  const filePath = getWorkspaceFilePath(dataDir);
  if (!fs.existsSync(filePath)) {
    const seed = createSeedWorkspace();
    saveWorkspaceToDisk(seed, dataDir);
    return seed;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PipelineWorkspaceState>;
    if (!Array.isArray(parsed.topics) || parsed.topics.length === 0) {
      return createSeedWorkspace();
    }
    return {
      ...createSeedWorkspace(),
      ...parsed,
    };
  } catch {
    return createSeedWorkspace();
  }
}

export function getWorkspaceRevision(workspace: PipelineWorkspaceState): string {
  return '"' + createHash('sha256').update(JSON.stringify(workspace)).digest('hex') + '"';
}

export function saveWorkspaceToDisk(
  workspace: PipelineWorkspaceState,
  dataDir?: string,
  expectedRevision?: string,
): PipelineWorkspaceState {
  const filePath = getWorkspaceFilePath(dataDir);
  if (expectedRevision && getWorkspaceRevision(loadWorkspaceFromDisk(dataDir)) !== expectedRevision) {
    throw Object.assign(new Error('The workspace changed on the server. Reload the latest workspace before saving.'), {
      statusCode: 412,
    });
  }
  // Strip inline base64 audio payloads from workspace JSON so the state file stays compact;
  // binary WAV/MP4 files are stored directly under data/renders/topic_<code)/.
  const sanitizedRuns: Record<number, ProductionRun> = {};
  for (const [key, run] of Object.entries(workspace.runs ?? {})) {
    sanitizedRuns[Number(key)] = run.stage4?.ttsAudioBase64
      ? {
          ...run,
          stage4: {
            ...run.stage4,
            ttsAudioBase64: undefined,
          },
        }
      : run;
  }

  const normalized: PipelineWorkspaceState = {
    ...workspace,
    runs: sanitizedRuns,
  };

  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(normalized, null, 2), 'utf-8');
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
  return normalized;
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
    .filter((e) => e.isFile() && SAFE_FILENAME_RE.test(e.name))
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
