'use client';

// Adapted from AI Canvas @aicanvas/upload-progress (MIT) for MustangMation Emberline tokens.

import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, X } from 'lucide-react';

const SPRING = { type: 'spring' as const, stiffness: 380, damping: 30 };

export interface StudioUploadProgressProps {
  filename: string;
  fileSizeLabel?: string;
  percent: number;
  normalize?: boolean;
  onCancel?: () => void;
  className?: string;
}

export function StudioUploadProgress({
  filename,
  fileSizeLabel,
  percent,
  normalize = false,
  onCancel,
  className = '',
}: StudioUploadProgressProps) {
  const [expanded, setExpanded] = useState(true);
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const isProbing = clamped >= 100;

  const steps = [
    {
      id: 'transfer',
      label: filename,
      meta: fileSizeLabel ? `${fileSizeLabel} · ${clamped}%` : `${clamped}%`,
      pct: clamped,
      done: isProbing,
    },
    {
      id: 'qa',
      label: normalize ? 'Normalize to 1080×1920 & run measured File QA' : 'Inspect stream & run measured File QA',
      meta: isProbing ? 'Running FFprobe / loudness checks…' : 'Queued after transfer',
      pct: isProbing ? 65 : 0,
      done: false,
      indeterminate: isProbing,
    },
  ];

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={SPRING}
      role="status"
      aria-live="polite"
      className={`studio-well rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] overflow-hidden ${className}`}
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 shrink-0 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
              {isProbing ? 'Running measured File QA…' : 'Uploading master video…'}
            </p>
          </div>
          <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] ember-data">
            {isProbing ? '100% transferred · Checking loudness, dimensions & timing' : `${clamped}% transferred`}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse upload stages' : 'Expand upload stages'}
            title={expanded ? 'Collapse upload stages' : 'Expand upload stages'}
            className="btn-icon btn-icon-sm"
          >
            {expanded ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel upload"
              title="Cancel upload"
              className="btn-icon btn-icon-sm"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Main progress track */}
      <div className="px-4 pb-3">
        <div
          role="progressbar"
          aria-valuenow={clamped}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Video upload progress"
          className="h-2 w-full overflow-hidden rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)]"
        >
          <motion.div
            className="h-full rounded-[var(--radius-xs)] bg-[var(--color-primary)]"
            initial={false}
            animate={{ width: `${clamped}%` }}
            transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
          />
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={SPRING}
            className="overflow-hidden border-t border-[var(--color-outline-variant)]"
          >
            <ul className="divide-y divide-[var(--color-outline-variant)] px-4">
              {steps.map((step) => (
                <li key={step.id} className="py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-surface)] truncate">
                      {step.done ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      ) : step.indeterminate ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
                      ) : null}
                      <span className="truncate">{step.label}</span>
                    </span>
                    <span className="ember-data text-[var(--color-on-surface-variant)] shrink-0">
                      {step.meta}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)]">
                    <motion.div
                      className={`h-full rounded-[var(--radius-xs)] ${
                        step.done ? 'bg-[var(--color-success)]' : 'bg-[var(--color-primary)]'
                      }`}
                      initial={false}
                      animate={{ width: `${step.pct}%` }}
                      transition={{ duration: 0.18 }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

export default StudioUploadProgress;
