export interface GroundingAnnotation {
  url: string;
  title: string;
  /** UTF-8 byte offset (inclusive) into the raw response text. */
  start: number;
  /** UTF-8 byte offset (exclusive). */
  end: number;
}

const MAX_TITLE = 200;
const MAX_SOURCES = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function titleFor(rawTitle: unknown, url: string): string {
  const trimmed = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, MAX_TITLE) : '';
  if (trimmed) return trimmed;
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, MAX_TITLE);
  }
}

/**
 * Pulls the text and url_citation annotations out of the LAST model_output step. Annotation offsets are
 * bytes of their own text block, so they are shifted by the bytes of the blocks before them. Never throws.
 */
export function extractGrounding(response: unknown): { rawText: string; annotations: GroundingAnnotation[] } {
  const empty = { rawText: '', annotations: [] as GroundingAnnotation[] };
  if (!isRecord(response) || !Array.isArray(response.steps)) return empty;
  let step: Record<string, unknown> | null = null;
  for (const candidate of response.steps) {
    if (isRecord(candidate) && candidate.type === 'model_output') step = candidate;
  }
  if (!step || !Array.isArray(step.content)) return empty;

  let rawText = '';
  let consumedBytes = 0;
  const annotations: GroundingAnnotation[] = [];
  for (const block of step.content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    const blockBytes = Buffer.byteLength(block.text);
    if (Array.isArray(block.annotations)) {
      for (const raw of block.annotations) {
        if (!isRecord(raw) || raw.type !== 'url_citation' || typeof raw.url !== 'string' || !raw.url) continue;
        const start = finiteNumber(raw.start_index ?? raw.startIndex);
        const end = finiteNumber(raw.end_index ?? raw.endIndex);
        if (start === null || end === null) continue;
        const clampedStart = Math.min(Math.max(Math.trunc(start), 0), blockBytes);
        const clampedEnd = Math.min(Math.max(Math.trunc(end), 0), blockBytes);
        if (clampedEnd <= clampedStart) continue;
        annotations.push({
          url: raw.url,
          title: titleFor(raw.title, raw.url),
          start: consumedBytes + clampedStart,
          end: consumedBytes + clampedEnd,
        });
      }
    }
    rawText += block.text;
    consumedBytes += blockBytes;
  }
  return { rawText, annotations };
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

function isSpace(byte: number): boolean {
  return byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;
}

function skipSpace(buf: Buffer, from: number): number {
  let i = from;
  while (i < buf.length && isSpace(buf[i])) i += 1;
  return i;
}

/** Returns the exclusive end of the JSON value starting at `from`, or -1 when malformed. */
function skipValue(buf: Buffer, from: number): number {
  if (from >= buf.length) return -1;
  const first = buf[from];
  if (first === QUOTE) return skipString(buf, from);
  if (first === 0x7b || first === 0x5b) {
    let depth = 0;
    let i = from;
    while (i < buf.length) {
      const b = buf[i];
      if (b === QUOTE) {
        i = skipString(buf, i);
        if (i < 0) return -1;
        continue;
      }
      if (b === 0x7b || b === 0x5b) depth += 1;
      else if (b === 0x7d || b === 0x5d) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
    return -1;
  }
  let i = from;
  while (i < buf.length && buf[i] !== 0x2c && buf[i] !== 0x7d && buf[i] !== 0x5d && !isSpace(buf[i])) i += 1;
  return i > from ? i : -1;
}

function skipString(buf: Buffer, from: number): number {
  let i = from + 1;
  while (i < buf.length) {
    const b = buf[i];
    if (b === BACKSLASH) i += 2;
    else if (b === QUOTE) return i + 1;
    else i += 1;
  }
  return -1;
}

/** Byte range [start, end) of each element of the top-level `researchStats` array. */
export function statByteRanges(rawText: string): Array<[number, number]> {
  const buf = Buffer.from(rawText);
  let i = skipSpace(buf, 0);
  if (buf[i] !== 0x7b) return [];
  i += 1;
  while (i < buf.length) {
    i = skipSpace(buf, i);
    if (buf[i] === 0x7d) return [];
    if (buf[i] === 0x2c) {
      i += 1;
      continue;
    }
    if (buf[i] !== QUOTE) return [];
    const keyEnd = skipString(buf, i);
    if (keyEnd < 0) return [];
    let key: unknown;
    try {
      key = JSON.parse(buf.subarray(i, keyEnd).toString('utf8'));
    } catch {
      return [];
    }
    i = skipSpace(buf, keyEnd);
    if (buf[i] !== 0x3a) return [];
    i = skipSpace(buf, i + 1);
    if (key !== 'researchStats') {
      const next = skipValue(buf, i);
      if (next < 0) return [];
      i = next;
      continue;
    }
    if (buf[i] !== 0x5b) return [];
    const arrayEnd = skipValue(buf, i);
    if (arrayEnd < 0) return [];
    const ranges: Array<[number, number]> = [];
    let j = i + 1;
    while (j < arrayEnd - 1) {
      j = skipSpace(buf, j);
      if (buf[j] === 0x2c) {
        j += 1;
        continue;
      }
      if (j >= arrayEnd - 1) break;
      const elementEnd = skipValue(buf, j);
      if (elementEnd < 0 || elementEnd > arrayEnd) return [];
      ranges.push([j, elementEnd]);
      j = elementEnd;
    }
    return ranges;
  }
  return [];
}

export function mapAnnotationsToStats(
  rawText: string,
  annotations: GroundingAnnotation[],
): { perStat: GroundingAnnotation[][]; sources: { url: string; title: string }[] } {
  const ranges = statByteRanges(rawText);
  const perStat = ranges.map(([start, end]) => {
    const seen = new Set<string>();
    const hits: GroundingAnnotation[] = [];
    for (const a of annotations) {
      if (a.start < end && a.end > start && !seen.has(a.url)) {
        seen.add(a.url);
        hits.push(a);
      }
    }
    return hits;
  });
  const sourceMap = new Map<string, string>();
  for (const a of annotations) {
    if (!sourceMap.has(a.url) && sourceMap.size < MAX_SOURCES) sourceMap.set(a.url, a.title);
  }
  return { perStat, sources: [...sourceMap].map(([url, title]) => ({ url, title })) };
}
