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
