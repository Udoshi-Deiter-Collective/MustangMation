import type { ResearchCitation, ResearchStat } from '../types/pipeline';
import { citationSchema } from './workspaceSchema';

export const MAX_CITATIONS_PER_STAT = 10;
export const MAX_URL_UI = 2_000;

export interface CitationInput {
  url: string;
  title: string;
  date: string;
  dateKind: 'published' | 'accessed';
}
export type CitationErrors = Partial<Record<'url' | 'title' | 'date', string>>;

const URL_ERROR = 'Enter a link that starts with http:// or https://.';
const URL_LONG = 'That link is too long. Use a shorter address (2,000 characters max).';
const TITLE_ERROR = 'Enter the publisher or page title.';
const DATE_ERROR = 'Pick a date.';

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Same rules as storage (citationSchema) with the UI-SPEC copy and the 2,000-char UI limit. */
export function validateCitationInput(input: CitationInput): CitationErrors {
  const errors: CitationErrors = {};
  const url = input.url.trim();
  if (url.length > MAX_URL_UI) errors.url = URL_LONG;
  if (!input.title.trim()) errors.title = TITLE_ERROR;
  if (!input.date) errors.date = DATE_ERROR;
  const parsed = citationSchema.safeParse({
    url,
    title: input.title.trim() || 'x',
    date: input.date || '1970-01-01',
    dateKind: input.dateKind,
    origin: 'editor',
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (key === 'url' && !errors.url) errors.url = url.length > MAX_URL_UI ? URL_LONG : URL_ERROR;
      if (key === 'title' && !errors.title) errors.title = TITLE_ERROR;
      if (key === 'date' && !errors.date) errors.date = DATE_ERROR;
    }
  }
  return errors;
}

function build(input: CitationInput, byLabel: string): ResearchCitation {
  return {
    url: input.url.trim(),
    title: input.title.trim(),
    date: input.date,
    dateKind: input.dateKind,
    origin: 'editor',
    addedByLabel: byLabel.slice(0, 120),
  };
}

export function addCitation(
  stats: ResearchStat[],
  statIndex: number,
  input: CitationInput,
  by: { byLabel: string },
): { stats: ResearchStat[]; error?: string } {
  const stat = stats[statIndex];
  if (!stat) return { stats, error: 'That stat no longer exists.' };
  const existing = stat.citations ?? [];
  if (existing.length >= MAX_CITATIONS_PER_STAT) {
    return { stats, error: `A stat can have at most ${MAX_CITATIONS_PER_STAT} sources.` };
  }
  const next = stats.map((s, i) => (i === statIndex ? { ...s, citations: [...existing, build(input, by.byLabel)] } : s));
  return { stats: next };
}

export function replaceCitation(
  stats: ResearchStat[],
  statIndex: number,
  citationIndex: number,
  input: CitationInput,
  by: { byLabel: string },
): { stats: ResearchStat[]; error?: string } {
  const existing = stats[statIndex]?.citations;
  if (!existing || !existing[citationIndex]) return { stats, error: 'That source no longer exists.' };
  const citations = existing.map((c, i) => (i === citationIndex ? build(input, by.byLabel) : c));
  return { stats: stats.map((s, i) => (i === statIndex ? { ...s, citations } : s)) };
}

export function removeCitation(stats: ResearchStat[], statIndex: number, citationIndex: number): ResearchStat[] {
  return stats.map((s, i) =>
    i === statIndex ? { ...s, citations: (s.citations ?? []).filter((_, j) => j !== citationIndex) } : s,
  );
}

/**
 * A citation's identity is its stored content, not its position, so an edit that was started on one
 * source can never land on a different one after the list shifts (a remove, or a sync from another editor).
 */
export function sameCitation(a: ResearchCitation, b: ResearchCitation): boolean {
  return (
    a.url === b.url &&
    a.title === b.title &&
    a.date === b.date &&
    a.dateKind === b.dateKind &&
    a.origin === b.origin &&
    (a.addedByLabel ?? '') === (b.addedByLabel ?? '') &&
    (a.resolvedFrom ?? '') === (b.resolvedFrom ?? '')
  );
}

/** Stable, unique React keys for citation rows: the URL plus its occurrence count (legacy data may repeat a URL). */
export function citationRowKeys(citations: readonly ResearchCitation[]): string[] {
  const seen = new Map<string, number>();
  return citations.map((c) => {
    const n = seen.get(c.url) ?? 0;
    seen.set(c.url, n + 1);
    return `${c.url}#${n}`;
  });
}

export type CitationEdit =
  | { kind: 'add'; citation: ResearchCitation }
  | { kind: 'replace'; target: ResearchCitation; citation: ResearchCitation }
  | { kind: 'remove'; target: ResearchCitation };

export const SOURCE_GONE = 'That source no longer exists.';
export const SOURCES_FULL = `A stat can have at most ${MAX_CITATIONS_PER_STAT} sources.`;
export const SOURCE_DUPLICATE = 'That source is already listed.';

export type CitationEditResult =
  | { ok: true; citations: ResearchCitation[] }
  | { ok: false; error: string; field?: 'url' };

/** Applies one add / replace / remove to a stat's citation list, matching the target by identity. Immutable. */
export function applyCitationEdit(citations: readonly ResearchCitation[], edit: CitationEdit): CitationEditResult {
  if (edit.kind === 'add') {
    if (citations.length >= MAX_CITATIONS_PER_STAT) return { ok: false, error: SOURCES_FULL };
    if (citations.some((c) => c.url === edit.citation.url)) return { ok: false, error: SOURCE_DUPLICATE, field: 'url' };
    return { ok: true, citations: [...citations, edit.citation] };
  }
  const at = citations.findIndex((c) => sameCitation(c, edit.target));
  if (at < 0) return { ok: false, error: SOURCE_GONE };
  if (edit.kind === 'remove') return { ok: true, citations: citations.filter((_, i) => i !== at) };
  if (citations.some((c, i) => i !== at && c.url === edit.citation.url)) {
    return { ok: false, error: SOURCE_DUPLICATE, field: 'url' };
  }
  return { ok: true, citations: citations.map((c, i) => (i === at ? edit.citation : c)) };
}

export const STAT_CHANGED = 'That stat changed while you were editing. Reopen the source and try again.';

export type StatCitationPatchResult = { ok: true; stats: ResearchStat[] } | { ok: false; error: string };

/**
 * Applies a citation edit to one stat of the LATEST research stats (not a render-time copy), so a concurrent
 * change to any other stat, or to another source of this stat, survives. The stat is matched by index and its
 * value + label: if the stat at that index is no longer the one the editor was looking at, nothing changes.
 */
export function patchStatCitations(
  stats: readonly ResearchStat[],
  statIndex: number,
  expected: Pick<ResearchStat, 'value' | 'label'>,
  edit: CitationEdit,
): StatCitationPatchResult {
  const stat = stats[statIndex];
  if (!stat || stat.value !== expected.value || stat.label !== expected.label) return { ok: false, error: STAT_CHANGED };
  const result = applyCitationEdit(stat.citations ?? [], edit);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, stats: stats.map((s, i) => (i === statIndex ? { ...s, citations: result.citations } : s)) };
}

export function sourcedSummary(stats: ResearchStat[]): { text: string; tone: 'warning' | 'success' } {
  const n = stats.filter((s) => (s.citations?.length ?? 0) > 0).length;
  return { text: `${n} of ${stats.length} stats have sources.`, tone: n < stats.length ? 'warning' : 'success' };
}

/** Render-time guard: only absolute http(s) URLs become links. */
export function citationHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function citationMeta(c: ResearchCitation): string {
  let host = '';
  try {
    host = new URL(c.url).hostname;
  } catch {
    host = '';
  }
  const d = /^\d{4}-\d{2}-\d{2}$/.test(c.date) ? dateFmt.format(new Date(`${c.date}T00:00:00Z`)) : c.date;
  const kind = c.dateKind === 'published' ? 'Published' : 'Accessed';
  return `${host} · ${kind} ${d}`;
}

export function originBadgeText(c: ResearchCitation): string {
  if (c.origin === 'grounding') return 'Search result';
  return c.addedByLabel ? `Added by ${c.addedByLabel}` : 'Added by an editor';
}
