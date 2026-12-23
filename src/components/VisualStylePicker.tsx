import { useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { STYLE_NAME_MAX, STYLE_PROMPT_MAX, type VisualStyle, type VisualStyleSnapshot } from '../types/visualStyle';
import { FLAT_STYLE, defaultStyleOf } from '../data/visualStyles';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { createVisualStyle, deleteVisualStyle, fetchVisualStyles, setDefaultVisualStyle, updateVisualStyle } from '../utils/visualStylesApi';
import { ErrorReference } from './ErrorReference';

interface VisualStylePickerProps {
  /** Style id for the next storyboard; null = the account's default. */
  value: string | null;
  onChange: (styleId: string | null) => void;
  /** The style the current storyboard was written for; undefined when there is no storyboard. */
  storyboardStyle?: VisualStyleSnapshot;
  hasStoryboard: boolean;
}

interface Draft { id: string | null; name: string; prompt: string }

export function VisualStylePicker({ value, onChange, storyboardStyle, hasStoryboard }: VisualStylePickerProps) {
  const [styles, setStyles] = useState<VisualStyle[] | null>(null);
  const [managing, setManaging] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);

  useEffect(() => {
    let active = true;
    fetchVisualStyles().then((next) => { if (active) setStyles(next); })
      .catch((err: unknown) => { if (active) setError(toErrorNotice(err, 'Could not load your styles.')); });
    return () => { active = false; };
  }, []);

  // A style deleted since it was picked falls back to the default, which is also what the list then shows.
  const missing = styles !== null && value !== null && !styles.some((s) => s.id === value);
  useEffect(() => {
    if (missing) onChange(null);
  }, [missing, onChange]);

  async function save(work: () => Promise<VisualStyle[]>, fallback: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      setStyles(next);
      return true;
    } catch (err) {
      setError(toErrorNotice(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const list = styles ?? [];
  const selected = list.find((s) => s.id === value) ?? defaultStyleOf(list);
  const current = hasStoryboard ? storyboardStyle ?? FLAT_STYLE : null;
  // Compared on the wording too, so editing a style shows that the storyboard still has the old one.
  const differs = styles !== null && current !== null && (current.id !== selected.id || current.prompt !== selected.prompt);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[240px]">
          <label htmlFor="visual-style" className="field-label text-xs mb-1">Visual style</label>
          <select id="visual-style" className="field-select" value={selected.id} disabled={styles === null} onChange={(e) => onChange(e.target.value)}>
            {styles === null && <option value={selected.id}>Loading styles…</option>}
            {list.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isDefault ? ' (default)' : ''}</option>)}
          </select>
        </div>
        <button type="button" className="btn btn-outline" aria-expanded={managing} onClick={() => setManaging((v) => !v)}>
          {managing ? 'Close styles' : 'Manage styles'}
        </button>
      </div>
      {styles !== null && <p className="text-xs text-[var(--color-on-surface-variant)]">{selected.prompt}</p>}
      {differs && current && (
        <p role="status" data-testid="style-differs" className="ember-alert ember-alert-info text-sm">
          This storyboard was written for “{current.name}”. Regenerate it to use “{selected.name}”.
        </p>
      )}
      {error && <p role="alert" className="text-xs font-medium text-[var(--color-error)]">{error.message} <ErrorReference correlationId={error.correlationId} /></p>}

      {managing && styles !== null && (
        <div data-testid="style-manager" className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-4 space-y-4">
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
