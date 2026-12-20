import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, RotateCcw, Sparkles } from 'lucide-react';
import type { HookVariant } from '../types/pipeline';
import { findBannedTerms } from '../utils/qaValidator';

interface Stage2HookComparisonProps {
  variants: HookVariant[];
  selectedHookId: 'a' | 'b' | 'c';
  targetWpm: number;
  banList: string[];
  onSelectHook: (id: 'a' | 'b' | 'c') => void;
}

interface HookMetrics {
  id: 'a' | 'b' | 'c';
  shortLabel: string;
  label: string;
  words: number;
  spokenSec: number;
  hasConcreteNumber: boolean;
  hasQuestion: boolean;
  bannedHits: string[];
  score: number;
  cueLabel: string;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function scoreHook(variant: HookVariant, targetWpm: number, banList: string[]): HookMetrics {
  const words = countWords(variant.line);
  const wpm = Math.max(targetWpm || 160, 100);
  const spokenSec = Number(((words / wpm) * 60).toFixed(1));
  const hasConcreteNumber = /[$%]|\b\d+/.test(variant.line);
  const hasQuestion = variant.line.includes('?');
  const bannedHits = findBannedTerms([variant.line], banList);

  let score = 0;
  if (spokenSec <= 3.0) score += 3;
  else if (spokenSec <= 3.8) score += 1;
  if (hasConcreteNumber) score += 2;
  if (hasQuestion) score += 1;
  if (bannedHits.length === 0) score += 3;
  else score -= 5;
  if (words >= 6 && words <= 14) score += 1;

  const cueParts: string[] = [];
  if (hasConcreteNumber) cueParts.push('Specific figure');
  if (hasQuestion) cueParts.push('Open question');
  const cueLabel = cueParts.length > 0 ? cueParts.join(' + ') : 'Statement';

  return {
    id: variant.id,
    shortLabel: `Hook ${variant.id.toUpperCase()}`,
    label: variant.label,
    words,
    spokenSec,
    hasConcreteNumber,
    hasQuestion,
    bannedHits,
    score,
    cueLabel,
  };
}

export function Stage2HookComparison({
  variants,
  selectedHookId,
  targetWpm,
  banList,
  onSelectHook,
}: Stage2HookComparisonProps) {
  const [open, setOpen] = useState(true);
  const [showSame, setShowSame] = useState(false);
  const [previousHookId, setPreviousHookId] = useState<'a' | 'b' | 'c' | null>(null);

  const evaluated = useMemo(
    () => variants.map((v) => scoreHook(v, targetWpm, banList)),
    [variants, targetWpm, banList],
  );

  if (evaluated.length < 2) return null;

  const recommended = [...evaluated].sort((a, b) => b.score - a.score || a.spokenSec - b.spokenSec)[0];

  const minSec = Math.min(...evaluated.map((e) => e.spokenSec));
  const fastestWinners = evaluated.filter((e) => e.spokenSec === minSec);
  const minWords = Math.min(...evaluated.map((e) => e.words));
  const shortestWinners = evaluated.filter((e) => e.words === minWords);

  const rows = [
    {
      id: 'spoken',
      label: 'Est. spoken lead (≤3.0 s target)',
      values: Object.fromEntries(evaluated.map((e) => [e.id, `${e.spokenSec.toFixed(1)}s`])),
      winnerId: fastestWinners.length === 1 ? fastestWinners[0].id : null,
      reason: fastestWinners.length === 1 ? 'Clears 3s hold window fastest' : undefined,
    },
    {
      id: 'words',
      label: 'Word count (6–14 ideal)',
      values: Object.fromEntries(evaluated.map((e) => [e.id, `${e.words} words`])),
      winnerId: shortestWinners.length === 1 ? shortestWinners[0].id : null,
      reason: shortestWinners.length === 1 ? 'Tightest phrasing' : undefined,
    },
    {
      id: 'cue',
      label: 'Curiosity / proof cue',
      values: Object.fromEntries(evaluated.map((e) => [e.id, e.cueLabel])),
      winnerId:
        evaluated.filter((e) => e.hasConcreteNumber).length === 1
          ? evaluated.find((e) => e.hasConcreteNumber)!.id
          : null,
      reason: 'Concrete figure anchors frame-1 proof',
    },
    {
      id: 'ban',
      label: 'Ban-list compliance',
      values: Object.fromEntries(
        evaluated.map((e) => [e.id, e.bannedHits.length === 0 ? 'Clean' : `${e.bannedHits.length} hit`]),
      ),
      winnerId:
        evaluated.some((e) => e.bannedHits.length > 0) && evaluated.filter((e) => e.bannedHits.length === 0).length === 1
          ? evaluated.find((e) => e.bannedHits.length === 0)!.id
          : null,
      reason: undefined,
    },
  ];

  const diffRows = rows.filter((row) => new Set(Object.values(row.values)).size > 1);
  const sameRows = rows.filter((row) => new Set(Object.values(row.values)).size <= 1);

  const choose = (id: 'a' | 'b' | 'c') => {
    if (id === selectedHookId) return;
    setPreviousHookId(selectedHookId);
    onSelectHook(id);
  };

  return (
    <div
      data-testid="hook-comparison"
      className="ember-card overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[var(--color-surface-container-low)] border-b border-[var(--color-outline-variant)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="inline-flex flex-wrap items-center gap-2 text-left min-w-0 cursor-pointer"
        >
          {open ? (
            <ChevronDown className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
          )}
          <Sparkles className="size-4 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
          <span className="text-sm font-semibold text-[var(--color-on-surface)]">
            Hook Rubric Comparison
          </span>
          <span className="ember-badge ember-badge-brand">
            Pick: {recommended.shortLabel}
          </span>
        </button>

        <div className="flex items-center gap-2">
          {previousHookId && previousHookId !== selectedHookId && (
            <button
              type="button"
              onClick={() => {
                onSelectHook(previousHookId);
                setPreviousHookId(null);
              }}
              className="btn btn-ghost btn-sm"
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Undo swap
            </button>
          )}
          {selectedHookId !== recommended.id && (
            <button
              type="button"
              onClick={() => choose(recommended.id)}
              className="btn btn-outline btn-sm"
            >
              Use {recommended.shortLabel}
            </button>
          )}
        </div>
      </div>

      {open && (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="ember-table-head h-10">
                <th scope="col" className="py-2 pl-5 pr-3">Criterion</th>
                {evaluated.map((item) => (
                  <th key={item.id} scope="col" className="py-2 px-3">
                    <div className="inline-flex flex-wrap items-center gap-1.5">
                      <span title={item.label} className="whitespace-nowrap">{item.shortLabel}</span>
                      {selectedHookId === item.id && (
                        <span className="ember-badge ember-badge-success min-h-[18px] px-1.5 text-[10px]">
                          In use
                        </span>
                      )}
                      {recommended.id === item.id && selectedHookId !== item.id && (
                        <span className="ember-badge ember-badge-brand min-h-[18px] px-1.5 text-[10px]">
                          Pick
                        </span>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {diffRows.map((row) => (
                <tr key={row.id} className="ember-table-row">
                  <th scope="row" className="py-2.5 pl-5 pr-3 font-semibold text-[var(--color-on-surface)]">
                    {row.label}
                  </th>
                  {evaluated.map((item) => {
                    const isWinner = row.winnerId === item.id;
                    return (
                      <td key={item.id} className="py-2.5 px-3 ember-data text-[var(--color-on-surface)]">
                        <span className="inline-flex items-center gap-1 font-medium">
                          {isWinner && (
                            <Check className="size-3.5 text-[var(--color-success)] shrink-0" aria-hidden="true" />
                          )}
                          {row.values[item.id]}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {sameRows.length > 0 && showSame && sameRows.map((row) => (
                <tr key={row.id} className="ember-table-row bg-[var(--color-surface-container-low)]/60">
                  <th scope="row" className="py-2 pl-5 pr-3 font-medium text-[var(--color-on-surface-variant)]">
                    {row.label}
                  </th>
                  {evaluated.map((item) => (
                    <td key={item.id} className="py-2 px-3 ember-data text-[var(--color-on-surface-variant)]">
                      {row.values[item.id]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>

          {sameRows.length > 0 && (
            <div className="px-5 py-2.5 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex items-center justify-between gap-2 text-xs text-[var(--color-on-surface-variant)]">
              <span>
                Same across all hooks: {sameRows.map((r) => `${r.label} (${Object.values(r.values)[0]})`).join(' · ')}
              </span>
              <button
                type="button"
                onClick={() => setShowSame((v) => !v)}
                className="ember-link font-semibold shrink-0 cursor-pointer"
              >
                {showSame ? 'Hide identical rows' : `Show ${sameRows.length} identical`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
