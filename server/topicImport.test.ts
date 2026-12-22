import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import xlsx from 'node-xlsx';
import type { ContentPillar, TopicItem } from '../src/types/pipeline';
import type {
  CommitTopicImportResponse,
  TopicParseProgressEvent,
  TopicParseStreamEvent,
} from '../src/types/topicImport';
import { getAdminSettings, getProductionSettings, updateProductionSettings } from './adminSettings';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { bootstrapStorage } from './db/firstStart';
import { setSqlForTests, type Sql } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { setLogDestination } from './logger';
import { createStudioApp, installApi } from './registerRoutes';
import { correlationMiddleware } from './requestContext';
import { createTestUser } from './testSupport/authHarness';
import {
  assertAllowedTopicUploadExtension,
  extractDocumentForParsing,
  htmlToStructuredMarkdown,
  rtfToPlainText,
} from './topicImportExtractor';
import { parseTopicDocument } from './topicImportParser';

const TEMPLATES_DIR = path.resolve(process.cwd(), 'docs', 'templates');

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
let baseUrl: string;
let server: ReturnType<ReturnType<typeof createStudioApp>['listen']>;
let editorCookie: string;
let adminCookie: string;

const savedEnv = {
  DATA_DIR: process.env.DATA_DIR,
  STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY,
};

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, 'login should succeed');
  const cookie = (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
  assert.ok(cookie.startsWith('mm_session='), 'mm_session cookie returned');
  return cookie;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-topic-import-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'c'.repeat(64);
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await bootstrapStorage(sql, { dataDir });
  await initAdminSettings(sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');

  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  const editor = await createTestUser(sql, { role: 'editor' });
  const admin = await createTestUser(sql, { role: 'admin' });
  editorCookie = await login(editor.user.email, editor.password!);
  adminCookie = await login(admin.user.email, admin.password!);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  await db.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (savedEnv.DATA_DIR === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedEnv.DATA_DIR;
  if (savedEnv.STUDIO_SETTINGS_KEY === undefined) delete process.env.STUDIO_SETTINGS_KEY;
  else process.env.STUDIO_SETTINGS_KEY = savedEnv.STUDIO_SETTINGS_KEY;
});

test('downloadable .doc, .xls, and .md templates exist with valid binary formats', () => {
  const docBytes = fs.readFileSync(path.join(TEMPLATES_DIR, 'mustangmation-topics-template.doc'));
  const xlsBytes = fs.readFileSync(path.join(TEMPLATES_DIR, 'mustangmation-topics-template.xls'));
  const mdText = fs.readFileSync(path.join(TEMPLATES_DIR, 'mustangmation-topics-template.md'), 'utf8');

  // OLE2 Compound Document magic bytes (D0 CF 11 E0) for genuine Word .doc and Excel .xls
  assert.deepEqual([...docBytes.subarray(0, 4)], [0xd0, 0xcf, 0x11, 0xe0]);
  assert.deepEqual([...xlsBytes.subarray(0, 4)], [0xd0, 0xcf, 0x11, 0xe0]);
  assert.match(mdText, /## Pillar:/);
});

test('extractDocumentForParsing handles .md, .xls/.xlsx, .doc (OLE2/RTF/HTML), and text .pdf', async () => {
  // Markdown
  const mdDoc = await extractDocumentForParsing(
    Buffer.from('## Money Myths\n- **Rule of 72**: Divide 72 by rate to double money.\n', 'utf8'),
    'topics.md',
  );
  assert.equal(mdDoc.kind, 'markdown');
  assert.equal(mdDoc.textChunks.length, 1);
  assert.match(mdDoc.textChunks[0], /Rule of 72/);

  // Spreadsheet (.xlsx built with node-xlsx including an Instructions sheet that should be skipped)
  const xlsBuf = Buffer.from(
    xlsx.build([
      {
        name: 'Topics',
        data: [
          ['Pillar', 'Topic Title', 'Learning Pearl'],
          ['Investing', 'Index Funds', 'Buying the haystack beats picking needles.'],
        ],
        options: {},
      },
      {
        name: 'Instructions',
        data: [
          ['Column', 'Notes'],
          ['Example Pillar', 'Ignore this example row'],
        ],
        options: {},
      },
    ]),
  );
  const sheetDoc = await extractDocumentForParsing(xlsBuf, 'plan.xlsx');
  assert.equal(sheetDoc.kind, 'spreadsheet');
  assert.match(sheetDoc.textChunks[0], /Index Funds/);
  assert.ok(!sheetDoc.textChunks[0].includes('Ignore this example row'));

  // Empty .xls template (headers only on Topics sheet) is rejected cleanly
  const emptyXls = fs.readFileSync(path.join(TEMPLATES_DIR, 'mustangmation-topics-template.xls'));
  await assert.rejects(
    extractDocumentForParsing(emptyXls, 'mustangmation-topics-template.xls'),
    /no topic rows yet/i,
  );

  // Genuine binary OLE2 .doc template extracts header/table text cleanly
  const oleDoc = fs.readFileSync(path.join(TEMPLATES_DIR, 'mustangmation-topics-template.doc'));
  const wordDoc = await extractDocumentForParsing(oleDoc, 'mustangmation-topics-template.doc');
  assert.equal(wordDoc.kind, 'word');
  assert.match(wordDoc.textChunks[0], /Pillar/);
  assert.match(wordDoc.textChunks[0], /Learning Pearl/);

  // RTF saved as .doc
  const rtfBuf = Buffer.from(
    String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}Pillar\cell Topic\cell Pearl\row Finance\cell Credit Math\cell Keep utilization under 30 percent.\row}`,
    'latin1',
  );
  const rtfExtracted = await extractDocumentForParsing(rtfBuf, 'notes.doc');
  assert.equal(rtfExtracted.kind, 'word');
  assert.match(rtfExtracted.textChunks[0], /Credit Math/);

  // HTML saved as .doc preserves table cells cleanly
  const htmlBuf = Buffer.from(
    '<html><body><table><tr><th>Pillar</th><th>Topic</th><th>Pearl</th></tr><tr><td>Scams</td><td>Quishing</td><td>Check QR URLs before paying.</td></tr></table></body></html>',
    'utf8',
  );
  const htmlExtracted = await extractDocumentForParsing(htmlBuf, 'exported.doc');
  assert.equal(htmlExtracted.kind, 'word');
  assert.match(htmlExtracted.textChunks[0], /\| Scams \| Quishing \| Check QR URLs before paying\. \|/);

  // Real text-based PDF extraction
  const guidePdf = fs.readFileSync(path.resolve(process.cwd(), 'docs', 'Mustangmation_New_User_Onboarding_Guide.pdf'));
  const pdfExtracted = await extractDocumentForParsing(guidePdf, 'guide.pdf');
  assert.equal(pdfExtracted.kind, 'pdf-text');
  assert.ok((pdfExtracted.pageCount ?? 0) > 0);
  assert.ok(pdfExtracted.textChunks.length >= 1);

  // Extension & helper checks
  assert.throws(() => assertAllowedTopicUploadExtension('video.mp4'), /Unsupported file format/);
  assert.match(htmlToStructuredMarkdown('<h2>Pillar A</h2><ul><li>Item 1</li></ul>'), /## Pillar A/);
  assert.match(rtfToPlainText(String.raw`{\rtf1 Hello\par World}`), /Hello\nWorld/);

  // Visual-only (no text layer) PDF falls back to JPEG page rendering when allowVision is true,
  // and gives a clear error when allowVision is false (e.g., text-only parser provider).
  const minimalBlankPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer<< /Size 4 /Root 1 0 R >>\nstartxref\n184\n%%EOF\n',
    'latin1',
  );
  await assert.rejects(
    extractDocumentForParsing(minimalBlankPdf, 'scanned.pdf', { allowVision: false }),
    /vision-capable AI provider/i,
  );
  const visionExtracted = await extractDocumentForParsing(minimalBlankPdf, 'scanned.pdf', { allowVision: true });
  assert.equal(visionExtracted.kind, 'pdf-vision');
  assert.equal(visionExtracted.pageImages.length, 1);
  assert.equal(visionExtracted.pageImages[0].mime, 'image/jpeg');
  assert.ok(Buffer.from(visionExtracted.pageImages[0].data, 'base64').length > 100);
});

test('parseTopicDocument routes through configured parser AI, emits progress, keeps pillar continuity, and matches existing items', async () => {
  const existingPillars: ContentPillar[] = [
    { id: 1, code: '01', name: 'Personal Finance Hacks', topicRange: '1', weight: 1.0 },
  ];
  const existingTopics: TopicItem[] = [
    {
      id: 1,
      topicCode: '001',
      pillarId: 1,
      title: 'The Rule of 72',
      learningPearl: 'Divide 72 by annual rate.',
      status: 'queued',
      priority: 1,
    },
  ];

  const progressEvents: TopicParseProgressEvent[] = [];
  const seenPrompts: string[] = [];
  let callIndex = 0;

  const result = await parseTopicDocument({
    buffer: Buffer.from('placeholder', 'utf8'),
    filename: 'multi-batch.md',
    existingPillars,
    existingTopics,
    onProgress: (ev) => progressEvents.push(ev),
    deps: {
      resolveParser: () => ({
        provider: 'anthropic',
        providerLabel: 'Anthropic (Claude)',
        model: 'claude-sonnet-5-5',
        supportsVision: true,
      }),
      extract: async () => ({
        kind: 'markdown',
        textChunks: ['Chunk 1 content', 'Chunk 2 continuation'],
        warnings: [],
      }),
      textInteraction: async (task, request) => {
        assert.equal(task, 'parser');
        seenPrompts.push(request.input);
        callIndex += 1;
        if (callIndex === 1) {
          return {
            grounding: null,
            output_text: JSON.stringify({
              activePillar: 'Space & Science Myths',
              pillars: [{ name: 'Personal Finance Hacks' }, { name: '1. Space & Science Myths' }],
              topics: [
                {
                  pillarName: 'Personal Finance Hacks',
                  title: 'The Rule of 72',
                  learningPearl: 'Divide 72 by your return rate to estimate doubling time.',
                },
                {
                  pillarName: '1. Space & Science Myths',
                  title: '1. The Moon landings were faked',
                  learningPearl: '382 kg of lunar rock and retroreflectors independently verify Apollo.',
                },
                {
                  pillarName: '[Enter Pillar 1 Name]',
                  title: '[Topic Title 1]',
                  learningPearl: '[Core learning pearl]',
                },
              ],
            }),
          };
        }
        return {
          grounding: null,
          output_text: JSON.stringify({
            activePillar: 'Space & Science Myths',
            pillars: [],
            topics: [
              {
                pillarName: '',
                title: '2. The Earth is flat',
                learningPearl: 'Shadows, eclipses, and satellite orbits prove Earth is an oblate spheroid.',
              },
            ],
          }),
        };
      },
    },
  });

  assert.equal(result.provider, 'anthropic');
  assert.equal(result.providerLabel, 'Anthropic (Claude)');
  assert.equal(result.model, 'claude-sonnet-5-5');
  assert.equal(result.pillars.length, 2);
  assert.equal(result.pillars[0].matchedPillarId, 1);
  assert.equal(result.pillars[0].matchedPillarCode, '01');
  assert.equal(result.pillars[1].name, 'Space & Science Myths');
  assert.equal(result.pillars[1].matchedPillarId, undefined);

  // Placeholder row filtered out; leading numbering stripped; batch 2 inherits activePillar
  assert.equal(result.topics.length, 3);
  assert.equal(result.topics[0].duplicateOfTopicCode, '001');
  assert.equal(result.topics[1].title, 'The Moon landings were faked');
  assert.equal(result.topics[1].pillarName, 'Space & Science Myths');
  assert.equal(result.topics[2].title, 'The Earth is flat');
  assert.equal(result.topics[2].pillarName, 'Space & Science Myths');

  // Batch 2 prompt carried forward activePillar context
  assert.match(seenPrompts[1], /Current active pillar continuing from the previous batch: "Space & Science Myths"/);

  // Progress events tracked provider and both batches
  assert.ok(progressEvents.some((e) => e.phase === 'parsing' && e.currentBatch === 1 && e.totalBatches === 2));
  assert.ok(progressEvents.some((e) => e.phase === 'parsing' && e.currentBatch === 2 && e.totalBatches === 2));
  assert.ok(progressEvents.every((e) => e.provider === 'anthropic' && e.providerLabel === 'Anthropic (Claude)'));
});

test('Admin parser AI route updates, persists, exposes via settings summary, and stays backward compatible', async () => {
  const initial = getProductionSettings();
  assert.equal(initial.routing.parser, 'gemini');

  // Legacy client omitting `parser` keeps working
  const { parser: _omitted, ...legacyRouting } = initial.routing;
  assert.equal(await updateProductionSettings(legacyRouting, initial.elevenLabsVoiceId), true);
  assert.equal(getProductionSettings().routing.parser, 'gemini');

  // Invalid parser provider is rejected
  assert.equal(
    await updateProductionSettings({ ...initial.routing, parser: 'elevenlabs' }, initial.elevenLabsVoiceId),
    false,
  );

  // Admin PUT /api/admin/settings switches parser to OpenAI
  const putRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PUT',
    headers: {
      Cookie: adminCookie,
      'Content-Type': 'application/json',
      'X-Studio-Request': '1',
    },
    body: JSON.stringify({
      routing: { ...initial.routing, parser: 'openai' },
      elevenLabsVoiceId: initial.elevenLabsVoiceId,
    }),
  });
  assert.equal(putRes.status, 200);
  assert.equal(getAdminSettings().routing.parser, 'openai');

  // Editor GET /api/settings/summary exposes the active parser choice
  const summaryRes = await fetch(`${baseUrl}/api/settings/summary`, {
    headers: { Cookie: editorCookie },
  });
  assert.equal(summaryRes.status, 200);
  const summary = (await summaryRes.json()) as { routing: { parser: string } };
  assert.equal(summary.routing.parser, 'openai');

  // Restore default gemini routing
  assert.equal(await updateProductionSettings(initial.routing, initial.elevenLabsVoiceId), true);
});

test('Template download, streaming NDJSON parse, and atomic commit API routes work end-to-end', async () => {
  // Anonymous download refused
  const anon = await fetch(`${baseUrl}/api/topics/import/templates/doc`);
  assert.equal(anon.status, 401);

  // Authenticated editor downloads .doc, .xls, and .md templates
  for (const [fmt, mime] of [
    ['doc', 'application/msword'],
    ['xls', 'application/vnd.ms-excel'],
    ['md', 'text/markdown'],
  ] as const) {
    const res = await fetch(`${baseUrl}/api/topics/import/templates/${fmt}`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('content-type') ?? '').includes(mime));
    assert.match(res.headers.get('content-disposition') ?? '', new RegExp(`mustangmation-topics-template\\.${fmt}`));
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.ok(bytes.length > 100);
  }

  const badFmt = await fetch(`${baseUrl}/api/topics/import/templates/exe`, {
    headers: { Cookie: editorCookie },
  });
  assert.equal(badFmt.status, 404);

  // Unsupported upload extension rejected before streaming
  const badExt = await fetch(`${baseUrl}/api/topics/import/parse?filename=script.exe`, {
    method: 'POST',
    headers: { Cookie: editorCookie, 'X-Studio-Request': '1', 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('abc'),
  });
  assert.equal(badExt.status, 400);

  // Parse endpoint streams NDJSON progress + error cleanly when no provider API key is configured
  const parseRes = await fetch(`${baseUrl}/api/topics/import/parse?filename=ideas.md`, {
    method: 'POST',
    headers: { Cookie: editorCookie, 'X-Studio-Request': '1', 'Content-Type': 'text/markdown' },
    body: Buffer.from('## Space\n- **Moon Landing**: Retroreflectors prove Apollo.\n'),
  });
  assert.equal(parseRes.status, 200);
  assert.match(parseRes.headers.get('content-type') ?? '', /application\/x-ndjson/);
  const lines = (await parseRes.text())
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TopicParseStreamEvent);
  assert.ok(lines.some((e) => e.type === 'progress'));
  assert.ok(lines.some((e) => e.type === 'result' || e.type === 'error'));

  // Commit endpoint creates new pillar + matched pillar + topics in exact document order at top of queue
  const beforeSnap = await (
    await fetch(`${baseUrl}/api/workspace`, { headers: { Cookie: editorCookie } })
  ).json() as { workspace: { pillars: ContentPillar[]; topics: TopicItem[] } };
  const existingPillar = beforeSnap.workspace.pillars[0];

  const commitKey = '11111111-1111-4111-8111-111111111111';
  const commitRes = await fetch(`${baseUrl}/api/topics/import/commit`, {
    method: 'POST',
    headers: {
      Cookie: editorCookie,
      'Content-Type': 'application/json',
      'X-Studio-Request': '1',
      'Idempotency-Key': commitKey,
    },
    body: JSON.stringify({
      placement: 'top',
      items: [
        {
          pillarName: 'Debunked Myths',
          title: 'Moon Landing Verification',
          learningPearl: 'Laser retroreflectors left by Apollo crews still bounce Earth beams today.',
        },
        {
          pillarName: existingPillar.name,
          title: 'Zero-Fee Index Math',
          learningPearl: 'Saving 1% in annual fees compounds into 25% more retirement wealth.',
        },
      ],
    }),
  });
  assert.equal(commitRes.status, 200);
  const committed = (await commitRes.json()) as CommitTopicImportResponse;
  assert.equal(committed.createdPillars.length, 1);
  assert.equal(committed.createdPillars[0].name, 'Debunked Myths');
  assert.equal(committed.matchedPillars.length, 1);
  assert.equal(committed.matchedPillars[0].id, existingPillar.id);
  assert.equal(committed.createdTopics.length, 2);

  // Verify priorities preserved document order at top of queue (#1 then #2)
  const afterSnap = await (
    await fetch(`${baseUrl}/api/workspace`, { headers: { Cookie: editorCookie } })
  ).json() as { workspace: { pillars: ContentPillar[]; topics: TopicItem[] } };
  const sortedActive = afterSnap.workspace.topics
    .filter((t) => !t.archived)
    .sort((a, b) => a.priority - b.priority);
  assert.equal(sortedActive[0].title, 'Moon Landing Verification');
  assert.equal(sortedActive[0].priority, 1);
  assert.equal(sortedActive[1].title, 'Zero-Fee Index Math');
  assert.equal(sortedActive[1].priority, 2);

  // Idempotent replay returns identical response without duplicating topics
  const replayRes = await fetch(`${baseUrl}/api/topics/import/commit`, {
    method: 'POST',
    headers: {
      Cookie: editorCookie,
      'Content-Type': 'application/json',
      'X-Studio-Request': '1',
      'Idempotency-Key': commitKey,
    },
    body: JSON.stringify({
      placement: 'top',
      items: [
        {
          pillarName: 'Debunked Myths',
          title: 'Moon Landing Verification',
          learningPearl: 'Laser retroreflectors left by Apollo crews still bounce Earth beams today.',
        },
        {
          pillarName: existingPillar.name,
          title: 'Zero-Fee Index Math',
          learningPearl: 'Saving 1% in annual fees compounds into 25% more retirement wealth.',
        },
      ],
    }),
  });
  assert.equal(replayRes.status, 200);
  const replayed = (await replayRes.json()) as CommitTopicImportResponse;
  assert.deepEqual(replayed, committed);
});
