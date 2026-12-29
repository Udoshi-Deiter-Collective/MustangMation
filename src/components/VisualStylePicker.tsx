import { useState } from 'react';
import { Loader2, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { STYLE_NAME_MAX, STYLE_PROMPT_MAX, type VisualStyleSnapshot } from '../types/visualStyle';
import { defaultStyleOf } from '../data/visualStyles';
import type { VisualStyles } from '../hooks/useVisualStyles';
import { createVisualStyle, deleteVisualStyle, setDefaultVisualStyle, updateVisualStyle } from '../utils/visualStylesApi';
import { ErrorReference } from './ErrorReference';

interface VisualStylePickerProps {
  library: VisualStyles;
  /** The style saved on this video; null = the account's default. */
  value: VisualStyleSnapshot | null;
  onChange: (style: VisualStyleSnapshot) => void;
  /** Clips are being made in the current style. */
  locked: boolean;
}

interface Draft { id: string | null; name: string; prompt: string }

export function VisualStylePicker({ library, value, onChange, locked }: VisualStylePickerProps) {
  const { styles, busy, error, save } = library;
  const [managing, setManaging] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const list = styles ?? [];
  const listed = value ? list.find((s) => s.id === value.id) : undefined;
  // The video keeps its own copy, so a style edited or deleted later does not change it unasked.
  const selected = value ?? defaultStyleOf(list);
  const choose = (style: VisualStyleSnapshot) => onChange({ id: style.id, name: style.name, prompt: style.prompt });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[240px]">
          <label htmlFor="visual-style" className="field-label text-xs mb-1">Video style</label>
          <select id="visual-style" className="field-select" value={selected.id} disabled={styles === null || locked}
            onChange={(e) => { const next = list.find((s) => s.id === e.target.value); if (next) choose(next); }}>
            {styles === null && <option value={selected.id}>Loading styles…</option>}
            {value && styles !== null && !listed && <option value={value.id}>{value.name} (deleted)</option>}
            {list.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isDefault ? ' (default)' : ''}</option>)}
          </select>
        </div>
        <button type="button" className="btn btn-outline" aria-expanded={managing} onClick={() => setManaging((v) => !v)}>
          {managing ? 'Close styles' : 'Manage styles'}
        </button>
      </div>
      {styles !== null && <p className="text-xs text-[var(--color-on-surface-variant)]">{selected.prompt}</p>}
      {value && listed && listed.prompt !== value.prompt && (
        <div role="status" data-testid="style-edited" className="ember-alert ember-alert-info flex-wrap items-center justify-between gap-3 text-sm">
          <p>“{value.name}” was edited after it was chosen for this video.</p>
          <button type="button" className="btn btn-outline btn-sm" disabled={locked} onClick={() => choose(listed)}>Use the new wording</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs font-medium text-[var(--color-error)]">{error.message} <ErrorReference correlationId={error.correlationId} /></p>}

      {managing && styles !== null && (
        <div data-testid="style-manager" className="studio-well rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-4 space-y-4">
          <ul className="divide-y divide-[var(--color-outline-variant)]">
            {list.map((s) => (
              <li key={s.id} className="py-3 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                    {s.name}
                    {s.isDefault && <span className="ember-badge ember-badge-success ml-2">Default</span>}
                    {s.builtin && <span className="ember-badge ml-2">Built in</span>}
                  </p>
                  <p className="text-xs text-[var(--color-on-surface-variant)]">{s.prompt}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!s.isDefault && (
                    <button type="button" className="btn btn-outline btn-sm" disabled={busy} aria-label={`Make ${s.name} the default`}
                      onClick={() => void save(() => setDefaultVisualStyle(s.id), 'Could not change the default style.')}>
                      <Star className="size-3.5" aria-hidden="true" />Make default
                    </button>
                  )}
                  {!s.builtin && deleting !== s.id && (
                    <>
                      <button type="button" className="btn btn-outline btn-sm" disabled={busy} aria-label={`Edit ${s.name}`} onClick={() => setDraft({ id: s.id, name: s.name, prompt: s.prompt })}>
                        <Pencil className="size-3.5" aria-hidden="true" />Edit
                      </button>
                      <button type="button" className="btn btn-outline btn-sm" disabled={busy} aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s.id)}>
                        <Trash2 className="size-3.5" aria-hidden="true" />Delete
                      </button>
                    </>
                  )}
                  {deleting === s.id && (
                    <>
                      <span className="text-xs text-[var(--color-on-surface)]">Delete this style?</span>
                      <button type="button" className="btn btn-outline btn-sm text-[var(--color-error)]" disabled={busy}
                        onClick={() => void save(() => deleteVisualStyle(s.id), 'Could not delete the style.').then(() => setDeleting(null))}>
                        Delete style
                      </button>
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => setDeleting(null)}>Keep it</button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {draft === null ? (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setDraft({ id: null, name: '', prompt: '' })}>
              <Plus className="size-3.5" aria-hidden="true" />Add a style
            </button>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const body = { name: draft.name.trim(), prompt: draft.prompt.trim() };
                const { id } = draft;
                void save(() => (id === null ? createVisualStyle(body) : updateVisualStyle(id, body)), 'Could not save the style.')
                  .then((ok) => { if (ok) setDraft(null); });
              }}
            >
              <div>
                <label htmlFor="style-name" className="field-label text-xs mb-1">Style name</label>
                <input id="style-name" className="field-input" required maxLength={STYLE_NAME_MAX} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div>
                <label htmlFor="style-prompt" className="field-label text-xs mb-1">How it should look</label>
                <textarea id="style-prompt" className="field-textarea text-sm" rows={3} required maxLength={STYLE_PROMPT_MAX} value={draft.prompt}
                  placeholder="1980s watercolour storybook, soft edges, muted earth tones" onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
              </div>
              <div className="flex gap-2">
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !draft.name.trim() || !draft.prompt.trim()}>
                  {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}Save style
                </button>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setDraft(null)}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
