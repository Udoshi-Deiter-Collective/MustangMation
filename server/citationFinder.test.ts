import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractAnthropicWebCitations,
  extractClaudeCliStreamCitations,
  extractOpenAIWebCitations,
  extractOpenRouterWebCitations,
  extractStatSections,
  findCitationsForStats,
  resolveCitationProvider,
  type CitationFinderInput,
} from './citationFinder';
import type { LinkChecker, LinkCheckView } from './linkCheck';

function makeChecker(overrides: {
  verdicts?: Record<string, Partial<LinkCheckView>>;
  redirects?: Record<string, string>;
} = {}): LinkChecker {
  return {
    async check(_ws, urls): Promise<LinkCheckView[]> {
      return urls.map((url) => {
        const hit = overrides.verdicts?.[url];
        return {
          url,
          verdict: hit?.verdict ?? 'ok',
          status: hit?.status !== undefined ? hit.status : 200,
          checkedAt: '2026-12-22T00:00:00.000Z',
        };
      });
    },
    async resolveGroundingRedirect(url: string): Promise<string> {
      return overrides.redirects?.[url] ?? url;
    },
  };
}

const SAMPLE_INPUT: CitationFinderInput = {
  workspaceId: '00000000-0000-0000-0000-000000000000',
  topic: {
    topicCode: '013',
    title: 'Measuring cloud cover',
    learningPearl: 'Cloud cover describes the fraction of the sky blocked by clouds.',
  },
  stats: [
    { index: 0, value: '42%', label: 'of observations included low clouds', existingUrls: [] },
    { index: 2, value: '7,000', label: 'height of the cloud layer in meters', existingUrls: [] },
  ],
};

test('resolveCitationProvider prefers active search-capable script route, falls back across APIs, then local CLI', () => {
  assert.equal(
    resolveCitationProvider({
      getScriptRoute: () => 'anthropic',
      hasCredential: (id) => id === 'gemini' || id === 'anthropic',
      isGroundingEnabled: () => true,
      isLocalCliAllowed: () => false,
    }),
    'anthropic',
  );

  // Non-search script route falls back to first configured API provider (gemini > anthropic > openai > openrouter).
  assert.equal(
    resolveCitationProvider({
      getScriptRoute: () => 'deepseek',
      hasCredential: (id) => id === 'openai' || id === 'openrouter',
      isGroundingEnabled: () => true,
      isLocalCliAllowed: () => false,
    }),
    'openai',
  );

  // Gemini with grounding disabled falls back to anthropic.
  assert.equal(
    resolveCitationProvider({
      getScriptRoute: () => 'gemini',
      hasCredential: (id) => id === 'gemini' || id === 'anthropic',
      isGroundingEnabled: () => false,
      isLocalCliAllowed: () => false,
    }),
    'anthropic',
  );

  // Local claude-cli fallback when no API key is configured.
  assert.equal(
    resolveCitationProvider({
      getScriptRoute: () => 'claude-cli',
      hasCredential: () => false,
      isGroundingEnabled: () => true,
      isLocalCliAllowed: () => true,
    }),
    'claude-cli',
  );

  // Refuses cleanly with 503 when no search-capable provider is available.
  assert.throws(
    () =>
      resolveCitationProvider({
        getScriptRoute: () => 'claude-cli',
        hasCredential: () => false,
        isGroundingEnabled: () => true,
        isLocalCliAllowed: () => false,
      }),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
  );
});

test('extractStatSections slices [STAT N] sections and ignores unknown indices', () => {
  const text = '[STAT 0] First finding.\n[STAT 9] Ignored.\n[STAT 2] Second finding.';
  const sections = extractStatSections(text, new Set([0, 2]));
  assert.equal(sections.length, 2);
  assert.equal(sections[0].statIndex, 0);
  assert.match(sections[0].text, /First finding/);
  assert.equal(sections[1].statIndex, 2);
  assert.match(sections[1].text, /Second finding/);
});

test('findCitationsForStats on Gemini maps grounded url_citations, resolves redirects, filters dead links, and ranks ok first', async () => {
  const jsonText = JSON.stringify({
    researchStats: [
      {
        index: 0,
        value: '42%',
        label: 'of observations included low clouds',
        verificationNote: 'A 2024 NOAA and SkyWatch survey found low clouds in roughly 42% of observations.',
      },
      {
        index: 2,
        value: '7,000',
        label: 'height of the cloud layer in meters',
        verificationNote: 'The NASA report places the cloud layer at 7,000 meters.',
      },
    ],
  });
  const stat0Start = jsonText.indexOf('"A 2024 NOAA');
  const stat0End = stat0Start + 40;
  const stat2Start = jsonText.indexOf('"The NASA report');
  const stat2End = stat2Start + 40;

  const fakeResponse = {
    steps: [
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: jsonText,
            annotations: [
              // 403 soft-blocked authoritative site (kept, ranked behind 200 ok)
              {
                type: 'url_citation',
                url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R1',
                title: 'SkyWatch Cloud Study',
                start_index: Buffer.byteLength(jsonText.slice(0, stat0Start)),
                end_index: Buffer.byteLength(jsonText.slice(0, stat0End)),
              },
              // 404 dead link (dropped!)
              {
                type: 'url_citation',
                url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/DEAD',
                title: 'Dead Page',
                start_index: Buffer.byteLength(jsonText.slice(0, stat0Start)),
                end_index: Buffer.byteLength(jsonText.slice(0, stat0End)),
              },
              // 200 ok primary source (ranked first!)
              {
                type: 'url_citation',
                url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R2',
                title: 'NOAA Cloud Report',
                start_index: Buffer.byteLength(jsonText.slice(0, stat0Start)),
                end_index: Buffer.byteLength(jsonText.slice(0, stat0End)),
              },
              // Stat 2 NASA primary source
              {
                type: 'url_citation',
                url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R3',
                title: 'NASA Cloud Heights',
                start_index: Buffer.byteLength(jsonText.slice(0, stat2Start)),
                end_index: Buffer.byteLength(jsonText.slice(0, stat2End)),
              },
            ],
          },
        ],
      },
    ],
  };

  const checker = makeChecker({
    redirects: {
      'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R1': 'https://www.skywatch.example.org/cloud-study',
      'https://vertexaisearch.cloud.google.com/grounding-api-redirect/DEAD': 'https://dead.example.org/404',
      'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R2': 'https://www.noaa.gov/cloud-report',
      'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R3': 'https://www.nasa.gov/cloud-heights',
    },
    verdicts: {
      'https://www.skywatch.example.org/cloud-study': { verdict: 'http_error', status: 403 },
      'https://dead.example.org/404': { verdict: 'http_error', status: 404 },
      'https://www.noaa.gov/cloud-report': { verdict: 'ok', status: 200 },
      'https://www.nasa.gov/cloud-heights': { verdict: 'ok', status: 200 },
    },
  });

  const result = await findCitationsForStats(SAMPLE_INPUT, {
    checker,
    now: () => Date.parse('2026-12-22T12:00:00Z'),
    getScriptRoute: () => 'gemini',
    hasCredential: (id) => id === 'gemini',
    isGroundingEnabled: () => true,
    resolveModel: () => 'gemini-4-carbon',
    geminiCreate: async () => fakeResponse,
  });

  assert.equal(result.provider, 'gemini');
  assert.equal(result.groundingStatus, 'grounded');
  const stat0 = result.byStatIndex.get(0) ?? [];
  assert.equal(stat0.length, 2);
  // 200 OK NOAA ranked ahead of 403 SkyWatch; 404 dead link dropped.
  assert.equal(stat0[0].url, 'https://www.noaa.gov/cloud-report');
  assert.equal(stat0[0].origin, 'grounding');
  assert.equal(stat0[0].resolvedFrom, 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/R2');
  assert.equal(stat0[1].url, 'https://www.skywatch.example.org/cloud-study');

  const stat2 = result.byStatIndex.get(2) ?? [];
  assert.equal(stat2.length, 1);
  assert.equal(stat2[0].url, 'https://www.nasa.gov/cloud-heights');
  assert.equal(stat2[0].date, '2026-12-22');
  assert.equal(stat2[0].dateKind, 'accessed');
});

test('extractAnthropicWebCitations maps web_search_result_location blocks to [STAT N] with published dates', () => {
  const blocks = [
    {
      type: 'web_search_tool_result',
      content: [
        { type: 'web_search_result', url: 'https://www.nasa.gov/clouds', title: 'NASA Heights', page_age: '2025-11-01' },
      ],
    },
    { type: 'text', text: '[STAT 0] Confirmed by NOAA.' , citations: [{ type: 'web_search_result_location', url: 'https://www.noaa.gov/cloud', title: 'NOAA' }] },
    { type: 'text', text: '[STAT 2] Confirmed by NASA.', citations: [{ type: 'web_search_result_location', url: 'https://www.nasa.gov/clouds', title: 'NASA Heights' }] },
  ];
  const { perStat } = extractAnthropicWebCitations(blocks, new Set([0, 2]));
  assert.equal(perStat.get(0)?.[0].url, 'https://www.noaa.gov/cloud');
  assert.equal(perStat.get(2)?.[0].url, 'https://www.nasa.gov/clouds');
  assert.equal(perStat.get(2)?.[0].date, '2025-11-01');
  assert.equal(perStat.get(2)?.[0].dateKind, 'published');
});

test('extractOpenAIWebCitations and extractOpenRouterWebCitations map url_citation offsets to [STAT N]', () => {
  const text = '[STAT 0] NOAA reported cloud cover.\n[STAT 2] NASA reports 7,000 meters.';
  const stat0Pos = text.indexOf('NOAA');
  const stat2Pos = text.indexOf('NASA');

  const openai = extractOpenAIWebCitations(
    {
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text,
              annotations: [
                { type: 'url_citation', url: 'https://www.noaa.gov/cloud', title: 'NOAA', start_index: stat0Pos, end_index: stat0Pos + 10 },
                { type: 'url_citation', url: 'https://www.nasa.gov/clouds', title: 'NASA', start_index: stat2Pos, end_index: stat2Pos + 10 },
              ],
            },
          ],
        },
      ],
    },
    new Set([0, 2]),
  );
  assert.equal(openai.perStat.get(0)?.[0].url, 'https://www.noaa.gov/cloud');
  assert.equal(openai.perStat.get(2)?.[0].url, 'https://www.nasa.gov/clouds');

  const openrouter = extractOpenRouterWebCitations(
    {
      choices: [
        {
          message: {
            content: text,
            annotations: [
              { type: 'url_citation', url_citation: { url: 'https://www.noaa.gov/cloud', title: 'NOAA', start_index: stat0Pos, end_index: stat0Pos + 10 } },
              { type: 'url_citation', url_citation: { url: 'https://www.nasa.gov/clouds', title: 'NASA', start_index: stat2Pos, end_index: stat2Pos + 10 } },
            ],
          },
        },
      ],
    },
    new Set([0, 2]),
  );
  assert.equal(openrouter.perStat.get(0)?.[0].url, 'https://www.noaa.gov/cloud');
  assert.equal(openrouter.perStat.get(2)?.[0].url, 'https://www.nasa.gov/clouds');
});

test('extractClaudeCliStreamCitations rejects URLs not present in WebSearch tool results (D-01/D-02)', () => {
  const ndjson = [
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'WebSearch', input: { query: 'nasa cloud height' } }] },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu_1',
            content: [{ title: 'NASA Cloud Heights', url: 'https://www.nasa.gov/cloud-heights' }],
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'result',
      result: '[STAT 2] Verified at https://www.nasa.gov/cloud-heights and hallucinated https://fake-made-up.example.com/nope',
    }),
  ].join('\n');

  const { perStat } = extractClaudeCliStreamCitations(ndjson, new Set([0, 2]));
  const stat2 = perStat.get(2) ?? [];
  assert.equal(stat2.length, 1);
  assert.equal(stat2[0].url, 'https://www.nasa.gov/cloud-heights');
});

test('findCitationsForStats deduplicates against existingUrls and drops blocked/dns URLs', async () => {
  const input: CitationFinderInput = {
    ...SAMPLE_INPUT,
    stats: [
      {
        index: 0,
        value: '42%',
        label: 'cloud cover',
        existingUrls: ['https://already.example.org/source'],
      },
    ],
  };
  const jsonText = JSON.stringify({
    researchStats: [{ index: 0, value: '42%', label: 'cloud cover', verificationNote: 'Verified stat.' }],
  });
  const start = Buffer.byteLength(jsonText.slice(0, jsonText.indexOf('Verified')));
  const end = start + 10;
  const fakeResponse = {
    steps: [
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: jsonText,
            annotations: [
              { type: 'url_citation', url: 'https://already.example.org/source', title: 'Existing', start_index: start, end_index: end },
              { type: 'url_citation', url: 'http://127.0.0.1/secret', title: 'Local', start_index: start, end_index: end },
              { type: 'url_citation', url: 'https://nxdomain.invalid/report', title: 'NX', start_index: start, end_index: end },
              { type: 'url_citation', url: 'https://fresh.example.org/report', title: 'Fresh', start_index: start, end_index: end },
            ],
          },
        ],
      },
    ],
  };

  const result = await findCitationsForStats(input, {
    checker: makeChecker({
      verdicts: {
        'https://nxdomain.invalid/report': { verdict: 'dns', status: null },
        'https://fresh.example.org/report': { verdict: 'ok', status: 200 },
      },
    }),
    now: () => Date.parse('2026-12-22T12:00:00Z'),
    getScriptRoute: () => 'gemini',
    hasCredential: (id) => id === 'gemini',
    isGroundingEnabled: () => true,
    resolveModel: () => 'gemini-4-carbon',
    geminiCreate: async () => fakeResponse,
  });

  const stat0 = result.byStatIndex.get(0) ?? [];
  assert.equal(stat0.length, 1);
  assert.equal(stat0[0].url, 'https://fresh.example.org/report');
});
