import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, ChevronRight, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { ClaimFlag, CriticFlag, StoryboardScene } from '../types/pipeline';

export interface PendingCriticProposal {
  topicId: number;
  originalScenes: StoryboardScene[];
  refinedScenes: StoryboardScene[];
  criticFlags: CriticFlag[];
  claimFlags: ClaimFlag[];
}

export interface AppliedCriticReceipt {
  topicId: number;
  appliedCount: number;
  totalCount: number;
  previousScenes: StoryboardScene[];
}

interface FieldDiff {
  field: 'voiceover' | 'kineticText' | 'visualAction' | 'visualTemplate' | 'assetPrompt' | 'audioSfx';
  label: string;
  before: string;
  after: string;
}

interface SceneDiff {
  sceneNumber: number;
  startSec: number;
  endSec: number;
  changes: FieldDiff[];
  flags: CriticFlag[];
}

const DIFF_FIELDS: Array<{ field: FieldDiff['field']; label: string }> = [
  { field: 'voiceover', label: 'Voiceover' },
  { field: 'kineticText', label: 'Kinetic text' },
  { field: 'visualAction', label: 'Visual action' },
  { field: 'visualTemplate', label: 'Visual template' },
  { field: 'assetPrompt', label: 'Asset prompt' },
  { field: 'audioSfx', label: 'Audio / SFX' },
];

export function computeCriticSceneDiffs(
  originalScenes: StoryboardScene[],
  refinedScenes: StoryboardScene[],
  criticFlags: CriticFlag[],
): SceneDiff[] {
  const originalByNum = new Map(originalScenes.map((s) => [s.sceneNumber, s]));
  const diffs: SceneDiff[] = [];

  for (const refined of refinedScenes) {
    const orig = originalByNum.get(refined.sceneNumber);
    if (!orig) continue;
    const changes: FieldDiff[] = [];
    for (const { field, label } of DIFF_FIELDS) {
      const before = String(orig[field] ?? '').trim();
      const after = String(refined[field] ?? '').trim();
      if (before !== after) {
        changes.push({ field, label, before, after });
      }
    }
    if (changes.length > 0) {
      diffs.push({
        sceneNumber: refined.sceneNumber,
        startSec: refined.startSec,
        endSec: refined.endSec,
        changes,
        flags: criticFlags.filter((f) => f.sceneNumber === refined.sceneNumber),
      });
    }
  }

  return diffs;
}

interface CriticDiffReviewProps {
  proposal: PendingCriticProposal | null;
  receipt: AppliedCriticReceipt | null;
  onApply: (keptSceneNumbers: number[]) => void;
  onDiscardAll: () => void;
  onUndoApplied: () => void;
  onDismissReceipt: () => void;
}

export function CriticDiffReview({
  proposal,
  receipt,
  onApply,
  onDiscardAll,
  onUndoApplied,
  onDismissReceipt,
}: CriticDiffReviewProps) {
  const diffs = useMemo(
    () =>
      proposal
        ? computeCriticSceneDiffs(proposal.originalScenes, proposal.refinedScenes, proposal.criticFlags)
        : [],
    [proposal],
  );

  // Track explicitly discarded scenes; everything starts as "keep" so 1-click apply works cleanly.
  const [discarded, setDiscarded] = useState<Set<number>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());

  const toggleDecision = (sceneNumber: number, keep: boolean) => {
    setDiscarded((prev) => {
      const next = new Set(prev);
      if (keep) next.delete(sceneNumber);
      else next.add(sceneNumber);
      return next;
    });
  };

  const toggleCollapsed = (sceneNumber: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(sceneNumber)) next.delete(sceneNumber);
      else next.add(sceneNumber);
      return next;
    });
  };

  if (!proposal && !receipt) return null;

  if (!proposal && receipt) {
    return (
      <motion.div
        initial={{ opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        role="status"
        data-testid="critic-diff-receipt"
        className="ember-alert ember-alert-success items-center justify-between gap-3 py-3"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
          <p className="text-sm">
            Applied AI Critic refinements to{' '}
            <strong className="font-semibold ember-data">
              {receipt.appliedCount} of {receipt.totalCount}
            </strong>{' '}
            {receipt.totalCount === 1 ? 'scene' : 'scenes'}.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onUndoApplied}
            className="btn btn-outline btn-sm"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            Undo
          </button>
          <button
            type="button"
            onClick={onDismissReceipt}
            aria-label="Dismiss refinement receipt"
            className="btn-icon btn-icon-sm"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </motion.div>
    );
  }

  if (!proposal) return null;

  const keptSceneNumbers = diffs
    .map((d) => d.sceneNumber)
    .filter((num) => !discarded.has(num));

  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      aria-label="Review AI Critic refinements"
      data-testid="critic-diff-review"
      className="ember-card border-2 border-[var(--color-primary)] overflow-hidden"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4 bg-[var(--color-surface-container-low)] border-b border-[var(--color-outline-variant)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="size-4 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
              Review AI Critic Refinements
            </h2>
            <span className="ember-badge ember-badge-brand ember-data">
              {keptSceneNumbers.length}/{diffs.length} kept
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
            Keep or discard each scene change before updating your storyboard. Applying creates an undoable receipt.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setDiscarded(new Set())}
            disabled={discarded.size === 0}
            className="btn btn-ghost btn-sm"
          >
            Keep all
          </button>
          <button
            type="button"
            onClick={onDiscardAll}
            className="btn btn-outline btn-sm"
          >
            Discard all
          </button>
          <button
            type="button"
            onClick={() => onApply(keptSceneNumbers)}
            className="btn btn-secondary btn-sm"
          >
            <Check className="size-3.5" aria-hidden="true" />
            {keptSceneNumbers.length > 0
              ? `Apply ${keptSceneNumbers.length} ${keptSceneNumbers.length === 1 ? 'change' : 'changes'}`
              : 'Keep original scenes'}
          </button>
        </div>
      </div>

      <div className="divide-y divide-[var(--color-outline-variant)]">
        {diffs.map((scene) => {
          const isKept = !discarded.has(scene.sceneNumber);
          const isCollapsed = collapsed.has(scene.sceneNumber);
          return (
            <div key={scene.sceneNumber} className="p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => toggleCollapsed(scene.sceneNumber)}
                  aria-expanded={!isCollapsed}
                  className="inline-flex items-center gap-2 text-left cursor-pointer group"
                >
                  {isCollapsed ? (
                    <ChevronRight className="size-4 text-[var(--color-on-surface-variant)]" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-4 text-[var(--color-on-surface-variant)]" aria-hidden="true" />
                  )}
                  <span className="ember-data text-sm font-semibold text-[var(--color-on-surface)] group-hover:text-[var(--color-primary-strong)]">
                    Scene {String(scene.sceneNumber).padStart(2, '0')}
                  </span>
                  <span className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                    0:{String(Math.floor(scene.startSec)).padStart(2, '0')}–0:
                    {String(Math.floor(scene.endSec)).padStart(2, '0')}
                  </span>
                  <span className="ember-badge ember-badge-neutral ember-data">
                    {scene.changes.length} {scene.changes.length === 1 ? 'field' : 'fields'}
                  </span>
                </button>

                <div role="group" aria-label={`Scene ${scene.sceneNumber} decision`} className="ember-segmented">
                  <button
                    type="button"
                    aria-pressed={isKept}
                    onClick={() => toggleDecision(scene.sceneNumber, true)}
                    className={`ember-segmented-btn inline-flex items-center gap-1 ${
                      isKept ? 'ember-segmented-btn-active' : ''
                    }`}
                  >
                    <Check className="size-3" aria-hidden="true" />
                    Keep
                  </button>
                  <button
                    type="button"
                    aria-pressed={!isKept}
                    onClick={() => toggleDecision(scene.sceneNumber, false)}
                    className={`ember-segmented-btn inline-flex items-center gap-1 ${
                      !isKept ? 'ember-segmented-btn-active' : ''
                    }`}
                  >
                    <X className="size-3" aria-hidden="true" />
                    Discard
                  </button>
                </div>
              </div>

              {scene.flags.length > 0 && (
                <div className="space-y-1 pl-6">
                  {scene.flags.map((flag) => (
                    <p key={flag.id} className="text-xs text-[var(--color-on-surface-variant)]">
                      <span className="font-semibold text-[var(--color-on-surface)]">{flag.category}:</span>{' '}
                      {flag.issue} — {flag.refinement}
                    </p>
                  ))}
                </div>
              )}

              <AnimatePresence initial={false}>
                {!isCollapsed && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: isKept ? 1 : 0.55 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.18 }}
                    className="overflow-hidden space-y-2.5 pl-6"
                  >
                    {scene.changes.map((chg) => (
                      <div
                        key={chg.field}
                        className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] overflow-hidden text-xs"
                      >
                        <div className="px-3 py-1.5 bg-[var(--color-surface-container-low)] border-b border-[var(--color-outline-variant)] font-semibold text-[var(--color-on-surface-variant)]">
                          {chg.label}
                        </div>
                        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--color-outline-variant)]">
                          <div className="p-3 bg-[var(--color-error-container)]/35 border-l-2 border-l-[var(--color-error)] space-y-1">
                            <span className="ember-overline text-[var(--color-on-error-container)]">
                              − Original
                            </span>
                            <p className="text-[var(--color-on-surface)] leading-5 whitespace-pre-wrap break-words">
                              {chg.before || '(empty)'}
                            </p>
                          </div>
                          <div className="p-3 bg-[var(--color-success-container)]/35 border-l-2 border-l-[var(--color-success)] space-y-1">
                            <span className="ember-overline text-[var(--color-on-success-container)]">
                              + Proposed
                            </span>
                            <p className="text-[var(--color-on-surface)] leading-5 whitespace-pre-wrap break-words">
                              {chg.after || '(empty)'}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </motion.section>
  );
}
