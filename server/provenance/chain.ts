/**
 * The approval chain, stale-narration check and storyboard gate (D-13..D-15, PROV-01..03).
 *
 * Nothing here is stored: validity is computed by comparing the revision an approval was granted against with the
 * revision the artifact has now. Only the storyboard is approved; the voiceover and the master are judged by whether they
 * still match the storyboard.
 *
 * Adopted legacy voiceovers: their fingerprint was built from default provider settings, because legacy runs never
 * recorded the model or ElevenLabs voice id. Staleness therefore never looks at the fingerprint. It is driven only
 * by the per-scene narration baseline stored on the version (details.sceneNarration), so a legacy voiceover is stale
 * exactly when narration text changed after it was made.
 */
import type { ProductionRun, StoryboardScene } from '../../src/types/pipeline';
import type { ApprovalNode, NarrationStatus, TopicProvenance } from '../../src/types/provenance';
import type { Principal } from '../auth/context';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import { getProductionSettings } from '../adminSettings';
import type { RenderEngine } from '../masterEncoder';
import { geminiTtsModel } from '../pipelineService';
import { adoptTopicIfNeeded } from './adoption';
import { latestApprovals, latestClaimsDecision, type ApprovalRecord } from './approvals';
import { claimsCheckView } from './claims';
import { visualsFor, visualsStatus, type Visuals } from './visuals';
import { activeVersion, isUploadedVersion, listVersions, toVersionView, type ArtifactVersionRecord } from './artifacts';
import {
  changedNarrationScenes, masterBuild, masterInputRevision, runRevisions, voiceoverFingerprint,
  type MasterInputs, type SceneNarrationHash, type VoiceoverSettings,
} from './revisions';

const CAPTION_PROVIDERS = ['studio', 'deepgram', 'elevenlabs'] as const;
type CaptionProvider = (typeof CAPTION_PROVIDERS)[number];
const MAX_VERSIONS = 50;

/** One derivation shared by the TTS handler and the render handler. */
export function currentVoiceoverSettings(run: ProductionRun): VoiceoverSettings {
  let provider: VoiceoverSettings['provider'] = 'studio';
  let elevenLabsVoiceId: string | null = null;
  try {
    const settings = getProductionSettings();
    provider = settings.routing.voiceover;
    elevenLabsVoiceId = provider === 'elevenlabs' ? settings.elevenLabsVoiceId : null;
  } catch {
    // Admin settings not loaded (tests, early boot): fall back to the local synthesiser.
  }
  let model: string | null = null;
  if (provider === 'gemini') {
    try { model = geminiTtsModel(); } catch { model = null; }
  }
  return {
    provider,
    voice: run.stage4?.audioDirection?.voiceName ?? 'Kore',
    style: run.stage4?.audioDirection?.voicePersona ?? '',
    model,
    elevenLabsVoiceId,
  };
}

/**
 * Without a voiceover version the master synthesizes narration with the routed provider, so that provider (the one a
 * render will actually use, or the one a queued render froze) is the input, never the provider of the previous master:
 * otherwise a fresh master is out of date as soon as Admin routing differs from the last render (P2 WR-04).
 *
 * `masterDetails` are the details of the master being judged, or null for a render about to run. `engine` is the renderer
 * of a render about to run; an existing master's own details name the one that made it.
 */
export function currentMasterInputs(
  run: ProductionRun, title: string, voiceover: ArtifactVersionRecord | null, captionProvider: CaptionProvider,
  localProvider: VoiceoverSettings['provider'] = currentVoiceoverSettings(run).provider, picture: Visuals | null = null,
  masterDetails: Record<string, unknown> | null = null, engine?: RenderEngine,
): MasterInputs {
  const revs = runRevisions(run, title);
  if (!revs) throw new Error('This topic has no storyboard yet.');
  if (picture?.mode === 'clips') {
    // The clips carry the narration, so neither a voiceover take nor the voice routing is an input.
    return {
      storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, narration: revs.narration,
      voiceover: { clips: true }, captionProvider, clips: picture.clips.usable.map((c) => [c.sceneNumber, c.version.id]),
    };
  }
  return {
    storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, narration: revs.narration,
    voiceover: voiceover ? { versionId: voiceover.id, fingerprint: voiceover.fingerprint ?? '' } : { local: { provider: localProvider } },
    captionProvider,
    ...(picture?.mode === 'video' && picture.video.selected ? { video: picture.video.selected.id } : {}),
    ...masterBuild({ voiceoverDetails: voiceover?.details ?? null, masterDetails, engine }),
  };
}

function baselineOf(details: Record<string, unknown>): SceneNarrationHash[] | null {
  const raw = details.sceneNarration;
  if (!Array.isArray(raw)) return null;
  const out: SceneNarrationHash[] = [];
  for (const entry of raw) {
    const e = entry as { sceneNumber?: unknown; hash?: unknown };
    if (typeof e?.sceneNumber !== 'number' || typeof e.hash !== 'string') return null;
    out.push({ sceneNumber: e.sceneNumber, hash: e.hash });
  }
  return out;
}

export function narrationCheck(run: ProductionRun, voiceover: ArtifactVersionRecord | null): NarrationStatus {
  if (!voiceover) return { activeVoiceoverVersionId: null, current: true, changedScenes: [], legacy: false };
  const scenes: StoryboardScene[] = run.stage3?.scenes ?? [];
  const baseline = baselineOf(voiceover.details);
  let changed: number[];
  if (baseline) changed = changedNarrationScenes(baseline, scenes);
  // No baseline: an adopted file cannot be judged, so it is not flagged; a new take without one is unverifiable.
  else changed = voiceover.legacy ? [] : scenes.map((s) => s.sceneNumber).sort((a, b) => a - b);
  return { activeVoiceoverVersionId: voiceover.id, current: changed.length === 0, changedScenes: changed, legacy: voiceover.legacy };
}

/**
 * The take a render and the staleness check should use. When the editor skipped the voiceover, an out-of-date take is
 * ignored instead of blocking the render. A take that still matches is kept, so skipping never pays for narration twice.
 */
export function usableVoiceover(run: ProductionRun, voiceover: ArtifactVersionRecord | null): ArtifactVersionRecord | null {
  if (!voiceover || run.stage4?.voiceoverSkipped !== true) return voiceover;
  return narrationCheck(run, voiceover).current ? voiceover : null;
}

function captionProviderOf(master: ArtifactVersionRecord | null, run: ProductionRun): CaptionProvider {
  const fromMaster = master?.details.captionProvider;
  if (typeof fromMaster === 'string' && (CAPTION_PROVIDERS as readonly string[]).includes(fromMaster)) return fromMaster as CaptionProvider;
  return run.stage4?.masterRender?.captionProvider ?? 'studio';
}

interface Loaded { topicId: number; topicCode: string; title: string; run: ProductionRun }

async function loadTopic(sql: Sql, topicId: number): Promise<Loaded | null> {
  const topic = await readItem(sql, 'topic', topicId);
  const run = await readItem(sql, 'run', topicId);
  if (!topic?.value || topic.deleted || !run?.value || run.deleted) return null;
  const t = topic.value as { topicCode: string; title: string };
  return { topicId, topicCode: t.topicCode, title: t.title, run: run.value as ProductionRun };
}

/**
 * The storyboard stands only on a ledger row for the current revision that names its approver, or on a migrated row
 * written by the one-time legacy adoption (P2 CR-01). The workspace's `verificationStatus` alone never approves: any
 * editor can write that field, so a run with no row is not approved, whatever it says.
 */
function storyboardGate(run: ProductionRun, row: ApprovalRecord | null, current: string | null): { approved: boolean; legacy: boolean } {
  if (!row || current === null) return { approved: false, legacy: false };
  const migrated = row.source === 'migrated';
  const attributed = migrated || row.approvedBy !== null;
  return { approved: attributed && row.revision === current && run.stage3?.verificationStatus === 'approved', legacy: migrated };
}

export async function isStoryboardApproved(sql: Sql, topicId: number, run: ProductionRun): Promise<boolean> {
  const scenes = run.stage3?.scenes;
  if (!scenes || scenes.length === 0) return false;
  const revs = runRevisions(run, '');
  const rows = await latestApprovals(sql, topicId);
  return storyboardGate(run, rows.storyboard, revs?.storyboardApproval ?? null).approved;
}

export async function computeProvenance(sql: Sql, topicId: number, opts: { dataDir?: string; viewer?: Principal | null } = {}): Promise<TopicProvenance | null> {
  const loaded = await loadTopic(sql, topicId);
  if (!loaded) return null;
  // Adopts legacy media only; approvals are never minted here (P2 CR-01).
  await adoptTopicIfNeeded(sql, topicId, { dataDir: opts.dataDir });
  const { run, title, topicCode } = loaded;
  const scenes = run.stage3?.scenes ?? [];
  const revs = scenes.length > 0 ? runRevisions(run, title) : null;
  const [approvals, claimsDecision, voiceover, master, listed, picture] = await Promise.all([
    latestApprovals(sql, topicId),
    latestClaimsDecision(sql, topicId),
    activeVersion(sql, topicCode, 'voiceover'),
    activeVersion(sql, topicCode, 'master'),
    listVersions(sql, topicCode, { limit: 200 }),
    visualsFor(sql, topicCode, run),
  ]);
  const usesClips = picture.mode === 'clips';
  const renderVoiceover = usesClips ? null : usableVoiceover(run, voiceover);
  const narration = narrationCheck(run, renderVoiceover);

  const uploaded = master !== null && isUploadedVersion(master);
  let masterCurrent: boolean | null = null;
  if (master) {
    // An upload was not built from the storyboard, so "current" means it is the active file (as in publishGate).
    if (uploaded) masterCurrent = true;
    else if (!revs || !master.inputRevision) masterCurrent = false;
    else {
      const inputs = currentMasterInputs(run, title, renderVoiceover, captionProviderOf(master, run), undefined, picture, master.details);
      masterCurrent = master.inputRevision === masterInputRevision(inputs);
    }
  }

  const row = approvals.storyboard;
  const current = revs?.storyboardApproval ?? null;
  const storyboard: ApprovalNode = {
    stage: 'storyboard',
    state: storyboardGate(run, row, current).approved ? 'approved' : row ? 'needs_reapproval' : 'not_approved',
    currentRevision: current,
    approvedRevision: row?.revision ?? null,
    approvedBy: row ? { userId: row.approvedBy, label: row.approvedByLabel } : null,
    approvedAt: row ? row.approvedAt.toISOString() : null,
    legacy: row?.source === 'migrated',
    canApprove: revs !== null,
    blockedReason: revs ? null : 'Generate a storyboard first.',
  };

  return {
    topicId, topicCode, chain: [storyboard],
    versions: listed.filter((v) => v.kind === 'master' || v.kind === 'voiceover' || v.kind === 'clip' || v.kind === 'video').slice(0, MAX_VERSIONS).map(toVersionView),
    narration, masterCurrent, visuals: visualsStatus(picture),
    claims: claimsCheckView(run, claimsDecision),
    revisions: revs
      ? {
          storyboard: revs.storyboard, storyboardApproval: revs.storyboardApproval, narration: revs.narration,
          captions: revs.captions, visuals: revs.visuals, voiceoverFingerprint: voiceoverFingerprint(scenes, currentVoiceoverSettings(run)),
        }
      : null,
  };
}
