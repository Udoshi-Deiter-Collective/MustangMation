import { claimFlagKey, quotePresent } from '../src/utils/claimLint';
import { citationSchema } from '../src/utils/workspaceSchema';
import type {
  ClaimFlag,
  ClaimLocation,
  PublishingPackage,
  ResearchCitation,
  ResearchGrounding,
  StoryboardScene,
} from '../src/types/pipeline';
import { mapAnnotationsToStats, type GroundingAnnotation } from './groundingMap';

const MAX_RESOLVE_URLS = 20;
const RESOLVE_CONCURRENCY = 4;
const RESOLVE_BUDGET_MS = 8_000;
const MAX_CITATIONS_PER_STAT = 10;
const MAX_CLAIM_FLAGS = 20;
const MAX_QUOTE = 200;
const MAX_TEXT = 400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function validCitation(candidate: unknown): ResearchCitation | null {
  const parsed = citationSchema.safeParse(candidate);
  return parsed.success ? (parsed.data as ResearchCitation) : null;
}

export interface AttachOptions {
  resolveRedirect: (url: string) => Promise<string>;
  /** UTC calendar date, YYYY-MM-DD. */
  today: string;
  provider: string;
  now?: () => string;
}

/** Resolves redirects with bounded concurrency and a total time budget; failures keep the original URL. */
async function resolveAll(urls: string[], resolveRedirect: AttachOptions['resolveRedirect']): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const queue = urls.slice(0, MAX_RESOLVE_URLS);
  const signal = AbortSignal.timeout(RESOLVE_BUDGET_MS);
  const aborted = new Promise<'aborted'>((resolve) => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
  let cursor = 0;
  const worker = async () => {
    while (!signal.aborted) {
      const url = queue[cursor++];
      if (url === undefined) return;
      try {
        const outcome = await Promise.race([resolveRedirect(url), aborted]);
        if (outcome !== 'aborted' && isHttpUrl(outcome)) resolved.set(url, outcome);
      } catch {
        // keep the original URL
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: RESOLVE_CONCURRENCY }, worker)), aborted]);
  return resolved;
}

/**
 * D-01: citations exist only if the search tool annotated them. Anything the model wrote under `citations`
 * or `url` on a stat is discarded first.
 */
export async function attachGroundedCitations<T extends { researchStats?: unknown }>(
  script: T,
  grounding: { rawText: string; annotations: GroundingAnnotation[] } | null,
  options: AttachOptions,
): Promise<T & { researchStats: { value: string; label: string; citations?: ResearchCitation[] }[]; grounding: ResearchGrounding }> {
  const stats = (Array.isArray(script.researchStats) ? script.researchStats : []).map((stat) => {
    const record = isRecord(stat) ? stat : {};
    return { value: String(record.value ?? ''), label: String(record.label ?? '') } as {
      value: string;
      label: string;
      citations?: ResearchCitation[];
    };
  });
  const queriedAt = options.now ? options.now() : new Date().toISOString();
  const base = { provider: options.provider, queriedAt };

  if (!grounding) {
    return { ...script, researchStats: stats, grounding: { ...base, status: 'not_available', sources: [] } };
  }
  if (grounding.annotations.length === 0) {
    return { ...script, researchStats: stats, grounding: { ...base, status: 'no_sources', sources: [] } };
  }

  const { perStat, sources } = mapAnnotationsToStats(grounding.rawText, grounding.annotations);
  const distinct = [...new Set([...perStat.flat().map((a) => a.url), ...sources.map((s) => s.url)])];
  const resolved = await resolveAll(distinct, options.resolveRedirect);
  const finalUrl = (url: string) => resolved.get(url) ?? url;

  const withCitations = stats.map((stat, index) => {
    const seen = new Set<string>();
    const citations: ResearchCitation[] = [];
    for (const annotation of perStat[index] ?? []) {
      const url = finalUrl(annotation.url);
      if (seen.has(url)) continue;
      const candidate: Record<string, unknown> = {
        url,
        title: annotation.title.trim(),
        date: options.today,
        dateKind: 'accessed',
        origin: 'grounding',
      };
      if (url !== annotation.url) candidate.resolvedFrom = annotation.url;
      const citation = validCitation(candidate);
      if (!citation) continue;
      seen.add(url);
      citations.push(citation);
      if (citations.length >= MAX_CITATIONS_PER_STAT) break;
    }
    return citations.length ? { ...stat, citations } : stat;
  });

  const pool = new Map<string, string>();
  for (const source of sources) {
    const url = finalUrl(source.url);
    if (!pool.has(url) && isHttpUrl(url) && url.length <= 2048) pool.set(url, source.title);
  }
  return {
    ...script,
    researchStats: withCitations,
    grounding: { ...base, status: 'grounded', sources: [...pool].map(([url, title]) => ({ url, title })) },
  };
}

const CRITIC_FIELDS = {
  voiceover: 'scene',
  kineticText: 'scene',
  labels: 'label',
} as const;

function sceneFieldText(scene: StoryboardScene, field: keyof typeof CRITIC_FIELDS): string {
  if (field === 'voiceover') return scene.voiceover ?? '';
  if (field === 'kineticText') return scene.kineticText ?? '';
  return Object.values(scene.graphicLabels ?? {})
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .join(' · ');
}

function boundedText(value: unknown): string | null {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : null;
}

/** Keeps only critic flags whose quote is really present in the named scene field. */
export function parseCriticClaimFlags(raw: unknown, scenes: StoryboardScene[]): ClaimFlag[] {
  if (!Array.isArray(raw)) return [];
  const flags: ClaimFlag[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (flags.length >= MAX_CLAIM_FLAGS) break;
    if (!isRecord(entry)) continue;
    const { sceneNumber, field, quote } = entry;
    if (typeof sceneNumber !== 'number' || !Number.isInteger(sceneNumber)) continue;
    if (typeof field !== 'string' || !Object.hasOwn(CRITIC_FIELDS, field)) continue;
    if (typeof quote !== 'string') continue;
    const trimmed = quote.trim();
    if (!trimmed || trimmed.length > MAX_QUOTE) continue;
    const scene = scenes.find((s) => s.sceneNumber === sceneNumber);
    if (!scene) continue;
    const typedField = field as keyof typeof CRITIC_FIELDS;
    if (!quotePresent(sceneFieldText(scene, typedField), trimmed)) continue;
    const location: ClaimLocation = { kind: CRITIC_FIELDS[typedField], ref: `scene:${sceneNumber}:${field}` };
    const key = claimFlagKey('critic', location, trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    const flag: ClaimFlag = { key, source: 'critic', location, quote: trimmed, issue: boundedText(entry.issue) ?? '' };
    const suggestion = boundedText(entry.suggestion);
    if (suggestion) flag.suggestion = suggestion;
    flags.push(flag);
  }
  return flags;
}

const PACKAGE_READERS: Record<string, (pkg: PublishingPackage) => string | undefined> = {
  'tiktok.caption': (p) => p.tiktok?.caption,
  'tiktok.pinnedComment': (p) => p.tiktok?.pinnedComment,
  'youtubeShorts.title': (p) => p.youtubeShorts?.title,
  'youtubeShorts.description': (p) => p.youtubeShorts?.description,
  'youtubeShorts.relatedVideoLink': (p) => p.youtubeShorts?.relatedVideoLink,
  'instagramReels.caption': (p) => p.instagramReels?.caption,
  'facebookReels.caption': (p) => p.facebookReels?.caption,
};

export function parsePackageClaimFlags(raw: unknown, pkg: PublishingPackage): ClaimFlag[] {
  if (!Array.isArray(raw)) return [];
  const flags: ClaimFlag[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (flags.length >= MAX_CLAIM_FLAGS) break;
    if (!isRecord(entry)) continue;
    const { field, quote } = entry;
    if (typeof field !== 'string' || !Object.hasOwn(PACKAGE_READERS, field)) continue;
    if (typeof quote !== 'string') continue;
    const trimmed = quote.trim();
    if (!trimmed || trimmed.length > MAX_QUOTE) continue;
    const text = PACKAGE_READERS[field](pkg);
    if (!text || !quotePresent(text, trimmed)) continue;
    const location: ClaimLocation = { kind: 'package', ref: field };
    const key = claimFlagKey('package', location, trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    const flag: ClaimFlag = { key, source: 'package', location, quote: trimmed, issue: boundedText(entry.issue) ?? '' };
    const suggestion = boundedText(entry.suggestion);
    if (suggestion) flag.suggestion = suggestion;
    flags.push(flag);
  }
  return flags;
}

/**
 * Citations arriving from an external author (MCP) are always editor citations, attributed to the
 * authenticated caller. Returns the cleaned stats and how many citations were dropped.
 */
export function normaliseEditorCitations(
  stats: unknown,
  options: { byLabel: string; today: string },
): { stats: unknown; dropped: number } {
  if (!Array.isArray(stats)) return { stats, dropped: 0 };
  let dropped = 0;
  const cleaned = stats.map((stat) => {
    if (!isRecord(stat) || !Object.hasOwn(stat, 'citations')) return stat;
    const { citations, ...rest } = stat;
    if (!Array.isArray(citations)) {
      if (citations !== undefined) dropped += 1;
      return rest;
    }
    const kept: ResearchCitation[] = [];
    for (const citation of citations) {
      if (!isRecord(citation) || kept.length >= MAX_CITATIONS_PER_STAT) {
        dropped += 1;
        continue;
      }
      const { resolvedFrom: _ignored, ...fields } = citation;
      const validated = validCitation({
        ...fields,
        title: typeof citation.title === 'string' ? citation.title.trim() : citation.title,
        date: typeof citation.date === 'string' && citation.date ? citation.date : options.today,
        dateKind: typeof citation.date === 'string' && citation.date && citation.dateKind === 'published' ? 'published' : 'accessed',
        origin: 'editor',
        addedByLabel: options.byLabel.slice(0, 120),
      });
      if (validated) kept.push(validated);
      else dropped += 1;
    }
    return kept.length ? { ...rest, citations: kept } : rest;
  });
  return { stats: cleaned, dropped };
}
