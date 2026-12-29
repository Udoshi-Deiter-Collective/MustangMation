import Papa from 'papaparse';
import { resultSchema, variantSchema, type Asset, type Campaign, type Result, type Variant } from './model';

export const variantColumns = ['key','headline','body','cta','locale','media'];
export const metricColumns = ['key','impressions','clicks','spend','conversions','revenue'];
export const writeCsv = (fields: string[], rows: (string | number)[][]) =>
  '\ufeff' + Papa.unparse({ fields, data: rows }, { escapeFormulae: true, newline: '\r\n' });

export function parseRows(value: string) {
  if (value.length > 512_000) throw new Error('Use a CSV file under 500 KB.');
  const result = Papa.parse<string[]>(value.trim(), { skipEmptyLines: 'greedy', delimitersToGuess: [',','\t',';'] });
  if (result.errors.length) throw new Error('Check the column separators and quotation marks in the CSV file.');
  const [head, ...rows] = result.data;
  if (!head || !rows.length) throw new Error('Add a header and at least one data row.');
  if (rows.length > 101) throw new Error('Use up to 100 variants with one original.');
  const header = head.map(s => s.trim().toLowerCase());
  if (header.some(s => !s) || new Set(header).size !== header.length) throw new Error('Use a unique name for each column.');
  return rows.map((row, index) => {
    if (row.length !== header.length) throw new Error(`Row ${index + 2} has ${row.length} columns. Expected ${header.length}.`);
    return Object.fromEntries(header.map((field, i) => [field, row[i].trim()])) as Record<string, string>;
  });
}

export function variantsFromCsv(value: string, c: Campaign, assets: Asset[]) {
  const rows = parseRows(value);
  if (rows.length > 100) throw new Error('Import up to 100 variants at a time.');
  const seen = new Set(['original']);
  return rows.map((row, i): Variant => {
    const key = row.key || row.sku || row.id || 'V' + (i + 1);
    const headline = row.headline || row.title || row.product;
    if (!headline) throw new Error(`Row ${i + 2} needs a headline, title or product.`);
    if (seen.has(key.toLowerCase())) throw new Error(`Use a unique key for row ${i + 2}. “Original” is reserved.`);
    seen.add(key.toLowerCase());
    const file = row.media || row.image || row.filename;
    const candidates = file ? assets.filter(a => (a.id === file || a.name === file) && !a.mime.startsWith('audio/')) : [];
    if (file && candidates.length !== 1) throw new Error(`Row ${i + 2} needs one matching image or video in the library for “${file}”.`);
    const variant = variantSchema.safeParse({
      key, headline, body: [row.body ?? row.description ?? c.shots[0].body, row.price].filter(Boolean).join(' · '),
      cta: row.cta || c.cta, locale: row.locale || row.market || '', media: candidates[0]?.id,
    });
    if (!variant.success) throw new Error(`Shorten ${variant.error.issues[0].path.join(' ')} on row ${i + 2}.`);
    return variant.data;
  });
}

export function resultsFromCsv(value: string, c: Campaign) {
  const keys = ['Original', ...c.variants.map(v => v.key)];
  const seen = new Set<string>();
  return parseRows(value).map((row, i): Result => {
    const key = keys.find(k => k.toLowerCase() === row.key?.toLowerCase());
    if (!key || seen.has(key)) throw new Error(`Row ${i + 2} needs a unique campaign variant key or Original.`);
    seen.add(key);
    const pairs = metricColumns.slice(1).map(m => [m, row[m] && /^\d+(?:\.\d+)?$/.test(row[m]) ? Number(row[m]) : NaN]);
    const result = resultSchema.safeParse({ ...Object.fromEntries(pairs), key });
    if (!result.success) throw new Error(`Enter a nonnegative number for ${result.error.issues[0].path.join(' ')} on row ${i + 2}.`);
    return result.data;
  });
}

export function rates(r: Result) {
  return {
    ctr: r.impressions ? (r.clicks * 100 / r.impressions).toFixed(2) + '%' : '—',
    cpa: r.conversions ? (r.spend / r.conversions).toFixed(2) : '—',
    roas: r.spend ? (r.revenue / r.spend).toFixed(2) + '×' : '—',
  };
}

export function fileName(value: string) {
  return value.normalize('NFKC').replace(/[^\p{N}\p{L}-]+/gu, '-').replace(/^-+|-+$/g,'').slice(0, 70).toLowerCase() || 'campaign';
}
