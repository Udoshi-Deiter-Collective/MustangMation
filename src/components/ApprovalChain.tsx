import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Circle, Clock, Loader2, ShieldCheck, SkipForward, X } from 'lucide-react';
import type { ApprovalNode, ApprovalStage, TopicProvenance } from '../types/provenance';
import { formatChangedScenes, reapprovalReasonText, selectiveInvalidationSummary } from '../utils/provenanceCopy';
import { nodeBadge, nodeMeta, stageLabel } from '../utils/provenanceView';

export interface ApprovalChainProps {
  provenance: TopicProvenance;
  approving: ApprovalStage | null;
  onApprove: (stage: ApprovalStage) => void;
  /** One-click skip for the claims step without opening the review sheet. */
  onSkipClaims?: () => void;
  showStoryboardAction?: boolean;
  invalidation?: { reset: ApprovalStage[]; cause: 'narration' | 'captions' | 'visuals' | 'storyboard' } | null;
  onDismissInvalidation?: () => void;
  /** Set while the claims review must wait (unsaved edits); disables `Review claims` and explains why. */
  claimsReviewWait?: string | null;
}

function BadgeIcon({ state, skipped }: { state: ApprovalNode['state']; skipped?: boolean }) {
  const props = { size: 12, 'aria-hidden': true } as const;
  if (state === 'approved') return skipped ? <SkipForward {...props} /> : <Check {...props} />;
  if (state === 'needs_reapproval') return <AlertTriangle {...props} />;
  if (state === 'waiting') return <Clock {...props} />;
  return <Circle {...props} />;
}

function announcement(prev: ApprovalNode[], next: ApprovalNode[]): string {
  const messages: string[] = [];
  for (const node of next) {
    const before = prev.find((n) => n.stage === node.stage);
    if (before?.state !== 'approved' || node.state !== 'needs_reapproval') continue;
    const narration = node.reasons.find((r) => r.kind === 'narration_changed');
    const why = narration && narration.kind === 'narration_changed' ? ` Narration changed in ${formatChangedScenes(narration.scenes)}.` : '';
    messages.push(`${stageLabel(node.stage)} approval reset.${why}`);
  }
  return messages.join(' ');
}

function actionLabel(stage: ApprovalStage): string {
  return stage === 'claims' ? 'Review claims' : `Approve ${stage}`;
}

function claimsBadge(node: ApprovalNode): { label: string; tone: 'success' | 'warning' | 'neutral' } | null {
  if (node.state === 'approved') return node.skipped ? { label: 'Skipped', tone: 'success' } : { label: 'Approved', tone: 'success' };
  if (node.state === 'needs_reapproval') return { label: 'Needs re-sign-off', tone: 'warning' };
  if (node.state === 'not_approved') return { label: 'Not signed off', tone: 'neutral' };
  return null;
}

function cardSurfaceClass(state: ApprovalNode['state']): string {
  if (state === 'approved') {
    return 'border-[var(--color-success)]/35 bg-[var(--color-success-container)]/20';
  }
  if (state === 'needs_reapproval') {
    return 'border-[var(--color-on-warning-container)]/35 bg-[var(--color-warning-container)]/25';
  }
  return 'border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/65';
}

function progressBarColor(state: ApprovalNode['state']): string {
  if (state === 'approved') return 'bg-[var(--color-success)]';
  if (state === 'needs_reapproval') return 'bg-[var(--color-on-warning-container)]';
  return 'bg-[var(--color-outline-variant)]';
}

export function ApprovalChain({
  provenance, approving, onApprove, onSkipClaims, showStoryboardAction = false, invalidation, onDismissInvalidation, claimsReviewWait = null,
}: ApprovalChainProps) {
  const previous = useRef<ApprovalNode[]>(provenance.chain);
  const claimsWaitId = useId();
  const [live, setLive] = useState('');

  useEffect(() => {
    const message = announcement(previous.current, provenance.chain);
    previous.current = provenance.chain;
    if (message) setLive(message);
  }, [provenance.chain]);

  const approvedCount = provenance.chain.filter((n) => n.state === 'approved').length;
  const totalCount = provenance.chain.length;
  const allApproved = totalCount > 0 && approvedCount === totalCount;
  const hasReapproval = provenance.chain.some((n) => n.state === 'needs_reapproval');

  return (
    <section className="ember-card p-5 sm:p-6 space-y-4" aria-labelledby="approval-chain-heading">
      {/* Header + Progress Summary */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="approval-chain-heading" className="text-base font-semibold text-[var(--color-on-surface)]">
              Approvals
            </h3>
            <span
              className={`ember-badge ember-data min-h-[20px] px-2 text-[11px] ${
                allApproved
                  ? 'ember-badge-success'
                  : hasReapproval
                    ? 'ember-badge-warning'
                    : 'ember-badge-neutral'
              }`}
            >
              {approvedCount}/{totalCount} approved
            </span>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[var(--color-on-surface-variant)] max-w-[78ch]">
            Each approval is tied to the exact version it was given for. Changing something resets only the approvals that depend on it. Claims sign-off covers research, script, on-screen labels and caption text.
          </p>
        </div>
      </div>

      {/* 4-Step Segmented Gate Track */}
      <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
        {provenance.chain.map((node) => (
          <span
            key={node.stage}
            className={`h-1.5 rounded-full transition-colors ${progressBarColor(node.state)}`}
          />
        ))}
      </div>

      {invalidation && (
        <div className="ember-alert ember-alert-warning flex items-start justify-between gap-3">
          <p className="text-sm">{selectiveInvalidationSummary(invalidation.reset, invalidation.cause)}</p>
          {onDismissInvalidation && (
            <button type="button" className="btn-icon btn-icon-sm shrink-0" onClick={onDismissInvalidation} aria-label="Dismiss" title="Dismiss">
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {/* Equal-Height Approval Gate Cards */}
      <ol className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {provenance.chain.map((node, index) => {
          const badge = (node.stage === 'claims' ? claimsBadge(node) : null) ?? nodeBadge(node);
          const meta = nodeMeta(node);
          const showAction = node.state !== 'approved' && (node.stage !== 'storyboard' || showStoryboardAction);
          const busy = approving === node.stage;
          const actionDisabled =
            (node.stage !== 'claims' && !node.canApprove) ||
            (node.stage === 'claims' && claimsReviewWait !== null) ||
            approving !== null;

          return (
            <li
              key={node.stage}
              className={`rounded-[var(--radius-lg)] border p-4 flex flex-col justify-between gap-3 transition-colors ${cardSurfaceClass(node.state)}`}
            >
              {/* Top: Stage Title (must remain first text node for E2E regex) + Step Indicator + Status Badge */}
              <div className="space-y-2.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-on-surface)] min-w-0">
                    {node.stage === 'claims' && <ShieldCheck size={14} className="text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />}
                    <span className="truncate">{stageLabel(node.stage)}</span>
                  </p>
                  <span className="ember-data text-[11px] text-[var(--color-on-surface-variant)] shrink-0">
                    {index + 1}/{totalCount}
                  </span>
                </div>

                <div>
                  <span className={`ember-badge ember-badge-${badge.tone} inline-flex items-center gap-1`}>
                    <BadgeIcon state={node.state} skipped={node.skipped} />
                    {badge.label}
                  </span>
                </div>

                {meta && (
                  <p className="text-xs leading-4 text-[var(--color-on-surface-variant)] break-words">
                    {meta}
                  </p>
                )}

                {node.state === 'needs_reapproval' && node.reasons.length > 0 && (
                  <div className="space-y-1 rounded-[var(--radius-sm)] border border-[var(--color-on-warning-container)]/25 bg-[var(--color-surface)]/80 px-2.5 py-2">
                    {node.reasons.map((reason) => (
                      <p key={reason.kind} role="status" className="text-xs leading-4 text-[var(--color-on-surface)]">
                        {reapprovalReasonText(reason, {
                          stage: node.stage,
                          approvedBy: node.approvedBy?.label ?? null,
                          approvedAt: node.approvedAt,
                        })}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {/* Footer: Aligned Action Button + Blocked Helper */}
              {showAction && (
                <div className="pt-2 border-t border-[var(--color-outline-variant)]/70 flex flex-col gap-1.5">
                  <button
                    type="button"
                    className={`btn btn-sm w-full justify-center ${
                      actionDisabled ? 'btn-outline opacity-65' : 'btn-secondary'
                    }`}
                    disabled={actionDisabled}
                    aria-busy={busy}
                    aria-describedby={node.stage === 'claims' && claimsReviewWait ? claimsWaitId : undefined}
                    onClick={() => onApprove(node.stage)}
                  >
                    {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                    {actionLabel(node.stage)}
                  </button>
                  {node.stage === 'claims' && onSkipClaims && (
                    <button
                      type="button"
                      data-testid="approval-skip-claims"
                      className="btn btn-ghost btn-sm w-full justify-center text-[var(--color-on-surface-variant)]"
                      disabled={actionDisabled}
                      aria-busy={busy}
                      onClick={onSkipClaims}
                    >
                      {busy ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <SkipForward className="size-3.5" aria-hidden="true" />
                      )}
                      Skip claims
                    </button>
                  )}
                  {node.stage === 'claims' && claimsReviewWait && (
                    <p id={claimsWaitId} data-testid="claims-review-wait" className="text-[11px] leading-4 text-[var(--color-on-surface-variant)]">
                      {claimsReviewWait}
                    </p>
                  )}
                  {node.stage !== 'claims' && !node.canApprove && node.blockedReason && (
                    <p className="text-[11px] leading-4 text-[var(--color-on-surface-variant)]">
                      {node.blockedReason}
                    </p>
                  )}
                </div>
              )}
              {!showAction && node.stage === 'claims' && node.skipped && (
                <div className="pt-2 border-t border-[var(--color-outline-variant)]/70 flex flex-col gap-1.5">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm w-full justify-center text-[var(--color-on-surface-variant)]"
                    disabled={claimsReviewWait !== null || approving !== null}
                    onClick={() => onApprove('claims')}
                  >
                    Review claims
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">{live}</p>
    </section>
  );
}

export function ApprovalChainSummary({ provenance }: { provenance: TopicProvenance }) {
  return (
    <p className="text-xs text-[var(--color-on-surface-variant)]">
      {provenance.chain.map((node) => `${stageLabel(node.stage)} ${nodeBadge(node).label}`).join(' · ')}
    </p>
  );
}
