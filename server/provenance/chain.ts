/**
 * The approval chain, stale-narration check and storyboard gate (D-13..D-15, PROV-01..03).
 *
 * Nothing here is stored: validity is computed by comparing the revision an approval was granted against with the
 * revision the artifact has now, so editing narration resets the voiceover and master approvals only (selective).
 *
 * Adopted legacy voiceovers: their fingerprint was built from default provider settings, because legacy runs never
 * recorded the model or ElevenLabs voice id. Staleness therefore never looks at the fingerprint. It is driven only
 * by the per-scene narration baseline stored on the version (details.sceneNarration), so a legacy voiceover is stale
 * exactly when narration text changed after it was made.
 */
import type { ClaimPart } from '../../src/types/claims';
import type { ProductionRun, StoryboardScene } from '../../src/types/pipeline';
import {
  APPROVAL_DISPLAY_ORDER, STAGE_UPSTREAM, type ApprovalNode, type ApprovalStage, type NarrationStatus, type ReapprovalReason, type TopicProvenance,
} from '../../src/types/provenance';
import type { Principal } from '../auth/context';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import { getProductionSettings } from '../adminSettings';
import { geminiTtsModel } from '../pipelineService';
import { adoptTopicIfNeeded } from './adoption';
import { latestApprovals, type ApprovalRecord } from './approvals';
import { claimsApprovalCurrent, evaluateClaims } from './claims';
import { visualsFor, visualsStatus, type Visuals } from './visuals';
import { activeVersion, isUploadedVersion, listVersions, toVersionView, type ArtifactVersionRecord } from './artifacts';
import {
  changedNarrationScenes, masterInputRevision, REVISION_RE, narrationRevision, runRevisions, sha256Canonical, voiceoverFingerprint,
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

export function voiceoverApprovalRevision(voiceover: ArtifactVersionRecord, run: ProductionRun): string {
  return sha256Canonical({ v: 'voiceover-approval-1', versionId: voiceover.id, narration: narrationRevision(run.stage3?.scenes ?? []) });
}

export function masterApprovalRevision(master: ArtifactVersionRecord): string {
  return sha256Canonical({ v: 'master-approval-1', versionId: master.id, inputRevision: master.inputRevision });
}

/**
 * Without a voiceover version the master synthesizes narration with the routed provider, so that provider (the one a
 * render will actually use, or the one a queued render froze) is the input, never the provider of the previous master:
 * otherwise a fresh master is out of date as soon as Admin routing differs from the last render (P2 WR-04).
 */
export function currentMasterInputs(
  run: ProductionRun, title: string, voiceover: ArtifactVersionRecord | null, captionProvider: CaptionProvider,
  localProvider: VoiceoverSettings['provider'] = currentVoiceoverSettings(run).provider, picture: Visuals | null = null,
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

const CLAIM_PART_ORDER: readonly ClaimPart[] = ['research', 'script', 'labels', 'package'];

/** The part hashes recorded on a claims approval row; anything malformed is treated as missing. */
function claimPartsOf(details: Record<string, unknown>): Record<ClaimPart, string> | null {
  const raw = details.parts;
  if (!raw || typeof raw !== 'object') return null;
  const out = {} as Record<ClaimPart, string>;
  for (const part of CLAIM_PART_ORDER) {
    const v = (raw as Record<string, unknown>)[part];
    if (typeof v !== 'string' || !REVISION_RE.test(v)) return null;
    out[part] = v;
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
  const [approvals, voiceover, master, listed, picture] = await Promise.all([
    latestApprovals(sql, topicId),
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
      const inputs = currentMasterInputs(run, title, renderVoiceover, captionProviderOf(master, run), undefined, picture);
      masterCurrent = master.inputRevision === masterInputRevision(inputs);
    }
  }

  const claims = evaluateClaims(run);
  const sbCurrent = revs?.storyboardApproval ?? null;
  const voCurrent = voiceover ? voiceoverApprovalRevision(voiceover, run) : null;
  const maCurrent = master ? masterApprovalRevision(master) : null;
  const currents: Record<ApprovalStage, string | null> = { storyboard: sbCurrent, voiceover: voCurrent, master: maCurrent, claims: claims.revision };

  const sb = storyboardGate(run, approvals.storyboard, sbCurrent);
  // An approval only stands while everything upstream of it stands too (chain order, D-13).
  const voMatch = voCurrent !== null && approvals.voiceover?.revision === voCurrent;
  const maMatch = maCurrent !== null && approvals.master?.revision === maCurrent && masterCurrent === true;
  const voApproved = sb.approved && voMatch;
  // An uploaded video brings its own audio; otherwise the editor may choose to go without a separate take.
  const voSkipped = !voApproved && (uploaded || usesClips || run.stage4?.voiceoverSkipped === true);
  const approvedNow: Record<ApprovalStage, boolean> = {
    storyboard: sb.approved,
    voiceover: voApproved,
    master: sb.approved && (voApproved || voSkipped) && maMatch,
    // Claims sign-off is independent of every other stage (D-16). Flags are not in the revision, so a flag that opens
    // after sign-off (a critic re-run over unchanged text, a wider lint list) un-currents it until resolved (WR-03, D-08).
    claims: claimsApprovalCurrent(claims, approvals.claims),
  };

  const pictureReplaced = (master?.details.videoVersionId ?? null) !== (picture.mode === 'video' ? picture.video.selected?.id ?? null : null);

  const reasonsFor = (stage: ApprovalStage): ReapprovalReason[] => {
    const row = approvals[stage];
    if (!row) return [];
    if (stage === 'storyboard') return [{ kind: 'storyboard_changed' }];
    if (stage === 'voiceover') {
      const out: ReapprovalReason[] = [];
      if (row.details.versionId !== voiceover?.id) out.push({ kind: 'voiceover_replaced' });
      const before = baselineOf(row.details) ?? (voiceover ? baselineOf(voiceover.details) : null);
      const changed = before ? changedNarrationScenes(before, scenes) : [];
      if (changed.length > 0) out.push({ kind: 'narration_changed', scenes: changed });
      return out;
    }
    if (stage === 'claims') {
      const before = claimPartsOf(row.details);
      const changed = before ? CLAIM_PART_ORDER.filter((part) => before[part] !== claims.parts[part]) : [];
      return [{ kind: 'claims_changed', parts: changed }];
    }
    const out: ReapprovalReason[] = [];
    if (row.details.versionId !== master?.id) return [{ kind: 'master_replaced' }];
    if (masterCurrent === false && master && revs) {
      if (master.captionRevision !== revs.captions) out.push({ kind: 'captions_changed' });
      if (master.visualRevision !== revs.visuals || pictureReplaced) out.push({ kind: 'visuals_changed' });
      // Another picture alone says nothing about the narration, so it is only named when scenes really differ.
      if (master.voiceoverRevision !== revs.narration && !(pictureReplaced && narration.changedScenes.length === 0)) out.push({ kind: 'narration_changed', scenes: narration.changedScenes });
      // The full storyboard revision also moves on caption/visual/narration edits, so it is only a reason of last resort.
      if (out.length === 0 && master.storyboardRevision !== revs.storyboard) out.push({ kind: 'storyboard_changed' });
      if (out.length === 0) out.push({ kind: usesClips || master.details.narration === 'generated-clips' ? 'visuals_changed' : 'voiceover_replaced' });
    }
    return out;
  };

  const chain: ApprovalNode[] = APPROVAL_DISPLAY_ORDER.map((stage) => {
    const row = approvals[stage];
    const upstream = STAGE_UPSTREAM[stage];
    const blocker = upstream.find((s) => !approvedNow[s] && !(s === 'voiceover' && voSkipped)) ?? null;
    let state: ApprovalNode['state'];
    if (approvedNow[stage]) state = 'approved';
    else if (stage === 'voiceover' && voSkipped) state = 'skipped';
    else if (blocker) state = 'waiting';
    else if (row) state = 'needs_reapproval';
    else state = 'not_approved';

    let blockedReason: string | null = null;
    if (stage === 'storyboard') {
      if (!revs) blockedReason = 'Generate a storyboard first.';
    } else if (stage === 'voiceover') {
      if (!voiceover) blockedReason = 'Generate a voiceover first.';
      else if (!approvedNow.storyboard) blockedReason = 'Approve the storyboard first.';
      // Judged on the real take: skipping hides a stale take from renders but must never let it be approved.
      else if (!narrationCheck(run, voiceover).current) blockedReason = 'Regenerate the voiceover first.';
    } else if (stage === 'claims') {
      if (!claims.hasContent) blockedReason = 'Write the script and run research first.';
      else if (claims.openFlagCount > 0) blockedReason = `Resolve ${claims.openFlagCount} claim flag(s) before signing off.`;
    } else if (voSkipped && !approvedNow.storyboard) blockedReason = 'Approve the storyboard first.';
    else if (!approvedNow.voiceover && !voSkipped) blockedReason = 'Approve the voiceover first.';
    else if (!master || masterCurrent !== true || master.details.passedAllHardChecks === false) blockedReason = 'Render a current master first.';

    return {
      stage, state, currentRevision: currents[stage], approvedRevision: row?.revision ?? null,
      approvedBy: row ? { userId: row.approvedBy, label: row.approvedByLabel } : null,
      approvedAt: row ? row.approvedAt.toISOString() : null,
      legacy: row?.source === 'migrated',
      reasons: state === 'needs_reapproval' ? reasonsFor(stage) : [],
      waitingOn: state === 'waiting' ? blocker : null,
      canApprove: blockedReason === null,
      blockedReason,
    };
  });

  return {
    topicId, topicCode, chain,
    versions: listed.filter((v) => v.kind === 'master' || v.kind === 'voiceover' || v.kind === 'clip' || v.kind === 'video').slice(0, MAX_VERSIONS).map(toVersionView),
    narration, masterCurrent, visuals: visualsStatus(picture),
    revisions: revs
      ? {
          storyboard: revs.storyboard, storyboardApproval: revs.storyboardApproval, narration: revs.narration,
          captions: revs.captions, visuals: revs.visuals, voiceoverFingerprint: voiceoverFingerprint(scenes, currentVoiceoverSettings(run)),
        }
      : null,
  };
}
