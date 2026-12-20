import { AlertTriangle, Check, X } from 'lucide-react';
import type { ConflictDraft } from '../utils/workspaceSync';

interface ConflictDraftsPanelProps {
  drafts: ConflictDraft[];
  onReapply: (id: string) => void;
  onDiscard: (id: string) => void;
}

const PREVIEW_LIMIT = 400;

function previewText(value: unknown): string {
  if (value === undefined) return '(none)';
  if (typeof value === 'string') return value.length > PREVIEW_LIMIT ? `${value.slice(0, PREVIEW_LIMIT)}…` : value;
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}…` : text;
}

function reasonMeta(draft: ConflictDraft): { badge: string; tone: string; text: string } {
  if (draft.reason === 'conflict') {
    return { badge: 'Concurrent edit', tone: 'ember-badge-warning', text: 'Changed by someone else' };
  }
  if (draft.reason === 'deleted') {
    return { badge: 'Deleted', tone: 'ember-badge-error', text: 'Deleted by someone else' };
  }
  return {
    badge: 'Not saved',
    tone: 'ember-badge-error',
    text: `Not saved: ${draft.message ?? 'the server rejected this change'}`,
  };
}

export function ConflictDraftsPanel({ drafts, onReapply, onDiscard }: ConflictDraftsPanelProps) {
  if (drafts.length === 0) return null;
  return (
    <section
      role="region"
      aria-label="Changes not saved"
      data-testid="conflict-drafts"
      className="ember-card border-2 border-[var(--color-on-warning-container)] mb-6 overflow-hidden"
    >
      <div className="flex items-start gap-3 px-5 py-4 bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] border-b border-[var(--color-outline-variant)]">
        <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{`Changes not saved (${drafts.length})`}</h2>
          <p className="text-xs mt-0.5 opacity-90">
            Someone else changed these fields while you were editing. Compare each hunk below — re-apply your version to overwrite theirs, or discard it.
          </p>
        </div>
      </div>

      <ul className="divide-y divide-[var(--color-outline-variant)]">
        {drafts.map((draft) => {
          const meta = reasonMeta(draft);
          return (
            <li
              key={draft.id}
              data-testid="conflict-draft"
              data-kind={draft.kind}
              data-item-id={String(draft.itemId)}
              data-field={draft.field}
              className="p-5 space-y-3 bg-[var(--color-surface)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--color-on-surface)] break-words">
                    {`${draft.label} · ${draft.fieldLabel}`}
                  </p>
                  <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">{meta.text}</p>
                </div>
                <span className={`ember-badge ${meta.tone} shrink-0`}>{meta.badge}</span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] border-l-2 border-l-[var(--color-outline)] bg-[var(--color-surface-container-low)] p-3 space-y-1">
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">− Current version</p>
                  <pre className="text-xs font-sans text-[var(--color-on-surface)] whitespace-pre-wrap break-words leading-5">
                    {previewText(draft.theirs)}
                  </pre>
                </div>
                <div className="min-w-0 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] border-l-2 border-l-[var(--color-primary)] bg-[var(--color-surface)] p-3 space-y-1">
                  <p className="ember-overline text-[var(--color-primary-strong)]">+ Your version</p>
                  <pre className="text-xs font-sans text-[var(--color-on-surface)] whitespace-pre-wrap break-words leading-5">
                    {previewText(draft.yours)}
                  </pre>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(draft.reason !== 'deleted' || draft.field === '*' || draft.yours !== undefined) && (
                  <button
                    type="button"
                    data-testid="reapply-draft"
                    aria-label={`Re-apply my change to ${draft.label} ${draft.fieldLabel}`}
                    className="btn btn-secondary btn-sm"
                    onClick={() => onReapply(draft.id)}
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    Re-apply mine
                  </button>
                )}
                <button
                  type="button"
                  data-testid="discard-draft"
                  aria-label={`Discard my change to ${draft.label} ${draft.fieldLabel}`}
                  className="btn btn-outline btn-sm"
                  onClick={() => onDiscard(draft.id)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                  Discard
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
