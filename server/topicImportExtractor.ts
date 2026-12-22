import path from 'node:path';
import xlsx from 'node-xlsx';
import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';
import { createCanvas, DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import {
  ALLOWED_TOPIC_UPLOAD_EXTENSIONS,
  type TopicImportSourceKind,
  type TopicUploadExtension,
} from '../src/types/topicImport';

export const MAX_TOPIC_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_PDF_PAGES = 60;
export const MAX_TEXT_CHUNKS = 24;
const TARGET_CHUNK_CHARS = 14_000;
const PDF_RENDER_SCALE = 1.25;
const PDF_JPEG_QUALITY = 80;

export interface ExtractedPageImage {
  pageNumber: number;
  mime: 'image/jpeg';
  data: string; // base64
}

export type ExtractedDocument =
  | {
      kind: Exclude<TopicImportSourceKind, 'pdf-vision'>;
      textChunks: string[];
      pageCount?: number;
      warnings: string[];
    }
  | {
      kind: 'pdf-vision';
      pageImages: ExtractedPageImage[];
      pageCount: number;
      warnings: string[];
    };

export interface ExtractProgress {
  phase: 'extracting' | 'rendering';
  fraction: number; // 0..1 within extraction phase
  message: string;
}

function badFileError(message: string, statusCode = 400): Error {
  return Object.assign(new Error(message), { statusCode });
}

export function assertAllowedTopicUploadExtension(filename: string): TopicUploadExtension {
  const cleaned = filename.trim();
  if (!cleaned || cleaned.includes('\0')) {
    throw badFileError('Choose a PDF, Markdown (.md), Excel (.xls/.xlsx), or Word (.doc/.docx) file.');
  }
  const ext = path.extname(cleaned).toLowerCase();
  if (!(ALLOWED_TOPIC_UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
    throw badFileError(
      'Unsupported file format. Please upload a PDF (.pdf), Markdown (.md), Excel (.xls, .xlsx), or Word (.doc, .docx) file.',
    );
  }
  return ext as TopicUploadExtension;
}

function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\u00A0/g, ' ');
}

/** Splits long plain/markdown text into balanced chunks along headings or blank lines. */
export function chunkTextContent(text: string, maxChars = TARGET_CHUNK_CHARS): { chunks: string[]; truncated: boolean } {
  const cleaned = normalizeNewlines(text).trim();
  if (!cleaned) return { chunks: [], truncated: false };
  if (cleaned.length <= maxChars) return { chunks: [cleaned], truncated: false };

  const lines = cleaned.split('\n');
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  const flush = () => {
    const joined = current.join('\n').trim();
    if (joined) chunks.push(joined);
    current = [];
    currentLen = 0;
  };

  for (const line of lines) {
    const isMajorBreak = /^#{1,3}\s+/.test(line) || /^--- Page \d+ ---$/.test(line);
    if (currentLen > 0 && currentLen + line.length + 1 > maxChars) {
      flush();
    } else if (isMajorBreak && currentLen > maxChars * 0.65) {
      flush();
    }
    if (line.length > maxChars) {
      flush();
      for (let i = 0; i < line.length; i += maxChars) {
        chunks.push(line.slice(i, i + maxChars));
      }
      continue;
    }
    current.push(line);
    currentLen += line.length + 1;
  }
  flush();

  if (chunks.length > MAX_TEXT_CHUNKS) {
    return { chunks: chunks.slice(0, MAX_TEXT_CHUNKS), truncated: true };
  }
  return { chunks, truncated: false };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&rarr;/gi, '→')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Converts HTML (including mammoth output or HTML-saved .doc files) into clean structured Markdown. */
export function htmlToStructuredMarkdown(html: string): string {
  let out = html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '');

  // Render HTML tables as clean pipe-delimited rows so columns stay aligned.
  out = out.replace(/<table[\s\S]*?<\/table>/gi, (tableHtml) => {
    const rows: string[] = [];
    const trMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    for (const tr of trMatches) {
      const cellMatches = tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? [];
      const cells = cellMatches.map((cell) => stripTags(cell).replace(/\|/g, '/'));
      if (cells.some((c) => c.length > 0)) {
        rows.push(`| ${cells.join(' | ')} |`);
      }
    }
    return rows.length > 0 ? `\n${rows.join('\n')}\n` : '\n';
  });

  out = out
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, inner: string) => `\n# ${stripTags(inner)}\n`)
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, inner: string) => `\n## ${stripTags(inner)}\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, inner: string) => `\n### ${stripTags(inner)}\n`)
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (_, inner: string) => `\n#### ${stripTags(inner)}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `\n- ${stripTags(inner)}`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return decodeHtmlEntities(out)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Lightweight pure-JS RTF to plain text/tab-delimited table extractor (for RTF files saved as .doc). */
export function rtfToPlainText(rtf: string): string {
  // Drop known non-content header groups.
  let cleaned = rtf.replace(/\{\\\*?[a-z]+[^}]*\}/gi, (match) =>
    /^\{\\(?:\*\\|fonttbl|colortbl|stylesheet|info|pict|header|footer|object)/i.test(match) ? '' : match,
  );
  cleaned = cleaned
    .replace(/\\cell\b\s?/gi, '\t')
    .replace(/\\row\b\s?/gi, '\n')
    .replace(/\\par\b\s?/gi, '\n')
    .replace(/\\line\b\s?/gi, '\n')
    .replace(/\\tab\b\s?/gi, '\t')
    .replace(/\\~|\\_/g, ' ')
    .replace(/\\'([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return String.fromCharCode(code < 0 ? code + 65536 : code);
    })
    .replace(/\\[a-z]+-?\d*\s?/gi, '')
    .replace(/[{}]/g, '');

  return normalizeNewlines(cleaned)
    .split('\n')
    .map((line) => line.replace(/\t+$/g, '').trimEnd())
    .filter((line, idx, arr) => line.trim().length > 0 || (idx > 0 && arr[idx - 1].trim().length > 0))
    .join('\n')
    .trim();
}

function cleanCellValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\r\n?/g, ' ').replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractSpreadsheet(buffer: Buffer): ExtractedDocument {
  let sheets: Array<{ name: string; data: unknown[][] }>;
  try {
    sheets = xlsx.parse(buffer) as Array<{ name: string; data: unknown[][] }>;
  } catch {
    throw badFileError('Could not read this Excel spreadsheet. Make sure it is a valid .xls or .xlsx file.');
  }

  const normalizedSheets = sheets
    .map((sheet) => {
      const rows = (Array.isArray(sheet.data) ? sheet.data : [])
        .map((row) => (Array.isArray(row) ? row.map(cleanCellValue) : []))
        .filter((row) => row.some((cell) => cell.length > 0));
      return { name: sheet.name || 'Sheet1', rows };
    })
    .filter((sheet) => sheet.rows.length > 0);

  if (normalizedSheets.length === 0) {
    throw badFileError('This spreadsheet does not contain any filled rows. Add your pillars, topics, and learning pearls and try again.');
  }

  // Our downloadable .xls template has a "Topics" sheet plus an "Instructions" sheet with an example row.
  // Skip any sheet titled "Instructions" whenever another sheet has at least one data row beyond its header.
  const nonInstructionWithData = normalizedSheets.filter(
    (s) => !/^instructions?$/i.test(s.name.trim()) && s.rows.length > 1,
  );
  const selectedSheets =
    nonInstructionWithData.length > 0
      ? nonInstructionWithData
      : normalizedSheets.filter((s) => !/^instructions?$/i.test(s.name.trim()));

  if (selectedSheets.length === 0 || selectedSheets.every((s) => s.rows.length <= 1)) {
    throw badFileError(
      'The template sheet has headers but no topic rows yet. Fill in at least one row with Pillar, Topic Title, and Learning Pearl.',
    );
  }

  const chunks: string[] = [];
  const warnings: string[] = [];

  for (const sheet of selectedSheets) {
    const [headerRow, ...dataRows] = sheet.rows;
    const formatRow = (row: string[]) => `| ${row.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;
    const sheetPrefix = `### Sheet: ${sheet.name}\n${formatRow(headerRow)}\n`;

    let current = sheetPrefix;
    for (const row of dataRows) {
      const line = `${formatRow(row)}\n`;
      if (current.length + line.length > TARGET_CHUNK_CHARS && current !== sheetPrefix) {
        chunks.push(current.trim());
        current = sheetPrefix + line;
      } else {
        current += line;
      }
    }
    if (current.trim() !== sheetPrefix.trim()) {
      chunks.push(current.trim());
    }
  }

  if (chunks.length > MAX_TEXT_CHUNKS) {
    warnings.push(`Spreadsheet was very large; only the first ${MAX_TEXT_CHUNKS} batches were parsed.`);
    return { kind: 'spreadsheet', textChunks: chunks.slice(0, MAX_TEXT_CHUNKS), warnings };
  }
  return { kind: 'spreadsheet', textChunks: chunks, warnings };
}

async function extractWord(buffer: Buffer, ext: '.doc' | '.docx'): Promise<ExtractedDocument> {
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  const isOle2 =
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;
  const headText = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart();

  let extracted = '';
  if (isZip) {
    try {
      const { value: html } = await mammoth.convertToHtml({ buffer });
      extracted = htmlToStructuredMarkdown(html);
    } catch {
      throw badFileError('Could not read this .docx document. Save it again in Word or Google Docs and retry.');
    }
  } else if (isOle2) {
    try {
      const extractor = new WordExtractor();
      const doc = await extractor.extract(buffer);
      const rawBody = normalizeNewlines(doc.getBody() ?? '');
      // Strip blank table rows (like empty rows in our downloadable .doc template).
      extracted = rawBody
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/g, ''))
        .filter((line) => line.replace(/[\t\s]/g, '').length > 0)
        .join('\n')
        .trim();
    } catch {
      throw badFileError('Could not read this .doc document. Make sure it is not password-protected or corrupted.');
    }
  } else if (/^\{\\rtf/i.test(headText)) {
    extracted = rtfToPlainText(buffer.toString('latin1'));
  } else if (/^(?:<!doctype|<html|<\?xml|<table|<body)/i.test(headText)) {
    extracted = htmlToStructuredMarkdown(buffer.toString('utf8'));
  } else if (ext === '.doc') {
    // Allow plain UTF-8 / Markdown text saved with a .doc extension if mostly printable.
    const utf8 = normalizeNewlines(buffer.toString('utf8')).trim();
    const controlChars = (utf8.match(/[\x00-\x08\x0E-\x1F]/g) ?? []).length;
    if (utf8.length > 0 && controlChars / utf8.length < 0.02) {
      extracted = utf8;
    } else {
      throw badFileError('This file does not look like a readable Word (.doc or .docx) document.');
    }
  } else {
    throw badFileError('This .docx file is not a valid Word document archive.');
  }

  if (!extracted.trim()) {
    throw badFileError('This Word document appears to be empty. Add your pillars, topics, and learning pearls and try again.');
  }

  const { chunks, truncated } = chunkTextContent(extracted);
  const warnings = truncated
    ? [`Document exceeded the maximum size; only the first ${MAX_TEXT_CHUNKS} batches were parsed.`]
    : [];
  return { kind: 'word', textChunks: chunks, warnings };
}

let canvasGlobalsInstalled = false;
function ensurePdfCanvasGlobals(): void {
  if (canvasGlobalsInstalled) return;
  const g = globalThis as Record<string, unknown>;
  if (!g.Path2D) g.Path2D = Path2D;
  if (!g.DOMMatrix) g.DOMMatrix = DOMMatrix;
  if (!g.ImageData) g.ImageData = ImageData;
  canvasGlobalsInstalled = true;
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
}

function reconstructPdfPageText(items: unknown[]): string {
  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;

  for (const raw of items) {
    const item = raw as PdfTextItem;
    const str = typeof item.str === 'string' ? item.str : '';
    const y = Array.isArray(item.transform) && typeof item.transform[5] === 'number' ? item.transform[5] : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = str;
    } else if (str) {
      currentLine = currentLine && !currentLine.endsWith(' ') && !str.startsWith(' ')
        ? `${currentLine} ${str}`
        : `${currentLine}${str}`;
    }

    if (item.hasEOL) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = '';
      lastY = null;
    } else if (y !== null) {
      lastY = y;
    }
  }
  if (currentLine.trim()) lines.push(currentLine.trim());
  return lines.join('\n');
}

async function extractPdf(
  buffer: Buffer,
  opts: { onProgress?: (progress: ExtractProgress) => void; signal?: AbortSignal; allowVision: boolean },
): Promise<ExtractedDocument> {
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw badFileError('This file does not appear to be a valid PDF document.');
  }

  ensurePdfCanvasGlobals();
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    useSystemFonts: true,
    verbosity: 0,
  });

  const warnings: string[] = [];
  try {
    const doc = await task.promise;
    const totalPages = doc.numPages;
    if (totalPages === 0) {
      throw badFileError('This PDF has no pages.');
    }
    const pagesToProcess = Math.min(totalPages, MAX_PDF_PAGES);
    if (totalPages > MAX_PDF_PAGES) {
      warnings.push(`PDF has ${totalPages} pages; parsing the first ${MAX_PDF_PAGES} pages.`);
    }

    const pageTexts: string[] = [];
    let nonWhitespaceChars = 0;

    for (let pageNumber = 1; pageNumber <= pagesToProcess; pageNumber += 1) {
      if (opts.signal?.aborted) {
        throw Object.assign(new Error('Parsing cancelled.'), { name: 'AbortError', statusCode: 499 });
      }
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = reconstructPdfPageText(content.items);
      nonWhitespaceChars += text.replace(/\s+/g, '').length;
      if (text.trim()) {
        pageTexts.push(`--- Page ${pageNumber} ---\n${text}`);
      }
      opts.onProgress?.({
        phase: 'extracting',
        fraction: (pageNumber / pagesToProcess) * 0.5,
        message: `Inspecting PDF page ${pageNumber} of ${pagesToProcess}…`,
      });
    }

    const avgCharsPerPage = nonWhitespaceChars / pagesToProcess;
    if (nonWhitespaceChars >= 60 && avgCharsPerPage >= 25) {
      const combined = pageTexts.join('\n\n');
      const { chunks, truncated } = chunkTextContent(combined);
      if (truncated) {
        warnings.push(`PDF text was very long; only the first ${MAX_TEXT_CHUNKS} batches were parsed.`);
      }
      return { kind: 'pdf-text', textChunks: chunks, pageCount: pagesToProcess, warnings };
    }

    // Scanned or vector-outlined PDF (no extractable text layer): render pages to JPEG for vision AI parsing.
    if (!opts.allowVision) {
      throw badFileError(
        'This PDF contains scanned or outlined pages without selectable text. Switch "Topic & template parser" in Admin → Overview & Routing to a vision-capable AI provider (such as Google Gemini, Anthropic, OpenAI, or OpenRouter), or upload a text-based PDF, .md, .xls, or .doc file.',
        400,
      );
    }

    const pageImages: ExtractedPageImage[] = [];
    for (let pageNumber = 1; pageNumber <= pagesToProcess; pageNumber += 1) {
      if (opts.signal?.aborted) {
        throw Object.assign(new Error('Parsing cancelled.'), { name: 'AbortError', statusCode: 499 });
      }
      opts.onProgress?.({
        phase: 'rendering',
        fraction: 0.5 + (pageNumber / pagesToProcess) * 0.5,
        message: `Rendering PDF page ${pageNumber} of ${pagesToProcess} for vision parsing…`,
      });
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport,
        canvas: canvas as unknown as HTMLCanvasElement,
      }).promise;
      const jpegBuffer = canvas.toBuffer('image/jpeg', PDF_JPEG_QUALITY);
      pageImages.push({
        pageNumber,
        mime: 'image/jpeg',
        data: jpegBuffer.toString('base64'),
      });
    }

    return {
      kind: 'pdf-vision',
      pageImages,
      pageCount: pagesToProcess,
      warnings,
    };
  } catch (err) {
    if ((err as { statusCode?: number })?.statusCode) throw err;
    if ((err as { name?: string })?.name === 'PasswordException') {
      throw badFileError('This PDF is password-protected. Remove the password and upload it again.');
    }
    throw badFileError('Could not read this PDF file. Make sure it is not corrupted or encrypted.');
  } finally {
    await task.destroy().catch(() => {});
  }
}

export async function extractDocumentForParsing(
  buffer: Buffer,
  filename: string,
  opts: {
    onProgress?: (progress: ExtractProgress) => void;
    signal?: AbortSignal;
    allowVision?: boolean;
  } = {},
): Promise<ExtractedDocument> {
  if (!buffer.length) {
    throw badFileError('The uploaded file is empty.');
  }
  if (buffer.length > MAX_TOPIC_UPLOAD_BYTES) {
    throw badFileError(`File exceeds the ${Math.round(MAX_TOPIC_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`, 413);
  }
  const ext = assertAllowedTopicUploadExtension(filename);

  opts.onProgress?.({
    phase: 'extracting',
    fraction: 0.1,
    message: `Reading ${path.basename(filename)}…`,
  });

  if (ext === '.md' || ext === '.markdown') {
    const text = normalizeNewlines(buffer.toString('utf8')).trim();
    if (!text) {
      throw badFileError('This Markdown file is empty.');
    }
    const { chunks, truncated } = chunkTextContent(text);
    const warnings = truncated
      ? [`Markdown document was very large; only the first ${MAX_TEXT_CHUNKS} batches were parsed.`]
      : [];
    return { kind: 'markdown', textChunks: chunks, warnings };
  }

  if (ext === '.xls' || ext === '.xlsx') {
    return extractSpreadsheet(buffer);
  }

  if (ext === '.doc' || ext === '.docx') {
    return extractWord(buffer, ext);
  }

  return extractPdf(buffer, {
    onProgress: opts.onProgress,
    signal: opts.signal,
    allowVision: opts.allowVision ?? true,
  });
}
