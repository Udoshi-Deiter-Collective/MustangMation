import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import type { ResearchCitation, ResearchStat } from '../types/pipeline';
import {
  applyCitationEdit,
  citationHref,
  citationMeta,
  citationRowKeys,
  MAX_CITATIONS_PER_STAT,
  originBadgeText,
  validateCitationInput,
  type CitationEdit,
  type CitationErrors,
  type CitationInput,
} from '../utils/citations';
import { announce } from '../utils/announce';

interface CitationEditorProps {
  stat: ResearchStat;
  index: number;
  groundingStatus: 'grounded' | 'no_sources' | 'not_available' | null;
  /**
   * Receives one validated, fully attributed edit for this stat, keyed by citation identity (never by position).
   * Returns an error message when the edit could not be applied, otherwise null. Absent = read-only.
   */
  onEdit?: (edit: CitationEdit, toast: string) => string | null;
  /** Display name stamped on sources the editor adds. */
  byLabel?: string;
}

const EMPTY: CitationInput = { url: '', title: '', date: '', dateKind: 'accessed' };

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

type EditTarget = { kind: 'new' } | { kind: 'replace'; target: ResearchCitation };

export function CitationEditor({ stat, index, groundingStatus, onEdit, byLabel }: CitationEditorProps) {
  const uid = useId();
  const citations = stat.citations ?? [];
  const rowKeys = citationRowKeys(citations);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [form, setForm] = useState<CitationInput>(EMPTY);
  const [errors, setErrors] = useState<CitationErrors>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  // Where focus lands after the form closes or a source is removed: 'add' or the Nth row's replace button.
  const pendingFocus = useRef<'add' | number | null>(null);
  const readOnly = !onEdit;
  const unsourced = citations.length === 0;

  useEffect(() => {
    const want = pendingFocus.current;
    if (want === null || editing !== null) return;
    pendingFocus.current = null;
    const frame = requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const add = root.querySelector<HTMLElement>('[data-testid="citation-add"]');
      if (want === 'add') {
        add?.focus();
        return;
      }
      const replaces = root.querySelectorAll<HTMLElement>('[data-cite-action="replace"]');
      (replaces[want] ?? add)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, citations.length]);

  useEffect(() => {
    if (editing === null) return;
    const frame = requestAnimationFrame(() => urlRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  const close = (opener: 'add' | number) => {
    pendingFocus.current = opener;
    setEditing(null);
  };

  const open = (target: EditTarget) => {
    setForm(target.kind === 'replace'
      ? { url: target.target.url, title: target.target.title, date: target.target.date, dateKind: target.target.dateKind }
      : { ...EMPTY, date: today() });
    setErrors({});
    setEditing(target);
  };

  const save = () => {
    if (!onEdit || editing === null) return;
    const found = validateCitationInput(form);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      announce(Object.values(found)[0] ?? 'Check the highlighted fields.', 'assertive', Date.now(), { allowRepeat: true });
      return;
    }
    const next: ResearchCitation = {
      url: form.url.trim(),
      title: form.title.trim(),
      date: form.date,
      dateKind: form.dateKind,
      origin: 'editor',
      addedByLabel: (byLabel ?? '').slice(0, 120) || undefined,
    };
    const edit: CitationEdit = editing.kind === 'new'
      ? { kind: 'add', citation: next }
      : { kind: 'replace', target: editing.target, citation: next };
    // Check against what is on screen first so the error lands on the form, then let the owner apply it.
    const local = applyCitationEdit(citations, edit);
    const error = local.ok ? onEdit(edit, 'Source saved.') : local.error;
    if (error) {
      setErrors({ url: error });
      announce(error, 'assertive', Date.now(), { allowRepeat: true });
      return;
    }
    close(openerIndex());
  };

  const openerIndex = (): 'add' | number => {
    if (editing === null || editing.kind === 'new') return 'add';
    const at = citations.findIndex((c) => c === editing.target || c.url === editing.target.url);
    return at >= 0 ? at : 'add';
  };

  const remove = (target: ResearchCitation, at: number) => {
    if (!onEdit || editing !== null) return;
    // After removal the next citation slides into this index; with none left the effect falls back to 'Add source'.
    pendingFocus.current = at;
    const remaining = citations.length - 1;
    onEdit({ kind: 'remove', target }, remaining === 0 ? `Source removed. ${stat.label} is now unsourced.` : 'Source removed.');
  };

  const field = (key: 'url' | 'title' | 'date') => `${uid}-${key}`;
  const err = (key: 'url' | 'title' | 'date') => errors[key];

  return (
    <div ref={rootRef} className="mt-3 space-y-2">
      {citations.map((c, i) => {
        const href = citationHref(c.url);
        return (
          <div key={rowKeys[i]} data-testid="citation-row" className="text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline break-words">
                    {c.title}
                    <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                  </a>
                ) : (
                  <span className="break-words">{c.title}</span>
                )}
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  {citationMeta(c)} · <span className="ember-badge ember-badge-neutral">{originBadgeText(c)}</span>
                </p>
              </div>
              {!readOnly && (
                <div className="flex shrink-0">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-cite-action="replace"
                    aria-label={`Replace source for ${stat.label}`}
                    disabled={editing !== null}
                    onClick={() => open({ kind: 'replace', target: c })}
                  >
                    <Pencil className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Remove source for ${stat.label}`}
                    disabled={editing !== null}
                    onClick={() => remove(c, i)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}

      {unsourced && (
        <div data-testid="stat-unsourced" className="space-y-1">
          <span className="ember-badge ember-badge-warning">
            <TriangleAlert className="size-3" aria-hidden="true" /> Unsourced
          </span>
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            No source yet. You can still sign off, and the sign-off will record that this was accepted without one.
          </p>
          {groundingStatus === 'no_sources' && (
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Search found no sources for this stat. Add one or leave it unsourced.
            </p>
          )}
        </div>
      )}

      {!readOnly && editing === null && citations.length < MAX_CITATIONS_PER_STAT && (
        <button type="button" data-testid="citation-add" className="btn btn-outline btn-sm" onClick={() => open({ kind: 'new' })}>
          <Plus className="size-4" aria-hidden="true" /> Add source
        </button>
      )}

      {!readOnly && editing !== null && (
        <div role="group" aria-labelledby={`${uid}-heading`} className="border-t border-[var(--color-outline-variant)] pt-3">
        <p id={`${uid}-heading`} className="field-label">Source for {stat.label}</p>
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close(openerIndex());
            }
          }}
        >
          <p id={`${uid}-help`} className="field-helper">
            Use a source you have opened and read. Search results are suggestions, not proof.
          </p>
          <div>
            <label htmlFor={field('url')} className="field-label">URL</label>
            <input
              id={field('url')}
              ref={urlRef}
              type="url"
              className="field-input"
              placeholder="https://"
              value={form.url}
              aria-invalid={err('url') ? true : undefined}
              aria-describedby={err('url') ? `${field('url')}-err` : `${uid}-help`}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
            />
            {err('url') && <p id={`${field('url')}-err`} className="field-helper text-[var(--color-error)]">{err('url')}</p>}
          </div>
          <div>
            <label htmlFor={field('title')} className="field-label">Publisher or page title</label>
            <input
              id={field('title')}
              type="text"
              className="field-input"
              value={form.title}
              aria-invalid={err('title') ? true : undefined}
              aria-describedby={err('title') ? `${field('title')}-err` : undefined}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
            {err('title') && <p id={`${field('title')}-err`} className="field-helper text-[var(--color-error)]">{err('title')}</p>}
          </div>
          <div>
            <label htmlFor={field('date')} className="field-label">Date</label>
            <input
              id={field('date')}
              type="date"
              className="field-input"
              value={form.date}
              aria-invalid={err('date') ? true : undefined}
              aria-describedby={err('date') ? `${field('date')}-err` : undefined}
              onChange={(e) => setForm({ ...form, date: e.target.value })}
            />
            {err('date') && <p id={`${field('date')}-err`} className="field-helper text-[var(--color-error)]">{err('date')}</p>}
          </div>
          <fieldset className="flex gap-4">
            <legend className="field-label">Date type</legend>
            {(['published', 'accessed'] as const).map((kind) => (
              <label key={kind} className="inline-flex items-center gap-1 text-sm">
                <input
                  type="radio"
                  name={`${uid}-kind`}
                  checked={form.dateKind === kind}
                  onChange={() => setForm({ ...form, dateKind: kind })}
                />
                {kind === 'published' ? 'Published' : 'Accessed'}
              </label>
            ))}
          </fieldset>
          <div className="flex gap-2">
            <button type="submit" className="btn btn-secondary btn-sm">Save source</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => close(openerIndex())}>Cancel</button>
          </div>
        </form>
        </div>
      )}
    </div>
  );
}
