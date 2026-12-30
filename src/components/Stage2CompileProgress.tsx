import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Circle, Loader2 } from 'lucide-react';
import type { VideoFormat } from '../types/pipeline';

interface Stage2CompileProgressProps {
  topicCode: string;
  format: VideoFormat;
  learnedHookCount: number;
  commercial?: boolean;
}

const SECTIONS = [
  {
    id: 'research',
    title: '2A. Research Synthesis',
    detail: 'Extracting verifiable stats, source citations, and key learning pearls',
    activateAtMs: 0,
  },
  {
    id: 'payoff',
    title: '2B. Payoff & Send Trigger',
    detail: 'Drafting payoff-first thesis and Instagram Sends ÷ Reach line',
    activateAtMs: 2800,
  },
  {
    id: 'hooks',
    title: '2C. Hook Variants A / B / C',
    detail: 'Generating three single-variable opening hooks against retention rules',
    activateAtMs: 5600,
  },
  {
    id: 'beats',
    title: '2D. Timed Voiceover Beats',
    detail: 'Pacing beats to target WPM with proof shot before 5.0 s',
    activateAtMs: 8400,
  },
] as const;

export function Stage2CompileProgress({
  topicCode,
  format,
  learnedHookCount,
  commercial,
}: Stage2CompileProgressProps) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const start = Date.now();
    const id = window.setInterval(() => setElapsedMs(Date.now() - start), 200);
    return () => window.clearInterval(id);
  }, []);

  if (commercial) return (
    <section role="status" data-testid="stage2-compile-progress" className="ember-card p-6 flex items-center gap-4">
      <Loader2 className="size-5 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
      <div className="flex-1">
        <h2 className="font-semibold">Writing your {format === 'crosspost-65s' ? '65' : '30'}-second script…</h2>
        <p className="text-sm text-[var(--color-on-surface-variant)]">The script will include product facts, three alternative openings and timed narration.</p>
      </div>
      <span className="ember-data" aria-hidden="true">{Math.floor(elapsedMs/1000)}s</span>
    </section>
  );

  const activeIdx = Math.min(
    SECTIONS.length - 1,
    SECTIONS.reduce((acc, s, i) => (elapsedMs >= s.activateAtMs ? i : acc), 0),
  );
  const progressPct = Math.min(94, Math.round(((activeIdx + 0.55) / SECTIONS.length) * 100));

  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="stage2-compile-progress"
      className="ember-card overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 bg-[var(--color-surface-container-low)] border-b border-[var(--color-outline-variant)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <Loader2 className="size-4 text-[var(--color-primary-strong)] animate-spin shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--color-on-surface)]">
              Compiling Stage 2 brief & script for <span className="ember-data">#{topicCode}</span>
            </h2>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              {format === 'crosspost-65s' ? '62–68s Cross-Post Master' : '30s Four-Beat Rapid'} · Applying{' '}
              {learnedHookCount} learned hook {learnedHookCount === 1 ? 'formula' : 'formulas'}
            </p>
          </div>
        </div>
        <span className="ember-badge ember-badge-neutral ember-data shrink-0">
          {(elapsedMs / 1000).toFixed(1)}s
        </span>
      </div>

      {/* Segmented progress track */}
      <div className="h-1 w-full bg-[var(--color-surface-container-high)]">
        <motion.div
          className="h-full bg-[var(--color-primary)]"
          initial={{ width: '10%' }}
          animate={{ width: `${progressPct}%` }}
          transition={{ duration: 0.35, ease: [0.2, 0, 0, 1] }}
        />
      </div>

      <ol className="divide-y divide-[var(--color-outline-variant)]">
        {SECTIONS.map((sec, idx) => {
          const isDone = idx < activeIdx;
          const isActive = idx === activeIdx;
          return (
            <li key={sec.id} className="px-6 py-4 flex items-start gap-3">
              <span className="mt-0.5 shrink-0" aria-hidden="true">
                {isDone ? (
                  <CheckCircle2 className="size-4 text-[var(--color-success)]" />
                ) : isActive ? (
                  <Loader2 className="size-4 text-[var(--color-primary-strong)] animate-spin" />
                ) : (
                  <Circle className="size-4 text-[var(--color-outline)]" />
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p
                    className={`text-sm font-semibold ${
                      isActive || isDone
                        ? 'text-[var(--color-on-surface)]'
                        : 'text-[var(--color-on-surface-variant)]'
                    }`}
                  >
                    {sec.title}
                  </p>
                  <span
                    className={`ember-badge ${
                      isDone
                        ? 'ember-badge-success'
                        : isActive
                          ? 'ember-badge-brand'
                          : 'ember-badge-neutral'
                    }`}
                  >
                    {isDone ? 'Drafted' : isActive ? 'Generating…' : 'Queued'}
                  </span>
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)]">{sec.detail}</p>
                {isActive && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1" aria-hidden="true">
                    <div className="h-2.5 rounded bg-[var(--color-surface-container-high)] animate-pulse" />
                    <div className="h-2.5 rounded bg-[var(--color-surface-container-high)] animate-pulse" />
                    <div className="h-2.5 w-2/3 rounded bg-[var(--color-surface-container-high)] animate-pulse" />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
