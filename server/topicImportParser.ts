import {
  isLlmProviderId,
  PROVIDERS,
  type TextProviderId,
} from '../src/types/admin';
import type { ContentPillar, TopicItem } from '../src/types/pipeline';
import type {
  ParsedPillarDraft,
  ParsedTopicDraft,
  TopicParseProgressEvent,
  TopicParseResult,
} from '../src/types/topicImport';
import { MAX_PEARL_LENGTH, MAX_PILLAR_CODE_LENGTH, MAX_TITLE_LENGTH } from '../src/utils/taxonomy';
import {
  getProductionSettings,
  resolveClaudeCliModel,
  resolveGeminiModel,
  resolveProviderModel,
} from './adminSettings';
import { createTextInteraction } from './providerClient';
import { extractDocumentForParsing, type ExtractedDocument } from './topicImportExtractor';

export const VISION_CAPABLE_PARSERS: ReadonlySet<TextProviderId> = new Set([
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
  'qwen',
  'moonshot',
  'zhipu',
]);

const PAGES_PER_VISION_BATCH = 4;
const MAX_PARSED_TOPICS = 500;

export interface ResolvedParserConfig {
  provider: TextProviderId;
  providerLabel: string;
  model: string;
  supportsVision: boolean;
}

export function resolveActiveParserConfig(): ResolvedParserConfig {
  const provider = getProductionSettings().routing.parser;
  const providerLabel = PROVIDERS[provider].label;
  const model =
    provider === 'gemini'
      ? resolveGeminiModel('text').effective
      : provider === 'claude-cli'
        ? resolveClaudeCliModel().effective
        : isLlmProviderId(provider)
          ? resolveProviderModel(provider).effective
          : '';
  return {
    provider,
    providerLabel,
    model,
    supportsVision: VISION_CAPABLE_PARSERS.has(provider),
  };
}

const PARSED_CHUNK_SCHEMA = {
  type: 'object',
  properties: {
    activePillar: { type: 'string' },
    pillars: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          code: { type: 'string' },
        },
        required: ['name'],
      },
    },
    topics: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          pillarName: { type: 'string' },
          title: { type: 'string' },
          learningPearl: { type: 'string' },
        },
        required: ['pillarName', 'title', 'learningPearl'],
      },
    },
  },
  required: ['pillars', 'topics'],
};

interface RawParsedChunk {
  activePillar?: string;
  pillars: Array<{ name: string; code?: string }>;
  topics: Array<{ pillarName: string; title: string; learningPearl: string }>;
}

const PARSER_SYSTEM_INSTRUCTION = `You are a structured content parser for MustangMation Studio, a short-form educational video production studio.
Your job is to extract a clean, complete list of Content Pillars, Topic Titles, and Learning Pearls from the user's uploaded document (a template spreadsheet, Word doc, Markdown outline, or PDF reference guide).

Rules:
1. Extract EVERY substantive topic present in the provided excerpt. Do not skip topics or summarize a list into fewer items.
2. Ignore cover pages, tables of contents, blank template rows, placeholder brackets like "[Enter Pillar 1 Name]" or "[Topic Title 1]", instructions, headers/footers, and bibliography/appendix reference lists unless they contain actual topics.
3. For each topic, provide:
   - pillarName: The clean category/pillar name (strip redundant leading section numbers like "1. " or "Pillar 1: "). If the document matches an existing workspace pillar name, reuse that exact name. If a topic continues from the previous batch without a new pillar heading, use the provided current active pillar. If the document has no explicit pillar headings at all, assign a concise, fitting pillar name.
   - title: Clean, concise topic title (max 200 characters; strip leading item numbers like "14. " or "Topic 3:").
   - learningPearl: The single punchy core insight, takeaway, or factual reality viewers should remember (1-2 clear sentences, ideally 60-320 characters, max 4000 characters). Distill verbose claims/evidence into a crisp, accurate learning pearl rather than leaving it empty.
4. Set activePillar to the last pillar name active at the end of this excerpt so subsequent batches can continue seamlessly.
5. Return ONLY valid JSON matching the requested schema.`;

function normalizeKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^pillar\s+\d+\s*[:.\-–—]\s*/i, '')
    .replace(/^\d+\s*[.):\-–—]\s*/, '')
    .replace(/\s+/g, ' ');
}

function cleanPillarName(raw: string): string {
  return raw
    .trim()
    .replace(/^pillar\s+\d+\s*[:.\-–—]\s*/i, '')
    .replace(/^\d+\s*[.):\-–—]\s*/, '')
    .replace(/\s+/g, ' ')
    .slice(0, MAX_TITLE_LENGTH)
    .trim();
}

function cleanTopicTitle(raw: string): string {
  return raw
    .trim()
    .replace(/^topic\s+\d+\s*[:.\-–—]\s*/i, '')
    .replace(/^\d+\s*[.):]\s+/, '')
    .replace(/\s+/g, ' ')
    .slice(0, MAX_TITLE_LENGTH)
    .trim();
}

function cleanPearl(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_PEARL_LENGTH).trim();
}

function cleanSuggestedCode(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().slice(0, MAX_PILLAR_CODE_LENGTH);
  return cleaned || undefined;
}

function isPlaceholderRow(pillarName: string, title: string, learningPearl: string): boolean {
  const combined = `${pillarName} ${title} ${learningPearl}`;
  return (
    /^\[.*\]$/.test(title.trim()) ||
    /^\[.*\]$/.test(learningPearl.trim()) ||
    /\[Enter Pillar \d+ Name\]/i.test(combined) ||
    /\[Topic Title \d+\]/i.test(combined)
  );
}

function buildBatchPrompt(params: {
  filename: string;
  batchIndex: number;
  totalBatches: number;
  existingPillars: ContentPillar[];
  discoveredPillars: string[];
  activePillar: string | null;
  textExcerpt?: string;
  pageRangeLabel?: string;
}): string {
  const lines: string[] = [
    `Document: ${params.filename} (batch ${params.batchIndex + 1} of ${params.totalBatches}${params.pageRangeLabel ? `, ${params.pageRangeLabel}` : ''})`,
  ];

  if (params.existingPillars.length > 0) {
    const names = params.existingPillars
      .filter((p) => !p.archived)
      .slice(0, 40)
      .map((p) => `"${p.name}"`);
    if (names.length > 0) {
      lines.push(`Existing studio pillars (reuse exact name only if a section clearly matches): ${names.join(', ')}`);
    }
  }

  if (params.discoveredPillars.length > 0) {
    lines.push(`Pillars already extracted in earlier batches of this document: ${params.discoveredPillars.map((n) => `"${n}"`).join(', ')}`);
  }

  if (params.activePillar) {
    lines.push(
      `Current active pillar continuing from the previous batch: "${params.activePillar}". Assign any opening topics before a new section heading to this pillar.`,
    );
  }

  if (params.textExcerpt !== undefined) {
    lines.push('', 'Document excerpt:', '"""', params.textExcerpt, '"""');
  } else {
    lines.push(
      '',
      'Extract all pillars, topics, and concise learning pearls visible on the attached PDF page images in reading order.',
    );
  }

  return lines.join('\n');
}

export interface ParseTopicDocumentDeps {
  extract?: typeof extractDocumentForParsing;
  textInteraction?: typeof createTextInteraction;
  resolveParser?: typeof resolveActiveParserConfig;
}

export async function parseTopicDocument(params: {
  buffer: Buffer;
  filename: string;
  existingPillars: ContentPillar[];
  existingTopics: TopicItem[];
  onProgress?: (event: TopicParseProgressEvent) => void;
  signal?: AbortSignal;
  deps?: ParseTopicDocumentDeps;
}): Promise<TopicParseResult> {
  const resolveParser = params.deps?.resolveParser ?? resolveActiveParserConfig;
  const extract = params.deps?.extract ?? extractDocumentForParsing;
  const textInteraction = params.deps?.textInteraction ?? createTextInteraction;

  const parser = resolveParser();
  const emit = (
    phase: TopicParseProgressEvent['phase'],
    percent: number,
    message: string,
    extra?: { currentBatch?: number; totalBatches?: number },
  ) => {
    params.onProgress?.({
      type: 'progress',
      phase,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      message,
      provider: parser.provider,
      providerLabel: parser.providerLabel,
      model: parser.model,
      ...extra,
    });
  };

  emit('extracting', 16, `Extracting content from ${params.filename}…`);

  const extracted: ExtractedDocument = await extract(params.buffer, params.filename, {
    allowVision: parser.supportsVision,
    signal: params.signal,
    onProgress: (p) => {
      const scaled = 16 + p.fraction * 16; // 16% -> 32%
      emit(p.phase, scaled, p.message);
    },
  });

  const warnings = [...extracted.warnings];
  const batches: Array<{
    textExcerpt?: string;
    media?: Array<{ mime: 'image/jpeg'; data: string }>;
    pageRangeLabel?: string;
  }> = [];

  if (extracted.kind === 'pdf-vision') {
    for (let i = 0; i < extracted.pageImages.length; i += PAGES_PER_VISION_BATCH) {
      const slice = extracted.pageImages.slice(i, i + PAGES_PER_VISION_BATCH);
      const firstPage = slice[0].pageNumber;
      const lastPage = slice[slice.length - 1].pageNumber;
      batches.push({
        media: slice.map((p) => ({ mime: p.mime, data: p.data })),
        pageRangeLabel: firstPage === lastPage ? `page ${firstPage}` : `pages ${firstPage}–${lastPage}`,
      });
    }
  } else {
    for (const chunk of extracted.textChunks) {
      batches.push({ textExcerpt: chunk });
    }
  }

  if (batches.length === 0) {
    throw Object.assign(new Error('No readable content was found in this file.'), { statusCode: 400 });
  }

  const pillarByKey = new Map<string, { name: string; suggestedCode?: string }>();
  const rawTopics: Array<{ pillarName: string; title: string; learningPearl: string }> = [];
  let activePillar: string | null = null;

  for (let i = 0; i < batches.length; i += 1) {
    if (params.signal?.aborted) {
      throw Object.assign(new Error('Parsing cancelled.'), { name: 'AbortError', statusCode: 499 });
    }
    const batch = batches[i];
    const startPct = 34 + (i / batches.length) * 58; // 34% -> 92%
    const batchSuffix =
      batches.length > 1
        ? ` (batch ${i + 1} of ${batches.length}${batch.pageRangeLabel ? ` · ${batch.pageRangeLabel}` : ''})`
        : '';
    emit('parsing', startPct, `Parsing with ${parser.providerLabel}${batchSuffix}…`, {
      currentBatch: i + 1,
      totalBatches: batches.length,
    });

    const prompt = buildBatchPrompt({
      filename: params.filename,
      batchIndex: i,
      totalBatches: batches.length,
      existingPillars: params.existingPillars,
      discoveredPillars: Array.from(pillarByKey.values()).map((p) => p.name),
      activePillar,
      textExcerpt: batch.textExcerpt,
      pageRangeLabel: batch.pageRangeLabel,
    });

    const response = await textInteraction(
      'parser',
      {
        model: parser.provider === 'gemini' ? parser.model : resolveGeminiModel('text').effective,
        input: prompt,
        media: batch.media,
        system_instruction: PARSER_SYSTEM_INSTRUCTION,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: PARSED_CHUNK_SCHEMA,
        },
      },
      { signal: params.signal, maxTokens: 8192 },
    );

    const parsed = JSON.parse(response.output_text) as RawParsedChunk;

    for (const p of Array.isArray(parsed.pillars) ? parsed.pillars : []) {
      const name = cleanPillarName(p?.name ?? '');
      if (!name) continue;
      const key = normalizeKey(name);
      if (!key) continue;
      if (!pillarByKey.has(key)) {
        pillarByKey.set(key, { name, suggestedCode: cleanSuggestedCode(p.code) });
      }
    }

    for (const t of Array.isArray(parsed.topics) ? parsed.topics : []) {
      const title = cleanTopicTitle(t?.title ?? '');
      const learningPearl = cleanPearl(t?.learningPearl ?? '');
      let pillarName = cleanPillarName(t?.pillarName ?? '');
      if (!pillarName && activePillar) pillarName = activePillar;
      if (!pillarName) pillarName = 'Imported Topics';
      if (!title || !learningPearl) continue;
      if (isPlaceholderRow(pillarName, title, learningPearl)) continue;

      const pKey = normalizeKey(pillarName);
      const canonicalPillar = pillarByKey.get(pKey)?.name ?? pillarName;
      if (!pillarByKey.has(pKey)) {
        pillarByKey.set(pKey, { name: canonicalPillar });
      }
      activePillar = canonicalPillar;
      rawTopics.push({ pillarName: canonicalPillar, title, learningPearl });
    }

    const nextActive = cleanPillarName(parsed.activePillar ?? '');
    if (nextActive) {
      const key = normalizeKey(nextActive);
      activePillar = pillarByKey.get(key)?.name ?? nextActive;
    }
  }

  emit('finalizing', 96, 'Matching existing pillars & preparing review list…');

  // Match parsed pillars against existing workspace pillars (case-insensitive normalized name or code).
  const existingByName = new Map<string, ContentPillar>();
  for (const pillar of params.existingPillars) {
    existingByName.set(pillar.name.trim().toLowerCase(), pillar);
    const norm = normalizeKey(pillar.name);
    if (norm && !existingByName.has(norm)) existingByName.set(norm, pillar);
  }

  const existingTopicByTitle = new Map<string, TopicItem>();
  for (const topic of params.existingTopics) {
    if (!topic.archived) {
      existingTopicByTitle.set(topic.title.trim().toLowerCase(), topic);
    }
  }

  // Deduplicate topics within the parsed document while preserving document order.
  const seenTopicKeys = new Set<string>();
  const dedupedTopics: ParsedTopicDraft[] = [];
  const usedPillarNames = new Map<string, ParsedPillarDraft>();

  for (const row of rawTopics) {
    if (dedupedTopics.length >= MAX_PARSED_TOPICS) {
      warnings.push(`Reached the ${MAX_PARSED_TOPICS}-topic limit per import; remaining entries were omitted.`);
      break;
    }
    const titleKey = row.title.toLowerCase();
    if (seenTopicKeys.has(titleKey)) continue;
    seenTopicKeys.add(titleKey);

    const pKey = normalizeKey(row.pillarName);
    const matched =
      existingByName.get(row.pillarName.toLowerCase()) ??
      existingByName.get(pKey);
    const finalPillarName = matched ? matched.name : row.pillarName;

    if (!usedPillarNames.has(finalPillarName.toLowerCase())) {
      const meta = pillarByKey.get(pKey);
      usedPillarNames.set(finalPillarName.toLowerCase(), {
        name: finalPillarName,
        suggestedCode: matched ? matched.code : meta?.suggestedCode,
        ...(matched
          ? {
              matchedPillarId: matched.id,
              matchedPillarCode: matched.code,
              matchedPillarName: matched.name,
            }
          : {}),
      });
    }

    const existingTopic = existingTopicByTitle.get(titleKey);
    dedupedTopics.push({
      id: `parsed-${dedupedTopics.length + 1}`,
      pillarName: finalPillarName,
      title: row.title,
      learningPearl: row.learningPearl,
      ...(existingTopic ? { duplicateOfTopicCode: existingTopic.topicCode } : {}),
    });
  }

  if (dedupedTopics.length === 0) {
    throw Object.assign(
      new Error(
        `No topics or learning pearls were found in "${params.filename}". Check that the file contains filled-in rows and try again.`,
      ),
      { statusCode: 422 },
    );
  }

  return {
    filename: params.filename,
    sourceKind: extracted.kind,
    ...(extracted.pageCount ? { pageCount: extracted.pageCount } : {}),
    provider: parser.provider,
    providerLabel: parser.providerLabel,
    model: parser.model,
    pillars: Array.from(usedPillarNames.values()),
    topics: dedupedTopics,
    warnings,
  };
}
