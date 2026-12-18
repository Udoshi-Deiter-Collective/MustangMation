import { useId, useState } from 'react';
import { ExternalLink, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import type { ResearchCitation, ResearchStat } from '../types/pipeline';
import {
  citationHref,
  citationMeta,
  MAX_CITATIONS_PER_STAT,
  originBadgeText,
  validateCitationInput,
  type CitationErrors,
  type CitationInput,
} from '../utils/citations';

interface CitationEditorProps {
  stat: ResearchStat;
  index: number;
  groundingStatus: 'grounded' | 'no_sources' | 'not_available' | null;
  /** Receives the validated, fully attributed citations for this stat. Absent = read-only. */
  onChange?: (citations: ResearchCitation[], toast: string) => void;
  /** Display name stamped on sources the editor adds. */
  byLabel?: string;
}

const EMPTY: CitationInput = { url: '', title: '', date: '', dateKind: 'accessed' };

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function CitationEditor({ stat, index, groundingStatus, onChange, byLabel }: CitationEditorProps) {
  const uid = useId();
  const citations = stat.citations ?? [];
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [form, setForm] = useState<CitationInput>(EMPTY);
  const [errors, setErrors] = useState<CitationErrors>({});
  const readOnly = !onChange;
  const unsourced = citations.length === 0;

  const open = (target: number | 'new') => {
    const existing = target === 'new' ? null : citations[target];
    setForm(existing
      ? { url: existing.url, title: existing.title, date: existing.date, dateKind: existing.dateKind }
      : { ...EMPTY, date: today() });
    setErrors({});
    setEditing(target);
  };

  const save = () => {
    if (!onChange || editing === null) return;
    const found = validateCitationInput(form);
    if (Object.keys(found).length > 0) {
      setErrors(found);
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
    const list = editing === 'new' ? [...citations, next] : citations.map((c, i) => (i === editing ? next : c));
    onChange(list, 'Source saved.');
    setEditing(null);
  };

  const remove = (i: number) => {
    if (!onChange) return;
    const list = citations.filter((_, j) => j !== i);
    onChange(list, list.length === 0 ? `Source removed. ${stat.label} is now unsourced.` : 'Source removed.');
  };

  const field = (key: 'url' | 'title' | 'date') => `${uid}-${key}`;
  const err = (key: 'url' | 'title' | 'date') => errors[key];

  return (
    <div className="mt-3 space-y-2">
      {citations.map((c, i) => {
        const href = citationHref(c.url);
        return (
          <div key={i} data-testid="citation-row" className="text-sm">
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
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Replace source for ${stat.label}`} onClick={() => open(i)}>
                    <Pencil className="size-4" aria-hidden="true" />
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove source for ${stat.label}`} onClick={() => remove(i)}>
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
        <button type="button" data-testid="citation-add" className="btn btn-outline btn-sm" onClick={() => open('new')}>
          <Plus className="size-4" aria-hidden="true" /> Add source
        </button>
      )}

      {!readOnly && editing !== null && (
        <form
          className="space-y-3 border-t border-[var(--color-outline-variant)] pt-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <p id={`${uid}-help`} className="field-helper">
            Use a source you have opened and read. Search results are suggestions, not proof.
          </p>
          <div>
            <label htmlFor={field('url')} className="field-label">URL</label>
            <input
              id={field('url')}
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
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
