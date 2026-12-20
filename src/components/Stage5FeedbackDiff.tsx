import { ArrowRight, ArrowUpRight, Check, GitCompare, Layers, Sparkles, TrendingUp } from 'lucide-react';
import type { FeedbackLoopAction } from '../types/pipeline';

interface Stage5FeedbackDiffProps {
  actions: FeedbackLoopAction[];
  isPublished: boolean;
  onApplyAction: (actionId: string) => void;
  onApplyAll: () => void;
}

function StageIcon({ stage }: { stage: FeedbackLoopAction['routedTo'] }) {
  if (stage === 'Stage 1') return <TrendingUp className="size-3.5 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />;
  if (stage === 'Stage 2') return <Sparkles className="size-3.5 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />;
  return <Layers className="size-3.5 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />;
}

function MutationPreview({ action }: { action: FeedbackLoopAction }) {
  const lines: Array<{ label: string; detail: string }> = [];

  if (action.routedTo === 'Stage 1' && action.bumpTopicIds?.length) {
    lines.push({
      label: 'Queue reorder',
      detail: `Promote ${action.bumpTopicIds.map((id) => `#${String(id).padStart(3, '0')}`).join(', ')} to top of Stage 1 queue`,
    });
  }
  if (action.routedTo === 'Stage 2' && action.newHookFormula) {
    lines.push({
      label: 'Learned hook',
      detail: `"${action.newHookFormula.formula}" (Pillars: ${action.newHookFormula.bestPillars})`,
    });
  }
  if (action.routedTo === 'Stage 3' && action.newVisualTemplate) {
    lines.push({
      label: 'Visual template',
      detail: `${action.newVisualTemplate.name} — ${action.newVisualTemplate.description}`,
    });
  }

  if (lines.length === 0) return null;

  return (
    <div
      className={`mt-2.5 rounded-[var(--radius-md)] border px-3 py-2 text-xs space-y-1 ${
        action.applied
          ? 'border-[var(--color-success)]/35 bg-[var(--color-success-container)]/35'
          : 'border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]'
      }`}
    >
      <p className="ember-overline text-[10px] text-[var(--color-on-surface-variant)]">
        {action.applied ? 'Applied workspace mutation' : 'Proposed workspace mutation'}
      </p>
      {lines.map((line) => (
        <div key={line.label} className="flex items-start gap-2 leading-5">
          <span className="ember-data font-bold text-[var(--color-success)] shrink-0" aria-hidden="true">
            +
          </span>
          <p className="text-[var(--color-on-surface)] break-words">
            <span className="font-semibold">{line.label}:</span> {line.detail}
          </p>
        </div>
      ))}
    </div>
  );
}

export function Stage5FeedbackDiff({
  actions,
  isPublished,
  onApplyAction,
  onApplyAll,
}: Stage5FeedbackDiffProps) {
  const unappliedCount = actions.filter((a) => !a.applied).length;
  const appliedCount = actions.length - unappliedCount;

  const byStage = (['Stage 1', 'Stage 2', 'Stage 3'] as const).map((stage) => {
    const items = actions.filter((a) => a.routedTo === stage);
    const done = items.filter((a) => a.applied).length;
    return { stage, total: items.length, done };
  });

  return (
    <section data-testid="stage5-feedback-diff" className="ember-card p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              5C. Automated Feedback Loop (Routes to Stages 1, 2 &amp; 3)
            </h2>
            <span className="ember-badge ember-badge-neutral ember-data text-[11px]">
              <GitCompare className="size-3" aria-hidden="true" />
              {appliedCount}/{actions.length} applied
            </span>
          </div>
          <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
            Review each proposed workspace change below before applying. Mutations update Stage 1 queue order, Stage 2 learned hooks, and Stage 3 visual templates.
          </p>
        </div>
        {unappliedCount > 0 && (
          <button
            type="button"
            onClick={onApplyAll}
            className={
              isPublished
                ? 'btn btn-primary shrink-0'
                : 'btn btn-secondary shrink-0'
            }
          >
            Apply all {unappliedCount} feedback actions
          </button>
        )}
      </div>

      {/* Closed-Loop Flow Strip */}
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/75 px-3.5 py-2.5 text-xs">
        <span className="font-semibold text-[var(--color-on-surface)]">T+48h Telemetry</span>
        <ArrowRight className="size-3.5 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
        {byStage.map(({ stage, total, done }) => (
          <span
            key={stage}
            className={`ember-badge min-h-[22px] px-2 text-[11px] inline-flex items-center gap-1.5 ${
              total === 0
                ? 'ember-badge-neutral'
                : done === total
                  ? 'ember-badge-success'
                  : 'ember-badge-info'
            }`}
          >
            <StageIcon stage={stage} />
            <span>{stage}</span>
            <span className="ember-data opacity-85">
              {done}/{total}
            </span>
          </span>
        ))}
      </div>

      <div className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
        {actions.map((action) => (
          <div
            key={action.id}
            className="py-4 last:pb-0 flex flex-col lg:flex-row lg:items-start justify-between gap-4"
          >
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <StageIcon stage={action.routedTo} />
                <span className="font-semibold text-[var(--color-on-surface)]">
                  {action.title}
                </span>
                <span className="ember-badge ember-badge-info">
                  Routed to {action.routedTo}
                </span>
              </div>
              <p className="text-sm text-[var(--color-on-surface-variant)] leading-5 max-w-[72ch]">
                {action.signalAndResponse}
              </p>
              <MutationPreview action={action} />
            </div>

            <button
              type="button"
              disabled={action.applied}
              onClick={() => onApplyAction(action.id)}
              className={
                action.applied
                  ? 'ember-badge ember-badge-success min-h-[32px] px-3 shrink-0 cursor-default self-start'
                  : 'btn btn-outline btn-sm shrink-0 self-start'
              }
            >
              {action.applied ? (
                <>
                  <Check className="size-3.5" aria-hidden="true" />
                  Applied to {action.routedTo}
                </>
              ) : (
                <>
                  Apply to {action.routedTo}
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
