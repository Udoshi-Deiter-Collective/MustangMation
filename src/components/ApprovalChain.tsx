import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Circle, Clock, ShieldCheck, X } from 'lucide-react';
import type { ApprovalNode, ApprovalStage, TopicProvenance } from '../types/provenance';
import { formatChangedScenes, reapprovalReasonText, selectiveInvalidationSummary } from '../utils/provenanceCopy';
import { nodeBadge, nodeMeta, stageLabel } from '../utils/provenanceView';

export interface ApprovalChainProps {
  provenance: TopicProvenance;
  approving: ApprovalStage | null;
  onApprove: (stage: ApprovalStage) => void;
  showStoryboardAction?: boolean;
  invalidation?: { reset: ApprovalStage[]; cause: 'narration' | 'captions' | 'visuals' | 'storyboard' } | null;
  onDismissInvalidation?: () => void;
  /** Set while the claims review must wait (unsaved edits); disables `Review claims` and explains why. */
  claimsReviewWait?: string | null;
}

function BadgeIcon({ state }: { state: ApprovalNode['state'] }) {
  const props = { size: 12, 'aria-hidden': true } as const;
  if (state === 'approved') return <Check {...props} />;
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
  if (node.state === 'approved') return { label: 'Approved', tone: 'success' };
  if (node.state === 'needs_reapproval') return { label: 'Needs re-sign-off', tone: 'warning' };
  if (node.state === 'not_approved') return { label: 'Not signed off', tone: 'neutral' };
  return null;
}

export function ApprovalChain({
  provenance, approving, onApprove, showStoryboardAction = false, invalidation, onDismissInvalidation, claimsReviewWait = null,
}: ApprovalChainProps) {
  const previous = useRef<ApprovalNode[]>(provenance.chain);
  const claimsWaitId = useId();
  const [live, setLive] = useState('');

  useEffect(() => {
    const message = announcement(previous.current, provenance.chain);
    previous.current = provenance.chain;
    if (message) setLive(message);
  }, [provenance.chain]);

  return (
    <section className="ember-card p-6" aria-labelledby="approval-chain-heading">
      <h3 id="approval-chain-heading" className="text-base font-semibold">Approvals</h3>
      <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
        Each approval is tied to the exact version it was given for. Changing something resets only the approvals that depend on it. Claims sign-off covers research, script, on-screen labels and caption text.
      </p>
      {invalidation && (
        <div className="ember-alert ember-alert-warning mt-4 flex items-start justify-between gap-3">
          <p className="text-sm">{selectiveInvalidationSummary(invalidation.reset, invalidation.cause)}</p>
          {onDismissInvalidation && (
            <button type="button" className="btn btn-ghost btn-icon shrink-0" onClick={onDismissInvalidation} aria-label="Dismiss" title="Dismiss">
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      <ol className="mt-4 flex flex-col lg:flex-row lg:items-stretch">
        {provenance.chain.map((node, index) => {
          const badge = (node.stage === 'claims' ? claimsBadge(node) : null) ?? nodeBadge(node);
          const meta = nodeMeta(node);
          const upstream = index > 0 ? provenance.chain[index - 1] : null;
          const linked = upstream?.state === 'approved';
          const showAction = node.state !== 'approved' && (node.stage !== 'storyboard' || showStoryboardAction);
          const busy = approving === node.stage;
          return (
            <li key={node.stage} className="flex flex-col lg:flex-1 lg:flex-row lg:items-stretch">
              {upstream && (
                <span
                  aria-hidden="true"
                  className={`mx-4 my-1 h-6 w-0 self-start border-l-2 lg:mx-0 lg:my-auto lg:h-0 lg:w-8 lg:self-center lg:border-l-0 lg:border-t-2 ${linked ? 'border-solid' : 'border-dashed'}`}
                />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <p className="flex items-center gap-1 text-sm font-semibold">
                  {node.stage === 'claims' && <ShieldCheck size={14} aria-hidden="true" />}
                  {stageLabel(node.stage)}
                </p>
                <span className={`ember-badge ember-badge-${badge.tone} inline-flex w-fit items-center gap-1`}>
                  <BadgeIcon state={node.state} />
                  {badge.label}
                </span>
                {meta && <p className="text-xs text-[var(--color-on-surface-variant)]">{meta}</p>}
                {node.state === 'needs_reapproval' && node.reasons.map((reason) => (
                  <p
                    key={reason.kind}
                    role="status"
                    className="text-sm"
                  >
                    {reapprovalReasonText(reason, { stage: node.stage, approvedBy: node.approvedBy?.label ?? null, approvedAt: node.approvedAt })}
                  </p>
                ))}
                {showAction && (
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      className="btn btn-secondary w-fit"
                      disabled={(node.stage !== 'claims' && !node.canApprove) || (node.stage === 'claims' && claimsReviewWait !== null) || approving !== null}
                      aria-busy={busy}
                      aria-describedby={node.stage === 'claims' && claimsReviewWait ? claimsWaitId : undefined}
                      onClick={() => onApprove(node.stage)}
                    >
                      {actionLabel(node.stage)}
                    </button>
                    {node.stage === 'claims' && claimsReviewWait && (
                      <p id={claimsWaitId} data-testid="claims-review-wait" className="text-xs text-[var(--color-on-surface-variant)]">{claimsReviewWait}</p>
                    )}
                    {node.stage !== 'claims' && !node.canApprove && node.blockedReason && <p className="text-xs text-[var(--color-on-surface-variant)]">{node.blockedReason}</p>}
                  </div>
                )}
              </div>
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
