import { AlertTriangle, Check, Circle } from 'lucide-react';
import type { ApprovalNode, TopicProvenance } from '../types/provenance';
import { nodeBadge, nodeMeta } from '../utils/provenanceView';

const STATE_ICON = { approved: Check, needs_reapproval: AlertTriangle, not_approved: Circle } as const;

function storyboardNode(provenance: TopicProvenance): ApprovalNode | null {
  return provenance.chain.find((node) => node.stage === 'storyboard') ?? null;
}

function StoryboardBadge({ node }: { node: ApprovalNode }) {
  const badge = nodeBadge(node);
  const Icon = STATE_ICON[node.state];
  return (
    <span className={`ember-badge ember-badge-${badge.tone} inline-flex items-center gap-1`}>
      <Icon size={12} aria-hidden="true" />
      {badge.label}
    </span>
  );
}

/** The one approval the studio asks for. Stage 4 shows it, and its action bar can give it. */
export function StoryboardApproval({ provenance }: { provenance: TopicProvenance }) {
  const node = storyboardNode(provenance);
  if (!node) return null;
  const meta = nodeMeta(node);
  return (
    <section
      data-testid="storyboard-approval"
      aria-labelledby="storyboard-approval-heading"
      className="ember-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="storyboard-approval-heading" className="text-sm font-semibold text-[var(--color-on-surface)]">Storyboard</h2>
          <span role="status"><StoryboardBadge node={node} /></span>
        </div>
        {node.state === 'needs_reapproval' && (
          <p className="text-xs text-[var(--color-on-surface)]">The storyboard changed after it was approved.</p>
        )}
        {meta && <p className="text-xs text-[var(--color-on-surface-variant)] break-words">{meta}</p>}
        {!node.canApprove && node.blockedReason && (
          <p className="text-xs text-[var(--color-on-surface-variant)]">{node.blockedReason}</p>
        )}
      </div>
    </section>
  );
}

/** Who approved the storyboard and when, for the Stage 3 header. */
export function StoryboardApprovalSummary({ provenance }: { provenance: TopicProvenance }) {
  const node = storyboardNode(provenance);
  const meta = node ? nodeMeta(node) : null;
  return meta ? <p className="text-xs text-[var(--color-on-surface-variant)]">{meta}</p> : null;
}
