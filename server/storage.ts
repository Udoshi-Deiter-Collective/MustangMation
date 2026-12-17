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

export const WORKSPACE_BACKUP_RE = /^workspace-(\d{4}-\d{2}-\d{2}T[0-9-]+Z)-(\d{4})\.json$/;

function workspaceUnreadableError(): Error {
  return Object.assign(
    new Error(
      'The workspace file could not be read and has not been modified. Restore a copy from the backups folder ' +
        'in the data directory, or move workspace.json aside to start again from the sample workspace.',
    ),
    { statusCode: 503 },
  );
}

/**
 * Returns the parsed workspace, or null when the file exists but is damaged. Never reseeds: replacing an
 * unreadable workspace with the sample would let the next autosave overwrite the operator's data.
 */
function readWorkspaceFile(filePath: string): Partial<PipelineWorkspaceState> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PipelineWorkspaceState> | null;
    return parsed && Array.isArray(parsed.topics) && parsed.topics.length > 0 ? parsed : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== 'ENOENT') {
      // Raw fs errors include the absolute data path; report the condition without it.
      throw Object.assign(new Error(`The workspace file could not be opened (${code}). Check data directory permissions.`), {
        statusCode: 503,
      });
    }
    return null;
  }
}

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
 * current shape. Mirrors loadWorkspaceFromDisk: the seed supplies defaults for absent sections and sample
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

export function loadWorkspaceFromDisk(dataDir?: string): PipelineWorkspaceState {
  const filePath = getWorkspaceFilePath(dataDir);
  if (!fs.existsSync(filePath)) {
    const seed = createSeedWorkspace();
    saveWorkspaceToDisk(seed, dataDir);
    return seed;
  }
  const parsed = readWorkspaceFile(filePath);
  if (!parsed) throw workspaceUnreadableError();
  const workspace = { ...createSeedWorkspace(), ...parsed };
  return { ...workspace, runs: backfillSampleGraphicLabels(workspace.runs ?? {}) };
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

function nonNegativeIntegerEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return process.env[name]?.trim() && Number.isInteger(value) && value >= 0 ? value : fallback;
}

/**
 * Copies the current workspace file into DATA_DIR/backups before it is replaced. Autosave can write every
 * few hundred milliseconds, so routine copies are throttled to keep the retained history meaningful; a
 * damaged file is always copied because it may hold the only record of the operator's work.
 */
function backupWorkspaceFile(filePath: string, dataDir?: string): void {
  if (!fs.existsSync(filePath)) return;
  const limit = nonNegativeIntegerEnv('WORKSPACE_BACKUP_LIMIT', 48);
  if (limit === 0) return;
  const intervalMs = nonNegativeIntegerEnv('WORKSPACE_BACKUP_INTERVAL_SECONDS', 300) * 1000;
  const backupDir = resolveConfinedPath(getDataDir(dataDir), 'backups');
  ensureDirSync(backupDir);
  const existing = fs.readdirSync(backupDir).filter((name) => WORKSPACE_BACKUP_RE.test(name)).sort();
  const newest = existing.at(-1);
  // mtimeMs carries sub-millisecond precision that Date.now() truncates, so a zero interval is checked explicitly.
  const recent = intervalMs > 0 && newest && Date.now() - fs.statSync(path.join(backupDir, newest)).mtimeMs < intervalMs;
  if (recent && readWorkspaceFile(filePath)) return;

  // Names must sort chronologically for pruning. Saves in the same millisecond (or after the clock steps
  // backwards) reuse the newest stamp with the next sequence number.
  const now = new Date().toISOString().replace(/[:.]/g, '-');
  const newestMatch = newest?.match(WORKSPACE_BACKUP_RE);
  const stamp = newestMatch && newestMatch[1] >= now ? newestMatch[1] : now;
  let sequence = newestMatch && newestMatch[1] === stamp ? Number(newestMatch[2]) + 1 : 0;
  let name = '';
  for (;; sequence++) {
    name = `workspace-${stamp}-${String(sequence).padStart(4, '0')}.json`;
    try {
      fs.copyFileSync(filePath, resolveConfinedPath(backupDir, name), fs.constants.COPYFILE_EXCL);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || sequence >= 9999) throw error;
    }
  }
  const retained = [...existing, name];
  for (const old of retained.slice(0, Math.max(0, retained.length - limit))) {
    fs.rmSync(resolveConfinedPath(backupDir, old), { force: true });
  }
}

export function getWorkspaceRevision(workspace: PipelineWorkspaceState): string {
  return '"' + createHash('sha256').update(JSON.stringify(workspace)).digest('hex') + '"';
}

/**
 * Saves a workspace sent by the studio. Unlike internal saves, the client must name the revision it edited
 * (If-Match), so a client that never read the workspace cannot overwrite it, and the body must match the schema.
 */
export function saveWorkspaceFromClient(payload: unknown, expectedRevision: string | undefined, dataDir?: string) {
  if (!expectedRevision) {
    throw Object.assign(new Error('Reload the workspace before saving: the request did not say which version it changes.'), {
      statusCode: 428,
    });
  }
  const parsed = parseWorkspacePayload(payload);
  if (!parsed.ok) {
    throw Object.assign(new Error(`The workspace was not saved because it is not valid. ${parsed.problems.join('; ')}`), {
      statusCode: 400,
    });
  }
  return saveWorkspaceToDisk(parsed.workspace, dataDir, expectedRevision);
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

  backupWorkspaceFile(filePath, dataDir);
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
