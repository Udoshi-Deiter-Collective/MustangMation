import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Loader2,
  X,
} from 'lucide-react';
import type { PipelineStage } from '../types/pipeline';

export type AutopilotStepStatus = 'upcoming' | 'running' | 'done' | 'failed';

export interface AutopilotStep {
  id: string;
  stage: PipelineStage;
  label: string;
  status: AutopilotStepStatus;
  outcome?: string;
  durationMs?: number;
}

export interface AutopilotRunState {
  topicId: number;
  topicCode: string;
  topicTitle: string;
  status: 'running' | 'done' | 'failed';
  steps: AutopilotStep[];
}

interface AutopilotPlanPanelProps {
  run: AutopilotRunState | null;
  onJumpToStage: (stage: PipelineStage) => void;
  onDismiss: () => void;
}

function formatDuration(ms?: number): string | null {
  if (ms === undefined) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function AutopilotPlanPanel({
  run,
  onJumpToStage,
  onDismiss,
}: AutopilotPlanPanelProps) {
  const [expanded, setExpanded] = useState(true);

  if (!run) return null;

  const doneCount = run.steps.filter((s) => s.status === 'done').length;

  return (
    <motion.section
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      aria-label="Episode preparation pipeline progress"
      data-testid="autopilot-plan-panel"
      className="ember-card mb-6 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[var(--color-surface-container-low)] border-b border-[var(--color-outline-variant)]">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-2 text-left min-w-0 cursor-pointer"
        >
          {expanded ? (
            <ChevronDown className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
          )}
          {run.status === 'running' ? (
            <Loader2 className="size-4 text-[var(--color-primary-strong)] animate-spin shrink-0" aria-hidden="true" />
          ) : run.status === 'done' ? (
            <CheckCircle2 className="size-4 text-[var(--color-success)] shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 text-[var(--color-error)] shrink-0" aria-hidden="true" />
          )}
          <span className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
            Prepare episode · <span className="ember-data text-[var(--color-primary-strong)]">#{run.topicCode}</span>{' '}
            {run.topicTitle}
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`ember-badge ember-data ${
              run.status === 'done'
                ? 'ember-badge-success'
                : run.status === 'failed'
                  ? 'ember-badge-error'
                  : 'ember-badge-brand'
            }`}
          >
            {run.status === 'done'
              ? `${doneCount}/${run.steps.length} complete`
              : run.status === 'failed'
                ? 'Stopped on error'
                : `Step ${Math.min(doneCount + 1, run.steps.length)} of ${run.steps.length}`}
          </span>
          {run.status !== 'running' && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss episode preparation summary"
              title="Dismiss"
              className="btn-icon btn-icon-sm"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Segmented step progress bar */}
      <div className="grid grid-cols-5 gap-1 px-5 py-2.5 bg-[var(--color-surface)] border-b border-[var(--color-outline-variant)]">
        {run.steps.map((step) => (
          <div
            key={step.id}
            title={`${step.label}: ${step.status}`}
            className={`h-1.5 rounded-[var(--radius-xs)] transition-colors ${
              step.status === 'done'
                ? 'bg-[var(--color-success)]'
                : step.status === 'running'
                  ? 'bg-[var(--color-primary)] animate-pulse'
                  : step.status === 'failed'
                    ? 'bg-[var(--color-error)]'
                    : 'bg-[var(--color-surface-container-high)]'
            }`}
          />
        ))}
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.ol
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden divide-y divide-[var(--color-outline-variant)]"
          >
            {run.steps.map((step) => {
              const dur = formatDuration(step.durationMs);
              return (
                <li
                  key={step.id}
                  className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {step.status === 'done' ? (
                      <CheckCircle2 className="size-3.5 text-[var(--color-success)] shrink-0" aria-hidden="true" />
                    ) : step.status === 'running' ? (
                      <Loader2 className="size-3.5 text-[var(--color-primary-strong)] animate-spin shrink-0" aria-hidden="true" />
                    ) : step.status === 'failed' ? (
                      <AlertTriangle className="size-3.5 text-[var(--color-error)] shrink-0" aria-hidden="true" />
                    ) : (
                      <Circle className="size-3.5 text-[var(--color-outline)] shrink-0" aria-hidden="true" />
                    )}
                    <span
                      className={`font-semibold ${
                        step.status === 'upcoming'
                          ? 'text-[var(--color-on-surface-variant)]'
                          : 'text-[var(--color-on-surface)]'
                      }`}
                    >
                      {step.label}
                    </span>
                    {step.outcome && (
                      <span
                        className={`truncate ${
                          step.status === 'failed'
                            ? 'text-[var(--color-error)]'
                            : 'text-[var(--color-on-surface-variant)]'
                        }`}
                      >
                        · {step.outcome}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {dur && (
                      <span className="ember-data text-[var(--color-on-surface-variant)]">
                        {dur}
                      </span>
                    )}
                    {step.status !== 'upcoming' && (
                      <button
                        type="button"
                        onClick={() => onJumpToStage(step.stage)}
                        className="btn btn-ghost btn-sm min-h-[26px] px-2 text-xs"
                      >
                        Open
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </motion.ol>
        )}
      </AnimatePresence>
    </motion.section>
  );
}
