/**
 * Claims revision and server-side claim evaluation (EDIT-02/EDIT-03, D-06..D-08).
 *
 * The claims approval covers exactly the claim-bearing content (D-07): stats and citations, script and narration
 * text, on-screen labels and publish copy. Visuals, timing and asset prompts never move it, so a visual-only edit
 * does not stale a claims sign-off. Nothing is stored: the revision is recomputed from the run every time.
 */
import type { ClaimFlag, ProductionRun, PublishingPackage, StoryboardScene } from '../../src/types/pipeline';
import type { ClaimAcknowledgementRecord, ClaimFlagView, ClaimPart, ClaimsStatView } from '../../src/types/claims';
import { claimLocationLabel, lintRun, quotePresent, segmentText } from '../../src/utils/claimLint';
import { normaliseNarration, sha256Canonical } from './revisions';

// claims-2 (WR-02): the YouTube related-video line joined the publish copy. Bumping the tag makes every claims-1
// sign-off stale once, on purpose, so no approval silently covers copy it never hashed.
export const CLAIMS_REVISION_TAG = 'claims-2';

const byNumber = (scenes: readonly StoryboardScene[]): StoryboardScene[] => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

export function claimParts(run: ProductionRun, opts?: { postedPackage?: PublishingPackage }): Record<ClaimPart, string> {
  const s2 = run.stage2;
  const scenes = byNumber(run.stage3?.scenes ?? []);
  const pkg = opts?.postedPackage ?? run.stage5?.package;
  return {
    research: sha256Canonical({
      stats: (s2?.researchStats ?? []).map((s) => [s.value, s.label, (s.citations ?? []).map((c) => [c.url, c.title, c.date, c.dateKind])]),
      bullets: s2?.researchBullets ?? [],
      pearls: (s2?.learningPearls ?? []).map((p) => [p.kind, p.text]),
    }),
    script: sha256Canonical({
      payoff: s2?.payoffStatement ?? '',
      sendTrigger: s2?.sendTriggerLine ?? '',
      hooks: (s2?.hookVariants ?? []).map((h) => h.line ?? ''),
      beats: (s2?.beats ?? []).map((b) => [b.id, b.voiceover, b.onScreenHeadline ?? '']),
      scenes: scenes.map((s) => [s.sceneNumber, normaliseNarration(s.voiceover)]),
    }),
    labels: sha256Canonical({ scenes: scenes.map((s) => [s.sceneNumber, s.kineticText, s.graphicLabels ?? {}]) }),
    package: sha256Canonical({
      copy: [
        pkg?.tiktok?.caption ?? '', pkg?.tiktok?.pinnedComment ?? '', pkg?.youtubeShorts?.title ?? '',
        pkg?.youtubeShorts?.description ?? '', pkg?.instagramReels?.caption ?? '', pkg?.facebookReels?.caption ?? '',
        // Posted as "Related: <link>" in the YouTube description (publishers/youtube.ts).
        pkg?.youtubeShorts?.relatedVideoLink ?? '',
      ],
    }),
  };
}

export function claimsRevision(run: ProductionRun, opts?: { postedPackage?: PublishingPackage }): string {
  return sha256Canonical({ v: CLAIMS_REVISION_TAG, parts: claimParts(run, opts) });
}

export function claimsHaveContent(run: ProductionRun): boolean {
  const s2 = run.stage2;
  return Boolean(s2 && (s2.researchStats?.length || s2.beats?.length || s2.payoffStatement || s2.researchBullets?.length)) || Boolean(run.stage5?.package);
}

export interface ClaimsEvaluation {
  hasContent: boolean;
  revision: string | null;
  /** Always-computed revision of claim-bearing parts (used for skipped approvals even when hasContent is false). */
  contentRevision: string;
  parts: Record<ClaimPart, string>;
  stats: ClaimsStatView[];
  flags: ClaimFlagView[];
  openFlagCount: number;
  unsourcedCount: number;
}

export function evaluateClaims(run: ProductionRun): ClaimsEvaluation {
  const hasContent = claimsHaveContent(run);
  const merged = new Map<string, ClaimFlag>();
  for (const flag of lintRun(run)) merged.set(flag.key, flag);
  // Model flags win over lint for the same key, so the editor sees the model's explanation.
  for (const flag of [...(run.stage3?.claimFlags ?? []), ...(run.stage5?.claimFlags ?? [])]) merged.set(flag.key, flag);

  const flags: ClaimFlagView[] = [...merged.values()].map((flag) => {
    const ack = run.claimAcknowledgements?.[flag.key];
    let state: ClaimFlagView['state'];
    if (flag.source !== 'lint') {
      const text = segmentText(run, flag.location);
      state = text === null || !quotePresent(text, flag.quote) ? 'fixed' : ack ? 'acknowledged' : 'open';
    } else state = ack ? 'acknowledged' : 'open';
    return {
      key: flag.key, source: flag.source, location: flag.location, locationLabel: claimLocationLabel(flag.location),
      quote: flag.quote, issue: flag.issue, suggestion: flag.suggestion ?? null, state,
      acknowledgement: state === 'acknowledged' && ack
        ? { reason: ack.reason, byLabel: ack.byLabel, at: ack.at }
        : null,
    };
  });

  const stats: ClaimsStatView[] = (run.stage2?.researchStats ?? []).map((s, index) => {
    const citations = s.citations ?? [];
    return { index, value: s.value, label: s.label, citations, unsourced: citations.length === 0 };
  });
  const parts = claimParts(run);
  const contentRevision = claimsRevision(run);
  return {
    hasContent,
    revision: hasContent ? contentRevision : null,
    contentRevision,
    parts,
    stats,
    flags,
    openFlagCount: flags.filter((f) => f.state === 'open').length,
    unsourcedCount: stats.filter((s) => s.unsourced).length,
  };
}

/**
 * Whether a claims approval still stands (WR-03, D-08). The revision hashes content, not flags, so it is not enough on
 * its own: a critic re-run over unchanged text or a wider lint list can open new flags after sign-off. The approval is
 * current only while no flag is open and every acknowledged flag is in the approval's own record, so an
 * acknowledgement made after sign-off needs a fresh sign-off that records it.
 *
 * When an editor explicitly skipped the claims step (`details.skipped === true`), open flags do not invalidate it:
 * it stands until claim-bearing content changes (at which point the editor can review or skip again).
 */
export function claimsApprovalCurrent(
  evaluation: Pick<ClaimsEvaluation, 'revision' | 'flags' | 'openFlagCount'> & { contentRevision?: string },
  approval: { revision: string; details: Record<string, unknown> } | null | undefined,
): boolean {
  if (!approval) return false;
  if (approval.details.skipped === true) {
    const expected = evaluation.revision ?? evaluation.contentRevision ?? null;
    return expected !== null && approval.revision === expected;
  }
  if (evaluation.revision === null || approval.revision !== evaluation.revision) return false;
  if (evaluation.openFlagCount > 0) return false;
  const recorded = new Set<string>();
  const acks = approval.details.acknowledgements;
  if (Array.isArray(acks)) {
    for (const a of acks) {
      const key = (a as { key?: unknown } | null)?.key;
      if (typeof key === 'string') recorded.add(key);
    }
  }
  return evaluation.flags.every((f) => f.state !== 'acknowledged' || recorded.has(f.key));
}

/** Distinct citation URLs of the run, in first-seen order. */
export function citationUrls(run: ProductionRun): string[] {
  const urls = new Set<string>();
  for (const stat of run.stage2?.researchStats ?? []) for (const c of stat.citations ?? []) if (c.url) urls.add(c.url);
  return [...urls];
}

/** Acknowledgement records for flags currently in state 'acknowledged' (shared with the sign-off branch). */
export function acknowledgementRecords(run: ProductionRun): ClaimAcknowledgementRecord[] {
  return evaluateClaims(run).flags
    .filter((f) => f.state === 'acknowledged' && f.acknowledgement)
    .map((f) => ({ key: f.key, quote: f.quote, locationLabel: f.locationLabel, reason: f.acknowledgement!.reason }));
}

