/**
 * Automated grounded citation finder for Stage 2 research stats.
 *
 * Upkeeps MustangMation's editorial integrity invariants (D-01/D-02):
 * - URLs are never accepted from ungrounded model free text. Every candidate URL must originate from
 *   a provider's native web-search tool annotations or tool results.
 * - Grounding redirect URLs are resolved through the SSRF-safe link checker.
 * - Every candidate URL is validated against `citationSchema` and checked via `LinkChecker` (dropping
 *   invalid, SSRF-blocked, unreachable DNS, and 404/410 dead links) before being returned.
 */
import type { GroundingSource, ResearchCitation, TopicItem } from '../src/types/pipeline';
import { citationSchema } from '../src/utils/workspaceSchema';
import { getCredential, getProductionSettings, resolveClaudeCliModel, resolveProviderModel } from './adminSettings';
import { buildClaudeCliEnv, isLocalSingleOperatorRuntime, type ClaudeCliExecResult, type ClaudeCliExecutor } from './claudeCli';
import { geminiRequestOptions, geminiRetryAttempts } from './geminiPolicy';
import { extractGrounding, mapAnnotationsToStats, type GroundingAnnotation } from './groundingMap';
import { isPublicHttpUrl, linkChecker, type LinkChecker, type LinkCheckView } from './linkCheck';
import { getLogger } from './logger';
import { geminiTextModel, groundingEnabled } from './pipelineService';
import {
  geminiClient,
  geminiError,
  isProviderError,
  LLM_API_CONFIG,
  providerError,
  providerFetch,
  requireCredential,
} from './providerClient';
import { trackProviderCall } from './providerLog';
import { spawn } from 'node:child_process';
import os from 'node:os';

export type CitationSearchProvider = 'gemini' | 'anthropic' | 'openai' | 'openrouter' | 'claude-cli';

export interface CitationTargetStat {
  index: number;
  value: string;
  label: string;
  existingUrls: string[];
}

export interface CitationFinderInput {
  workspaceId: string;
  topic: Pick<TopicItem, 'topicCode' | 'title' | 'learningPearl'>;
  stats: CitationTargetStat[];
}

export interface CitationFinderResult {
  provider: CitationSearchProvider;
  queriedAt: string;
  groundingStatus: 'grounded' | 'no_sources';
  /** Verified new citations keyed by the original `researchStats` array index. */
  byStatIndex: Map<number, ResearchCitation[]>;
  /** Deduplicated pool of verified grounding sources discovered during this search. */
  sources: GroundingSource[];
  /** Live HTTP check verdicts for the candidate URLs inspected during this run. */
  linkChecks: LinkCheckView[];
}

export interface RawCitationCandidate {
  url: string;
  title: string;
  date?: string;
  dateKind?: 'published' | 'accessed';
}

export interface CitationFinderDeps {
  checker?: LinkChecker;
  fetchImpl?: typeof fetch;
  geminiCreate?: (params: Record<string, unknown>, reqOpts: Record<string, unknown>) => Promise<unknown>;
  claudeCliExecutor?: ClaudeCliExecutor;
  now?: () => number;
  getScriptRoute?: () => string;
  hasCredential?: (id: 'gemini' | 'anthropic' | 'openai' | 'openrouter') => boolean;
  isGroundingEnabled?: () => boolean;
  isLocalCliAllowed?: () => boolean;
  resolveModel?: (provider: CitationSearchProvider) => string;
}

const MAX_NEW_CITATIONS_PER_STAT = 3;
const MAX_TOTAL_CITATIONS_PER_STAT = 10;
const MAX_SOURCES_POOL = 40;
const MAX_RESOLVE_URLS = 24;
const RESOLVE_CONCURRENCY = 4;
const RESOLVE_BUDGET_MS = 8_000;
const MAX_TITLE_LEN = 200;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEAD_HTTP_STATUSES = new Set([404, 410]);

const API_SEARCH_PROVIDERS: readonly ('gemini' | 'anthropic' | 'openai' | 'openrouter')[] = [
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanTitle(raw: unknown, url: string): string {
  const trimmed = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LEN) : '';
  if (trimmed) return trimmed;
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, MAX_TITLE_LEN);
  }
}

function parseIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (ISO_DATE_RE.test(trimmed)) return trimmed;
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})T/.exec(trimmed);
  if (isoPrefix) return isoPrefix[1];
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  return undefined;
}

/**
 * Chooses the best configured web-search-capable provider for automated citation lookup.
 * Prefers the active Stage 2 script provider when it supports web search, then falls back
 * across configured API providers (`gemini` -> `anthropic` -> `openai` -> `openrouter`),
 * and finally local `claude-cli` when selected for single-operator local runs.
 */
export function resolveCitationProvider(deps: CitationFinderDeps = {}): CitationSearchProvider {
  const scriptRoute = deps.getScriptRoute ? deps.getScriptRoute() : getProductionSettings().routing.script;
  const hasCred = deps.hasCredential ?? ((id) => Boolean(getCredential(id)));
  const geminiAllowed = (deps.isGroundingEnabled ?? groundingEnabled)();
  const localCliAllowed = (deps.isLocalCliAllowed ?? isLocalSingleOperatorRuntime)();

  const apiAvailable = (provider: 'gemini' | 'anthropic' | 'openai' | 'openrouter'): boolean => {
    if (provider === 'gemini' && !geminiAllowed) return false;
    return hasCred(provider);
  };

  if (
    (scriptRoute === 'gemini' || scriptRoute === 'anthropic' || scriptRoute === 'openai' || scriptRoute === 'openrouter') &&
    apiAvailable(scriptRoute)
  ) {
    return scriptRoute;
  }

  for (const candidate of API_SEARCH_PROVIDERS) {
    if (apiAvailable(candidate)) return candidate;
  }

  if (scriptRoute === 'claude-cli' && localCliAllowed) {
    return 'claude-cli';
  }

  throw providerError(
    503,
    'Automated citation search needs a web-search-capable provider (Google Gemini, Anthropic, OpenAI, or OpenRouter) configured in Admin → AI & Media Services.',
    { category: 'rejected', retryable: false },
  );
}

export interface StatSectionSpan {
  statIndex: number;
  start: number;
  end: number;
  text: string;
}

/**
 * Splits a `[STAT <index>] ...` formatted response into non-overlapping character ranges keyed by stat index.
 * Used to attribute provider `url_citation` annotations to the exact research stat they support.
 */
export function extractStatSections(text: string, validIndices: ReadonlySet<number>): StatSectionSpan[] {
  const markers: Array<{ statIndex: number; start: number; bodyStart: number }> = [];
  const re = /\[STAT\s+(\d+)\]/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const statIndex = Number(match[1]);
    if (!validIndices.has(statIndex)) continue;
    markers.push({ statIndex, start: match.index, bodyStart: match.index + match[0].length });
  }
  const sections: StatSectionSpan[] = [];
  for (let i = 0; i < markers.length; i += 1) {
    const current = markers[i];
    const end = i + 1 < markers.length ? markers[i + 1].start : text.length;
    sections.push({
      statIndex: current.statIndex,
      start: current.start,
      end,
      text: text.slice(current.bodyStart, end),
    });
  }
  return sections;
}

function buildTextSearchPrompts(topic: CitationFinderInput['topic'], stats: CitationTargetStat[]): { system: string; user: string } {
  const statLines = stats.map((s) => `[STAT ${s.index}] Value: "${s.value}" — Claim: "${s.label}"`).join('\n');
  const system = `You are a fact-checking research librarian for MustangMation Studio (short-form educational videos).
For each numbered research stat below, use web search to find 1 to 2 authoritative, directly supporting primary or reputable secondary sources.
Source quality rules:
- Prefer primary government, statistical, academic, or official institutional sources (e.g., Federal Reserve, CFPB, IRS, BLS, SEC, FTC, Census Bureau, CDC, WHO, Pew Research, NBER, OECD, major financial institutions, established journalism).
- Avoid social media posts, forums (Reddit, Quora), user-generated blogs, or low-trust content farms.
- Only cite sources that actually support the stat's figure or claim. If no reliable source confirms a stat, state that no authoritative source was found.
Output format:
- Respond with one short section per stat starting with its exact marker [STAT <index>] followed by 1–2 concise factual sentences grounded in the search results.`;
  const user = `Topic #${topic.topicCode}: "${topic.title}"
Core learning pearl: ${topic.learningPearl}

Verify and cite authoritative sources for each stat:
${statLines}`;
  return { system, user };
}

function mapOffsetCitationsToSections(
  text: string,
  citations: Array<{ url: string; title: string; start: number; end: number }>,
  validIndices: ReadonlySet<number>,
): { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] } {
  const sections = extractStatSections(text, validIndices);
  const perStat = new Map<number, RawCitationCandidate[]>();
  const pool: RawCitationCandidate[] = [];
  for (const c of citations) {
    const candidate: RawCitationCandidate = { url: c.url, title: cleanTitle(c.title, c.url) };
    pool.push(candidate);
    for (const section of sections) {
      if (c.start < section.end && c.end > section.start) {
        const list = perStat.get(section.statIndex) ?? [];
        list.push(candidate);
        perStat.set(section.statIndex, list);
      }
    }
  }
  return { perStat, pool };
}

async function resolveRedirects(
  urls: string[],
  resolveRedirect: (url: string) => Promise<string>,
): Promise<Map<string, string>> {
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
        if (outcome !== 'aborted' && isPublicHttpUrl(outcome)) resolved.set(url, outcome);
      } catch {
        // Keep the original URL when redirect resolution fails.
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: RESOLVE_CONCURRENCY }, worker)), aborted]);
  return resolved;
}

/** Provider 1: Google Gemini Interactions API with native `google_search` grounding. */
async function searchWithGemini(
  input: CitationFinderInput,
  model: string,
  deps: CitationFinderDeps,
): Promise<{ perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] }> {
  const statLines = input.stats.map((s) => `- index ${s.index}: value="${s.value}", label="${s.label}"`).join('\n');
  const requestBody = {
    model,
    store: false,
    tools: [{ type: 'google_search' as const }],
    generation_config: { thinking_level: 'low' as const },
    system_instruction: `You are a fact-checking research librarian for MustangMation Studio.
Use Google Search to verify each research statistic below against authoritative primary or reputable secondary sources (government agencies like Federal Reserve, CFPB, IRS, BLS, SEC, FTC, Census Bureau; academic/research orgs like Pew Research, NBER, OECD; established financial institutions and journalism).
Avoid forums, social media, and content farms.
For every input stat, output an entry in researchStats in the EXACT same order with a concise 1–2 sentence verificationNote grounded in the search results.
Never write URLs in the JSON text; sources are attached automatically by Google Search grounding.`,
    input: `Topic #${input.topic.topicCode}: "${input.topic.title}"
Core learning pearl: ${input.topic.learningPearl}

Research stats to verify and ground with Google Search:
${statLines}`,
    response_format: {
      type: 'text' as const,
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          researchStats: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                value: { type: 'string' },
                label: { type: 'string' },
                verificationNote: { type: 'string' },
              },
              required: ['index', 'value', 'label', 'verificationNote'],
            },
          },
        },
        required: ['researchStats'],
      },
    },
  };

  const reqOpts = geminiRequestOptions('generate');
  let answer: unknown;
  try {
    answer = await trackProviderCall(
      { provider: 'gemini', operation: 'interactions.create:citations', model, maxAttempts: geminiRetryAttempts() },
      () => (deps.geminiCreate
        ? deps.geminiCreate(requestBody, reqOpts)
        : geminiClient().interactions.create(requestBody as never, reqOpts)),
    );
  } catch (error) {
    if (isProviderError(error)) throw error;
    throw geminiError(error, model);
  }

  const grounding = extractGrounding(answer);
  if (grounding.annotations.length === 0) {
    return { perStat: new Map(), pool: [] };
  }

  const { perStat: mapped, sources } = mapAnnotationsToStats(grounding.rawText, grounding.annotations);
  // Determine which original stat index corresponds to each position in the returned researchStats array.
  const validIndices = new Set(input.stats.map((s) => s.index));
  let returnedIndices: Array<number | null> = input.stats.map((s) => s.index);
  try {
    const parsed = JSON.parse(grounding.rawText.trim()) as { researchStats?: Array<{ index?: unknown }> };
    if (Array.isArray(parsed.researchStats) && parsed.researchStats.length > 0) {
      const seen = new Set<number>();
      returnedIndices = parsed.researchStats.map((entry, pos) => {
        const rawIdx = typeof entry?.index === 'number' && Number.isInteger(entry.index) ? entry.index : null;
        if (rawIdx !== null && validIndices.has(rawIdx) && !seen.has(rawIdx)) {
          seen.add(rawIdx);
          return rawIdx;
        }
        const fallback = input.stats[pos]?.index ?? null;
        if (fallback !== null && !seen.has(fallback)) {
          seen.add(fallback);
          return fallback;
        }
        return null;
      });
    }
  } catch {
    // Fall back to positional mapping if output text wasn't strictly parseable.
  }

  const perStat = new Map<number, RawCitationCandidate[]>();
  mapped.forEach((annotations: GroundingAnnotation[], pos: number) => {
    const statIndex = returnedIndices[pos];
    if (statIndex === null || statIndex === undefined) return;
    const list = perStat.get(statIndex) ?? [];
    for (const a of annotations) {
      list.push({ url: a.url, title: cleanTitle(a.title, a.url) });
    }
    if (list.length > 0) perStat.set(statIndex, list);
  });

  const pool: RawCitationCandidate[] = sources.map((s) => ({ url: s.url, title: cleanTitle(s.title, s.url) }));
  return { perStat, pool };
}

/** Provider 2: Anthropic Messages API with native `web_search_20250305` server tool. */
async function searchWithAnthropic(
  input: CitationFinderInput,
  model: string,
  deps: CitationFinderDeps,
): Promise<{ perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] }> {
  const key = requireCredential('anthropic', 'Anthropic (Claude)');
  const spec = LLM_API_CONFIG.anthropic;
  const { system, user } = buildTextSearchPrompts(input.topic, input.stats);
  const maxUses = Math.min(8, Math.max(4, input.stats.length * 2));

  const data = await trackProviderCall({ provider: 'anthropic', operation: 'messages:citations', model }, async () => {
    const response = await providerFetch('Anthropic (Claude)', spec.chatUrl, {
      method: 'POST',
      headers: {
        'x-api-key': key,
        ...(spec.extraHeaders ?? {}),
        'Content-Type': 'application/json',
      },
      fetchImpl: deps.fetchImpl,
      paid: true,
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system,
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxUses }],
        messages: [{ role: 'user', content: user }],
      }),
    });
    return (await response.json()) as { content?: unknown[] };
  });

  return extractAnthropicWebCitations(data.content, new Set(input.stats.map((s) => s.index)));
}

export function extractAnthropicWebCitations(
  blocks: unknown,
  validIndices: ReadonlySet<number>,
): { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] } {
  const perStat = new Map<number, RawCitationCandidate[]>();
  const pool: RawCitationCandidate[] = [];
  if (!Array.isArray(blocks)) return { perStat, pool };

  // Index search tool results so we can enrich citations with page_age / title metadata when available.
  const toolMeta = new Map<string, { title: string; date?: string }>();
  for (const block of blocks) {
    if (!isRecord(block) || block.type !== 'web_search_tool_result' || !Array.isArray(block.content)) continue;
    for (const item of block.content) {
      if (!isRecord(item) || item.type !== 'web_search_result' || typeof item.url !== 'string') continue;
      const date = parseIsoDate(item.page_age);
      toolMeta.set(item.url, { title: cleanTitle(item.title, item.url), ...(date ? { date } : {}) });
    }
  }

  let activeStatIndex: number | null = null;
  const markerRe = /\[STAT\s+(\d+)\]/gi;

  for (const block of blocks) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    // Advance activeStatIndex using the last valid [STAT <n>] marker that appears in this text block.
    let match: RegExpExecArray | null;
    markerRe.lastIndex = 0;
    while ((match = markerRe.exec(block.text)) !== null) {
      const idx = Number(match[1]);
      if (validIndices.has(idx)) activeStatIndex = idx;
    }
    if (!Array.isArray(block.citations)) continue;
    for (const rawCite of block.citations) {
      if (!isRecord(rawCite) || rawCite.type !== 'web_search_result_location' || typeof rawCite.url !== 'string') continue;
      const url = rawCite.url.trim();
      if (!url) continue;
      const meta = toolMeta.get(url);
      const candidate: RawCitationCandidate = {
        url,
        title: cleanTitle(rawCite.title ?? meta?.title, url),
        ...(meta?.date ? { date: meta.date, dateKind: 'published' as const } : {}),
      };
      pool.push(candidate);
      if (activeStatIndex !== null) {
        const list = perStat.get(activeStatIndex) ?? [];
        list.push(candidate);
        perStat.set(activeStatIndex, list);
      }
    }
  }

  return { perStat, pool };
}

/** Provider 3: OpenAI Responses API (`/v1/responses`) with native `web_search` tool. */
async function searchWithOpenAI(
  input: CitationFinderInput,
  model: string,
  deps: CitationFinderDeps,
): Promise<{ perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] }> {
  const key = requireCredential('openai', 'OpenAI');
  const { system, user } = buildTextSearchPrompts(input.topic, input.stats);

  const data = await trackProviderCall({ provider: 'openai', operation: 'responses:citations', model }, async () => {
    const response = await providerFetch('OpenAI', 'https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      fetchImpl: deps.fetchImpl,
      paid: true,
      body: JSON.stringify({
        model,
        store: false,
        instructions: system,
        input: user,
        tools: [{ type: 'web_search' }],
      }),
    });
    return (await response.json()) as { output?: unknown[] };
  });

  return extractOpenAIWebCitations(data, new Set(input.stats.map((s) => s.index)));
}

export function extractOpenAIWebCitations(
  response: unknown,
  validIndices: ReadonlySet<number>,
): { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] } {
  const empty = { perStat: new Map<number, RawCitationCandidate[]>(), pool: [] as RawCitationCandidate[] };
  if (!isRecord(response) || !Array.isArray(response.output)) return empty;

  let combinedText = '';
  const annotations: Array<{ url: string; title: string; start: number; end: number }> = [];

  for (const item of response.output) {
    if (!isRecord(item) || item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!isRecord(part) || (part.type !== 'output_text' && part.type !== 'text') || typeof part.text !== 'string') continue;
      const offset = combinedText.length;
      if (Array.isArray(part.annotations)) {
        for (const raw of part.annotations) {
          if (!isRecord(raw) || raw.type !== 'url_citation' || typeof raw.url !== 'string' || !raw.url) continue;
          const start = typeof raw.start_index === 'number' && Number.isFinite(raw.start_index) ? Math.max(0, Math.trunc(raw.start_index)) : 0;
          const end = typeof raw.end_index === 'number' && Number.isFinite(raw.end_index) ? Math.min(part.text.length, Math.trunc(raw.end_index)) : part.text.length;
          annotations.push({
            url: raw.url,
            title: cleanTitle(raw.title, raw.url),
            start: offset + start,
            end: offset + Math.max(start + 1, end),
          });
        }
      }
      combinedText += part.text + '\n';
    }
  }

  return mapOffsetCitationsToSections(combinedText, annotations, validIndices);
}

/** Provider 4: OpenRouter Chat Completions API with native `web` search plugin. */
async function searchWithOpenRouter(
  input: CitationFinderInput,
  model: string,
  deps: CitationFinderDeps,
): Promise<{ perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] }> {
  const key = requireCredential('openrouter', 'OpenRouter');
  const spec = LLM_API_CONFIG.openrouter;
  const { system, user } = buildTextSearchPrompts(input.topic, input.stats);

  const data = await trackProviderCall({ provider: 'openrouter', operation: 'chat.completions:citations', model }, async () => {
    const response = await providerFetch('OpenRouter', spec.chatUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        ...(spec.extraHeaders ?? {}),
        'Content-Type': 'application/json',
      },
      fetchImpl: deps.fetchImpl,
      paid: true,
      body: JSON.stringify({
        model,
        plugins: [{ id: 'web', max_results: Math.min(10, Math.max(5, input.stats.length * 2)) }],
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    return (await response.json()) as { choices?: Array<{ message?: unknown }> };
  });

  return extractOpenRouterWebCitations(data, new Set(input.stats.map((s) => s.index)));
}

export function extractOpenRouterWebCitations(
  response: unknown,
  validIndices: ReadonlySet<number>,
): { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] } {
  const empty = { perStat: new Map<number, RawCitationCandidate[]>(), pool: [] as RawCitationCandidate[] };
  if (!isRecord(response) || !Array.isArray(response.choices)) return empty;
  const msg = isRecord(response.choices[0]) && isRecord(response.choices[0].message) ? response.choices[0].message : null;
  if (!msg) return empty;
  const text = typeof msg.content === 'string' ? msg.content : '';
  if (!Array.isArray(msg.annotations)) return empty;

  const annotations: Array<{ url: string; title: string; start: number; end: number }> = [];
  for (const raw of msg.annotations) {
    if (!isRecord(raw) || raw.type !== 'url_citation') continue;
    const inner = isRecord(raw.url_citation) ? raw.url_citation : raw;
    if (typeof inner.url !== 'string' || !inner.url) continue;
    const start = typeof inner.start_index === 'number' && Number.isFinite(inner.start_index) ? Math.max(0, Math.trunc(inner.start_index)) : 0;
    const end = typeof inner.end_index === 'number' && Number.isFinite(inner.end_index) ? Math.min(text.length, Math.trunc(inner.end_index)) : text.length;
    annotations.push({
      url: inner.url,
      title: cleanTitle(inner.title, inner.url),
      start,
      end: Math.max(start + 1, end),
    });
  }

  return mapOffsetCitationsToSections(text, annotations, validIndices);
}

const defaultClaudeStreamExecutor: ClaudeCliExecutor = ({ args, stdin, timeoutMs, env }) =>
  new Promise<ClaudeCliExecResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const MAX_OUT = 5 * 1024 * 1024;
    const MAX_ERR = 256 * 1024;

    const child = spawn('claude', args, {
      shell: false,
      cwd: os.tmpdir(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result: ClaudeCliExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_OUT) stdout += chunk.slice(0, MAX_OUT - stdout.length);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_ERR) stderr += chunk.slice(0, MAX_ERR - stderr.length);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ exitCode: null, stdout, stderr, timedOut, spawnErrorCode: error.code });
    });
    child.on('close', (code) => {
      finish({ exitCode: code, stdout, stderr, timedOut });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin, 'utf8');
  });

function collectUrlsFromValue(value: unknown, into: Map<string, string>, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const urlRe = /https?:\/\/[^\s"'<>()[\]]+/g;
    let match: RegExpExecArray | null;
    while ((match = urlRe.exec(value)) !== null) {
      const cleaned = match[0].replace(/[.,;:!?]+$/, '');
      if (isPublicHttpUrl(cleaned) && !into.has(cleaned)) {
        into.set(cleaned, cleanTitle('', cleaned));
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUrlsFromValue(item, into, depth + 1);
    return;
  }
  if (isRecord(value)) {
    if (typeof value.url === 'string' && isPublicHttpUrl(value.url)) {
      const title = cleanTitle(value.title, value.url);
      if (!into.has(value.url) || title !== cleanTitle('', value.url)) {
        into.set(value.url, title);
      }
    }
    for (const v of Object.values(value)) collectUrlsFromValue(v, into, depth + 1);
  }
}

/**
 * Parses `claude -p --output-format stream-json --verbose` NDJSON output.
 * Enforces D-01/D-02: ONLY URLs that actually appeared inside a WebSearch tool result event
 * can be returned; any URL invented in assistant text that never appeared in tool results is discarded.
 */
export function extractClaudeCliStreamCitations(
  ndjson: string,
  validIndices: ReadonlySet<number>,
): { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] } {
  const toolAllowlist = new Map<string, string>();
  const webSearchToolUseIds = new Set<string>();
  let finalText = '';

  for (const rawLine of ndjson.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(event)) continue;

    // Assistant messages may declare tool_use blocks (WebSearch) and final text.
    const message = isRecord(event.message) ? event.message : null;
    const content = Array.isArray(message?.content) ? message.content : Array.isArray(event.content) ? event.content : null;

    if (content) {
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === 'tool_use' && block.name === 'WebSearch' && typeof block.id === 'string') {
          webSearchToolUseIds.add(block.id);
        }
        if (block.type === 'tool_result') {
          const toolUseId = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
          if (webSearchToolUseIds.size === 0 || webSearchToolUseIds.has(toolUseId)) {
            collectUrlsFromValue(block.content, toolAllowlist);
          }
        }
        if (block.type === 'web_search_tool_result') {
          collectUrlsFromValue(block.content, toolAllowlist);
        }
        if (block.type === 'text' && typeof block.text === 'string' && event.type === 'assistant') {
          finalText = block.text;
        }
      }
    }

    if (event.type === 'user' && isRecord(event.tool_use_result)) {
      collectUrlsFromValue(event.tool_use_result, toolAllowlist);
    }
    if (event.type === 'result' && typeof event.result === 'string' && event.result.trim()) {
      finalText = event.result;
    }
  }

  const perStat = new Map<number, RawCitationCandidate[]>();
  const pool: RawCitationCandidate[] = [...toolAllowlist.entries()].map(([url, title]) => ({ url, title }));
  if (toolAllowlist.size === 0 || !finalText) return { perStat, pool };

  const sections = extractStatSections(finalText, validIndices);
  const urlRe = /https?:\/\/[^\s"'<>()[\]]+/g;
  for (const section of sections) {
    const found: RawCitationCandidate[] = [];
    const seen = new Set<string>();
    let match: RegExpExecArray | null;
    urlRe.lastIndex = 0;
    while ((match = urlRe.exec(section.text)) !== null) {
      const cleaned = match[0].replace(/[.,;:!?]+$/, '');
      const allowedTitle = toolAllowlist.get(cleaned);
      if (allowedTitle !== undefined && !seen.has(cleaned)) {
        seen.add(cleaned);
        found.push({ url: cleaned, title: allowedTitle });
      }
    }
    if (found.length > 0) perStat.set(section.statIndex, found);
  }

  return { perStat, pool };
}

/** Provider 5: Local Claude Code CLI with read-only `WebSearch` tool (local single-operator only). */
async function searchWithClaudeCli(
  input: CitationFinderInput,
  model: string,
  deps: CitationFinderDeps,
): Promise<{ perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] }> {
  const { system, user } = buildTextSearchPrompts(input.topic, input.stats);
  const promptWithUrlInstruction = `${user}\n\nInclude the exact URL from your WebSearch tool results inside each [STAT <index>] section.`;
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    model,
    '--tools',
    'WebSearch',
    '--allowedTools',
    'WebSearch',
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--no-chrome',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    'user',
    '--system-prompt',
    system,
  ];
  const executor = deps.claudeCliExecutor ?? defaultClaudeStreamExecutor;
  const result = await trackProviderCall({ provider: 'claude-cli', operation: 'cli:citations', model }, () =>
    executor({ args, stdin: promptWithUrlInstruction, timeoutMs: 120_000, env: buildClaudeCliEnv() }),
  );
  if (result.spawnErrorCode === 'ENOENT') {
    throw providerError(
      503,
      'Claude Code CLI (`claude`) was not found on PATH. Configure a web-search-capable API key (Gemini, Anthropic, OpenAI, or OpenRouter) in Admin.',
      { category: 'rejected', retryable: false },
    );
  }
  if (result.timedOut) {
    throw providerError(504, 'Claude Code CLI timed out while searching for citations. Try again.', {
      category: 'timed_out',
      retryable: true,
    });
  }
  if (result.exitCode !== 0) {
    getLogger().warn({ exitCode: result.exitCode, model }, 'claude cli citation search failed');
    throw providerError(502, 'Claude Code CLI could not complete citation search. Check local sign-in or configure an API provider in Admin.', {
      category: 'failed',
      retryable: true,
    });
  }
  return extractClaudeCliStreamCitations(result.stdout, new Set(input.stats.map((s) => s.index)));
}

function isDroppedLinkVerdict(view: LinkCheckView | undefined): boolean {
  if (!view) return false;
  if (view.verdict === 'invalid' || view.verdict === 'blocked' || view.verdict === 'dns') return true;
  if (view.verdict === 'http_error' && view.status !== null && DEAD_HTTP_STATUSES.has(view.status)) return true;
  return false;
}

function verdictRank(view: LinkCheckView | undefined): number {
  if (!view) return 2;
  if (view.verdict === 'ok') return 0;
  if (view.verdict === 'not_checked') return 1;
  return 2;
}

function validateCandidate(candidate: Record<string, unknown>): ResearchCitation | null {
  const parsed = citationSchema.safeParse(candidate);
  return parsed.success ? (parsed.data as ResearchCitation) : null;
}

/**
 * Main entry point: runs a web-search-grounded citation lookup for the requested research stats,
 * resolves grounding redirects, checks live reachability through the SSRF-safe LinkChecker,
 * filters out broken/private/duplicate URLs, and returns clean grounded citations ready to merge.
 */
export async function findCitationsForStats(
  input: CitationFinderInput,
  deps: CitationFinderDeps = {},
): Promise<CitationFinderResult> {
  const nowMs = (deps.now ?? Date.now)();
  const queriedAt = new Date(nowMs).toISOString();
  const today = queriedAt.slice(0, 10);
  const checker = deps.checker ?? linkChecker;
  const provider = resolveCitationProvider(deps);

  if (input.stats.length === 0) {
    return {
      provider,
      queriedAt,
      groundingStatus: 'no_sources',
      byStatIndex: new Map(),
      sources: [],
      linkChecks: [],
    };
  }

  const resolveModel = deps.resolveModel ?? ((p: CitationSearchProvider): string => {
    if (p === 'gemini') return geminiTextModel();
    if (p === 'claude-cli') return resolveClaudeCliModel().effective;
    return resolveProviderModel(p).effective;
  });
  const model = resolveModel(provider);

  let raw: { perStat: Map<number, RawCitationCandidate[]>; pool: RawCitationCandidate[] };
  if (provider === 'gemini') raw = await searchWithGemini(input, model, deps);
  else if (provider === 'anthropic') raw = await searchWithAnthropic(input, model, deps);
  else if (provider === 'openai') raw = await searchWithOpenAI(input, model, deps);
  else if (provider === 'openrouter') raw = await searchWithOpenRouter(input, model, deps);
  else raw = await searchWithClaudeCli(input, model, deps);

  // Resolve any grounding redirect URLs safely before deduplicating & link checking.
  const allRawUrls = new Set<string>();
  for (const list of raw.perStat.values()) for (const c of list) allRawUrls.add(c.url);
  for (const c of raw.pool) allRawUrls.add(c.url);

  const resolvedMap = allRawUrls.size > 0
    ? await resolveRedirects([...allRawUrls], (u) => checker.resolveGroundingRedirect(u))
    : new Map<string, string>();
  const finalUrlOf = (url: string) => resolvedMap.get(url) ?? url;

  const uniqueFinalUrls = [...new Set([...allRawUrls].map(finalUrlOf))].filter((u) => isPublicHttpUrl(u));
  let linkChecks: LinkCheckView[] = [];
  if (uniqueFinalUrls.length > 0) {
    try {
      linkChecks = await checker.check(input.workspaceId, uniqueFinalUrls);
    } catch (err) {
      getLogger().warn({ err, provider, count: uniqueFinalUrls.length }, 'citation finder link verification failed; continuing with schema validation');
    }
  }
  const verdictByUrl = new Map<string, LinkCheckView>(linkChecks.map((v) => [v.url, v]));

  const byStatIndex = new Map<number, ResearchCitation[]>();
  const poolMap = new Map<string, string>();

  for (const target of input.stats) {
    const existingSet = new Set(target.existingUrls);
    const remainingSlots = Math.max(0, MAX_TOTAL_CITATIONS_PER_STAT - existingSet.size);
    const cap = Math.min(MAX_NEW_CITATIONS_PER_STAT, remainingSlots);
    if (cap === 0) continue;

    const candidates = raw.perStat.get(target.index) ?? [];
    const seen = new Set<string>(existingSet);
    const valid: Array<{ citation: ResearchCitation; rank: number; order: number }> = [];

    candidates.forEach((entry, order) => {
      const url = finalUrlOf(entry.url);
      if (seen.has(url) || !isPublicHttpUrl(url)) return;
      const check = verdictByUrl.get(url);
      if (isDroppedLinkVerdict(check)) return;

      const date = entry.date && ISO_DATE_RE.test(entry.date) ? entry.date : today;
      const dateKind = entry.date && ISO_DATE_RE.test(entry.date) && entry.dateKind === 'published' ? 'published' : 'accessed';
      const built: Record<string, unknown> = {
        url,
        title: cleanTitle(entry.title, url),
        date,
        dateKind,
        origin: 'grounding',
      };
      if (url !== entry.url) built.resolvedFrom = entry.url;

      const validated = validateCandidate(built);
      if (!validated) return;
      seen.add(url);
      valid.push({ citation: validated, rank: verdictRank(check), order });
      if (!poolMap.has(url) && poolMap.size < MAX_SOURCES_POOL) {
        poolMap.set(url, validated.title);
      }
    });

    valid.sort((a, b) => a.rank - b.rank || a.order - b.order);
    const selected = valid.slice(0, cap).map((v) => v.citation);
    if (selected.length > 0) byStatIndex.set(target.index, selected);
  }

  for (const entry of raw.pool) {
    if (poolMap.size >= MAX_SOURCES_POOL) break;
    const url = finalUrlOf(entry.url);
    if (poolMap.has(url) || !isPublicHttpUrl(url) || url.length > 2048) continue;
    if (isDroppedLinkVerdict(verdictByUrl.get(url))) continue;
    poolMap.set(url, cleanTitle(entry.title, url));
  }

  const sources: GroundingSource[] = [...poolMap].map(([url, title]) => ({ url, title }));
  const hasAny = byStatIndex.size > 0 || sources.length > 0;

  return {
    provider,
    queriedAt,
    groundingStatus: hasAny ? 'grounded' : 'no_sources',
    byStatIndex,
    sources,
    linkChecks,
  };
}
