import { z } from 'zod';
import { PICTURE_KINDS, type PipelineWorkspaceState } from '../types/pipeline';
import { SECTION_NAMES, type ItemId, type ItemKind } from '../types/storage';

/*
 * Shape check for workspace writes from the studio. Fields the server, renderer and MCP tools read are typed and
 * bounded. Fields filled from model output (critic categories, template IDs) stay bounded strings rather than
 * enums, because the model can return values outside the TypeScript unions and the renderer already falls back.
 * Unknown top-level keys are dropped, so a browser holding an older workspace can still save; nested objects keep
 * unmodeled keys so newer render metadata is not silently dropped.
 */

const SHORT = 200;
const TEXT = 4_000;
const LONG = 20_000;

const id = z.number().int().nonnegative().max(1_000_000);
const shortText = z.string().max(SHORT);
const text = z.string().max(TEXT);
const timestamp = z.string().max(64);
const seconds = z.number().finite().min(0).max(3_600);
const count = z.number().finite().min(0);

const httpUrl = z.string().min(1).max(2_048).refine((raw) => {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}, 'must be an http(s) link');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const citationSchema = z.looseObject({
  url: httpUrl,
  title: z.string().min(1).max(200),
  date: isoDate,
  dateKind: z.enum(['published', 'accessed']),
  origin: z.enum(['grounding', 'editor']),
  addedByLabel: z.string().max(120).optional(),
  resolvedFrom: httpUrl.optional(),
});

const claimFlag = z.looseObject({
  key: z.string().regex(/^[a-f0-9]{16}$/),
  source: z.enum(['lint', 'critic', 'package']),
  location: z.looseObject({ kind: shortText, ref: shortText }),
  quote: z.string().min(1).max(200),
  issue: z.string().max(400),
  suggestion: z.string().max(400).optional(),
});

const captionWord = z.looseObject({ text: z.string().max(64), start: seconds, end: seconds });
const captionTimings = z.looseObject({
  basis: z.string().regex(/^[a-f0-9]{64}$/),
  baselineSource: z.enum(['flite', 'provider', 'estimated']),
  provider: z.enum(['deepgram', 'elevenlabs']).optional(),
  baseline: z.array(captionWord).max(2_000).optional(),
  edited: z.looseObject({
    basis: z.string().regex(/^[a-f0-9]{64}$/),
    words: z.array(captionWord).max(2_000),
    by: z.string().max(120),
    at: timestamp,
  }).optional(),
});

/** Schema cap on claimAcknowledgements per run; the server prunes to live flags so it is never reached in practice (WR-06). */
export const MAX_CLAIM_ACKNOWLEDGEMENTS = 100;

const claimAck = z.looseObject({
  reason: z.string().min(10).max(300),
  quote: z.string().max(200),
  locationLabel: z.string().max(120),
  byUserId: z.string().max(120),
  byLabel: z.string().max(120),
  at: timestamp,
});

export const topicSchema = z.looseObject({
  id,
  topicCode: z.string().regex(/^\d{3,6}$/, 'topicCode must be at least three digits'),
  pillarId: id,
  title: z.string().min(1).max(SHORT),
  learningPearl: text,
  status: z.enum(['queued', 'scripting', 'storyboard', 'producing', 'published']),
  priority: z.number().finite(),
  isSampleRun: z.boolean().optional(),
  bumpedReason: text.optional(),
  archived: z.boolean().optional(),
  archivedAt: timestamp.optional(),
});

export const pillarSchema = z.looseObject({
  id,
  code: z.string().min(1).max(SHORT),
  name: z.string().min(1).max(SHORT),
  topicRange: shortText,
  weight: z.number().finite().min(0).max(100),
  archived: z.boolean().optional(),
  archivedAt: timestamp.optional(),
});

const scriptBeat = z.looseObject({
  id: shortText,
  startSec: seconds,
  endSec: seconds,
  beatLabel: shortText,
  voiceover: text,
  onScreenHeadline: shortText.optional(),
  isProofShot: z.boolean().optional(),
  opensLoop: z.boolean().optional(),
  closesLoop: z.boolean().optional(),
});

const stage2 = z.looseObject({
  format: z.enum(['crosspost-65s', 'rapid-30s']),
  generatedAt: timestamp,
  topicKeyword: shortText,
  payoffStatement: text,
  sendTriggerLine: text,
  selectedHookId: z.enum(['a', 'b', 'c']),
  hookVariants: z.array(z.looseObject({
    id: z.enum(['a', 'b', 'c']), label: shortText, mechanic: text, line: text, visualCue: text,
  })).max(10),
  grounding: z.looseObject({
    status: z.enum(['grounded', 'no_sources', 'not_available']),
    provider: shortText,
    queriedAt: timestamp,
    sources: z.array(z.looseObject({ url: httpUrl, title: z.string().max(200) })).max(40),
  }).optional(),
  researchStats: z.array(z.looseObject({
    value: shortText, label: text, citations: z.array(citationSchema).max(10).optional(),
  })).max(20),
  researchBullets: z.array(text).max(20),
  learningPearls: z.array(z.looseObject({ kind: shortText, text })).max(20),
  beats: z.array(scriptBeat).max(40),
  targetWpm: z.number().finite().min(0).max(1_000),
});

const scene = z.looseObject({
  pictorial: z.boolean().optional(),
  motionVersion: z.number().int().nonnegative().optional(),
  motionDirection: z.string().max(1000).optional(),
  comicEffect: z.string().max(10).optional(),
  panel: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), model: shortText, elapsedMs: z.number().nonnegative() }).optional(),
  locked: z.boolean().optional(),
  camera: z.enum(['push','pull','still']).optional(),
  sceneNumber: z.number().int().min(0).max(1_000),
  startSec: seconds,
  endSec: seconds,
  voiceover: z.string().max(650),
  visualAction: text,
  kineticText: z.string().max(160),
  audioSfx: text,
  visualTemplate: shortText,
  hasFace: z.boolean(),
  highlightWords: z.array(shortText).max(50),
  assetPrompt: text,
  graphicLabels: z.record(z.string().max(32), z.string().max(SHORT)).optional(),
  revisionNote: text.optional(),
});

const stage3 = z.looseObject({
  generatedAt: timestamp,
  verificationStatus: z.enum(['draft', 'revision_requested', 'approved']),
  scenes: z.array(scene).max(32),
  criticFlags: z.array(z.looseObject({
    id: shortText,
    category: shortText,
    sceneNumber: z.number().int().min(0).max(1_000),
    issue: text,
    refinement: text,
    resolved: z.boolean(),
  })).max(50),
  claimFlags: z.array(claimFlag).max(50).optional(),
  characters: text.optional(),
});

const stage4 = z.looseObject({
  audioDirection: z.looseObject({}),
  ttsAudioBase64: z.string().optional(),
  ttsMimeType: shortText.optional(),
  visualSource: z.enum(['clips', 'studio']).optional(),
  useSceneClips: z.boolean().optional(),
  videoSyncAccepted: z.looseObject({ videoVersionId: z.number().int().positive(), voiceoverVersionId: z.number().int().positive() }).optional(),
  // An unknown kind is dropped, not refused: a workspace from a newer studio still opens, without the choice.
  pictureKind: z.enum(PICTURE_KINDS).optional().catch(undefined),
  presenterImage: z.looseObject({
    versionId: z.number().int().positive(),
    filename: z.string().regex(/^[A-Za-z0-9._-]{1,140}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    width: z.number().int().positive().max(100_000),
    height: z.number().int().positive().max(100_000),
  }).optional(),
  videoStyle: z.looseObject({ id: shortText, name: shortText, prompt: text }).optional(),
  ttsGeneratedAt: timestamp.optional(),
  ttsProvider: z.enum(['studio', 'gemini', 'elevenlabs']).optional(),
  ttsFilename: z.string().regex(/^[A-Za-z0-9._-]{1,140}$/).optional(),
  ttsVersionId: z.number().int().positive().optional(),
  ttsFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  voiceoverSkipped: z.boolean().optional(),
  youtubeUnlistedVerified: z.boolean(),
  exportedVideoUrl: z.string().max(2_048).optional(),
  masterRender: z.looseObject({ filename: shortText, downloadUrl: z.string().max(2_048) }).optional(),
  captionTimings: captionTimings.optional(),
  manifest: z.looseObject({}),
});

const telemetryRow = z.looseObject({
  platform: shortText,
  views48h: count,
  holdRate3sPct: count.nullable(),
  passRate5sPct: count.nullable(),
  avgViewedPct: count.nullable(),
  saves: count.nullable(),
  shares: count.nullable(),
  likes: count,
  topCommentTheme: text,
  simulated: z.boolean().optional(),
  manualFields: z.array(shortText).max(10).optional(),
  sourceReceiptId: shortText.optional(),
  countsCollectedAt: timestamp.optional(),
  retentionCollectedAt: timestamp.optional(),
});

const stage5 = z.looseObject({
  generatedAt: timestamp,
  publishedAt: timestamp.optional(),
  package: z.looseObject({}),
  telemetry: z.array(telemetryRow).max(50),
  feedbackActions: z.array(z.looseObject({
    id: shortText,
    title: text,
    applied: z.boolean(),
    bumpTopicIds: z.array(id).max(100).optional(),
  })).max(50),
  receipts: z.array(z.looseObject({
    id: shortText,
    platform: shortText,
    platformId: z.enum(['youtube', 'tiktok', 'instagram', 'facebook']),
    externalPostId: shortText,
    status: z.enum(['unlisted_checking', 'private', 'draft', 'published', 'failed']),
    url: z.string().max(2_048).optional(),
    message: text.optional(),
    publishedAt: timestamp,
  })).max(100).optional(),
  claimFlags: z.array(claimFlag).max(50).optional(),
});

export const runSchema = z.looseObject({
  topicId: id,
  format: z.enum(['crosspost-65s', 'rapid-30s']),
  updatedAt: timestamp,
  origin: z.enum(['pipeline', 'external']).optional(),
  externalSourceTool: shortText.optional(),
  externalNotes: text.optional(),
  videoStyle: z.looseObject({ id: shortText, name: shortText, prompt: text }).optional(),
  stage2: stage2.optional(),
  stage3: stage3.optional(),
  stage4: stage4.optional(),
  stage5: stage5.optional(),
  claimAcknowledgements: z.record(z.string().regex(/^[a-f0-9]{16}$/), claimAck)
    .refine((acks) => Object.keys(acks).length <= MAX_CLAIM_ACKNOWLEDGEMENTS, 'too many acknowledgements').optional(),
});

export const sectionSchemas = {
  learnedHooks: z.array(z.looseObject({
    id: shortText, formula: text, bestPillars: shortText, sourceTopicId: id, winMetric: text,
  })).max(500),
  learnedTemplates: z.array(z.looseObject({
    id: shortText, name: shortText, description: text, sourceTopicId: id,
  })).max(500),
  banList: z.array(shortText).max(500),
  abHypotheses: z.array(z.looseObject({
    id: shortText, tag: shortText, hypothesis: text, metric: text,
    status: z.enum(['testing', 'validated', 'rejected', 'queued']), notes: z.string().max(LONG),
  })).max(500),
  monetization: z.looseObject({}),
};

export const workspaceSchema = z.object({
  topics: z.array(topicSchema).min(1).max(5_000),
  pillars: z.array(pillarSchema).min(1).max(100),
  runs: z.record(z.string().regex(/^\d{1,7}$/, 'run keys must be topic IDs'), runSchema),
  activeTopicId: id,
  activeStage: z.union([z.literal('home'), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal('calendar'), z.literal('catalogue'), z.literal('analytics'), z.literal('playbook')]),
  ...sectionSchemas,
}).superRefine((workspace, context) => {
  const pillarIds = new Set<number>();
  for (const [index, item] of workspace.pillars.entries()) {
    if (pillarIds.has(item.id)) context.addIssue({ code: 'custom', path: ['pillars', index, 'id'], message: 'duplicate pillar id' });
    pillarIds.add(item.id);
  }
  const topicIds = new Set<number>();
  for (const [index, item] of workspace.topics.entries()) {
    if (topicIds.has(item.id)) context.addIssue({ code: 'custom', path: ['topics', index, 'id'], message: 'duplicate topic id' });
    topicIds.add(item.id);
  }
  for (const [key, value] of Object.entries(workspace.runs)) {
    if (value.topicId !== Number(key)) context.addIssue({ code: 'custom', path: ['runs', key, 'topicId'], message: 'must match its run key' });
  }
});

/** Returns the validated workspace, or a short list of problems written for the person saving. */
export function parseWorkspacePayload(payload: unknown):
  | { ok: true; workspace: PipelineWorkspaceState }
  | { ok: false; problems: string[] } {
  const result = workspaceSchema.safeParse(payload);
  if (result.success) return { ok: true, workspace: result.data as unknown as PipelineWorkspaceState };
  const problems = result.error.issues.slice(0, 5).map((issue) =>
    `${issue.path.length ? issue.path.join('.') : 'workspace'}: ${issue.message}`);
  return { ok: false, problems };
}

/** Validates one stored item (a topic, pillar, run or workspace section) and checks that its identity matches its key. */
export function parseItemValue(kind: ItemKind, itemId: ItemId, value: unknown):
  | { ok: true; value: unknown }
  | { ok: false; problems: string[] } {
  let schema: z.ZodType;
  if (kind === 'topic') schema = topicSchema;
  else if (kind === 'pillar') schema = pillarSchema;
  else if (kind === 'run') schema = runSchema;
  else {
    if (typeof itemId !== 'string' || !(SECTION_NAMES as readonly string[]).includes(itemId)) {
      return { ok: false, problems: ['section: unknown workspace section'] };
    }
    schema = sectionSchemas[itemId];
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    const problems = result.error.issues.slice(0, 5).map((issue) =>
      `${issue.path.length ? issue.path.join('.') : kind}: ${issue.message}`);
    return { ok: false, problems };
  }
  if (kind === 'topic' || kind === 'pillar') {
    if ((result.data as { id: number }).id !== itemId) return { ok: false, problems: ['id: must match the item being written'] };
  } else if (kind === 'run') {
    if ((result.data as { topicId: number }).topicId !== itemId) return { ok: false, problems: ['topicId: must match the run being written'] };
  }
  return { ok: true, value: result.data };
}
