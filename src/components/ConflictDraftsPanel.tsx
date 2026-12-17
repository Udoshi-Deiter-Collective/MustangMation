import { AlertTriangle } from 'lucide-react';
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

function reasonText(draft: ConflictDraft): string {
  if (draft.reason === 'conflict') return 'Changed by someone else';
  if (draft.reason === 'deleted') return 'Deleted by someone else';
  return `Not saved: ${draft.message ?? 'the server rejected this change'}`;
}

export function ConflictDraftsPanel({ drafts, onReapply, onDiscard }: ConflictDraftsPanelProps) {
  if (drafts.length === 0) return null;
  return (
    <section
      role="region"
      aria-label="Changes not saved"
      data-testid="conflict-drafts"
      className="ember-alert ember-alert-warning mb-6 flex-col items-stretch gap-3"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="size-4 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <h2 className="font-semibold">{`Changes not saved (${drafts.length})`}</h2>
          <p className="text-xs mt-1">
            Someone else changed these fields while you were editing. Your version is kept here — re-apply it to overwrite theirs, or discard it.
          </p>
        </div>
      </div>
      <ul className="space-y-3">
        {drafts.map((draft) => (
          <li
            key={draft.id}
            data-testid="conflict-draft"
            data-kind={draft.kind}
            data-item-id={String(draft.itemId)}
            data-field={draft.field}
            className="rounded border border-[var(--color-outline-variant)] p-3 space-y-2"
          >
            <p className="text-sm font-medium break-words">{`${draft.label} · ${draft.fieldLabel}`}</p>
            <p className="text-xs">{reasonText(draft)}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold">Your version</p>
                <pre className="text-xs whitespace-pre-wrap break-words">{previewText(draft.yours)}</pre>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold">Current version</p>
                <pre className="text-xs whitespace-pre-wrap break-words">{previewText(draft.theirs)}</pre>
              </div>
            </div>
            <div className="flex gap-2">
              {(draft.reason !== 'deleted' || draft.field === '*' || draft.yours !== undefined) && (
                <button
                  type="button"
                  data-testid="reapply-draft"
                  aria-label={`Re-apply my change to ${draft.label} ${draft.fieldLabel}`}
                  className="btn btn-outline btn-sm"
                  onClick={() => onReapply(draft.id)}
                >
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
                Discard
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
