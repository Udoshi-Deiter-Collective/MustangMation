import Papa from 'papaparse';
import {
  resultSchema,
  urlAllowed,
  variantSchema,
  type Asset,
  type Campaign,
  type Result,
  type Variant,
  type VariantScene,
} from './model';

export const variantColumns = ['key', 'headline', 'body', 'cta', 'locale', 'media', 'url', 'alt'];
const sequenceColumns = ['scope', 'product', 'product_image', 'narration'];
const sceneColumns = (n: number) =>
  Array.from({ length: Math.max(0, n - 1) }, (_, i) =>
    ['headline', 'body', 'media'].map((field) => 'scene_' + (i + 2) + '_' + field),
  ).flat();
const sceneHeader = /^scene[ _-]?(\d+)[ _-](headline|body|media)$/i;
export const metricColumns = ['key', 'impressions', 'clicks', 'spend', 'conversions', 'revenue'];
export type Feed = Record<string, string>[];
export type ColumnMap = Record<string, string>;

const aliases: Record<string, string[]> = {
  key: ['sku', 'id', 'variant', 'variant id', 'product id', 'creative id'],
  headline: ['title', 'product', 'name', 'product name'],
  body: ['description', 'caption', 'text', 'product description'],
  cta: ['call to action', 'action', 'button'],
  locale: ['market', 'language', 'region'],
  media: ['image', 'filename', 'visual', 'asset id', 'image filename', 'background'],
  product: ['product name'],
  product_image: ['packshot', 'product shot', 'product photo', 'cutout'],
  narration: ['script', 'transcript', 'spoken copy'],
  url: ['link', 'destination', 'product url', 'landing page', 'destination url'],
  alt: ['alt text', 'image description', 'alternative text'],
  spend: ['cost', 'amount spent'],
  revenue: ['sales', 'conversion value'],
};
export const columnsFor = (metrics: boolean) =>
  metrics ? metricColumns : [...variantColumns, 'price', ...sequenceColumns];

export function matchColumns(headers: string[], metrics: boolean): ColumnMap {
  const simplified = headers.map((key) => key.toLowerCase().replace(/[-_]+/g, ' '));
  return Object.fromEntries(
    columnsFor(metrics).map((field) => {
      const name = [field.replaceAll('_', ' '), ...(aliases[field] ?? [])].find((alias) => simplified.includes(alias));
      return [field, name ? headers[simplified.indexOf(name)] : ''];
    }),
  );
}

function mappedFeed(feed: Feed, metrics: boolean, mapping?: ColumnMap) {
  const map = mapping ?? matchColumns(Object.keys(feed[0]), metrics);
  for (const field of metrics ? metricColumns : ['headline']) {
    if (!map[field] || !Object.hasOwn(feed[0], map[field])) throw new Error(`Choose a column for ${field}.`);
  }
  return feed.map((row) => {
    const fields = Object.fromEntries(
      columnsFor(metrics)
        .filter((field) => map[field] && Object.hasOwn(row, map[field]))
        .map((field) => [field, row[map[field]]]),
    );
    if (!metrics)
      for (const [header, value] of Object.entries(row)) {
        const match = sceneHeader.exec(header);
        if (!match || !value) continue;
        const field = 'scene_' + Number(match[1]) + '_' + match[2].toLowerCase();
        if (Object.hasOwn(fields, field)) throw new Error('Use a single column for ' + field + '.');
        fields[field] = value;
      }
    return fields;
  });
}

export const writeCsv = (fields: string[], rows: (string | number)[][]) =>
  '\ufeff' + Papa.unparse({ fields, data: rows }, { escapeFormulae: true, newline: '\r\n' });

export function parseRows(value: string) {
  if (value.length > 512_000) throw new Error('Use a CSV file under 500 KB.');
  const result = Papa.parse<string[]>(value.trim(), { skipEmptyLines: 'greedy', delimitersToGuess: [',', '\t', ';'] });
  if (result.errors.length) throw new Error('Check the column separators and quotation marks in the CSV file.');
  const [head, ...rows] = result.data;
  if (!head || !rows.length) throw new Error('Add a header and at least one data row.');
  if (rows.length > 101) throw new Error('Use up to 100 variants with one original.');
  if (head.length > 256) throw new Error('Use up to 256 columns per file.');
  const header = head.map((s) => s.trim().toLowerCase());
  if (header.some((s) => !s) || new Set(header).size !== header.length)
    throw new Error('Use a unique name for each column.');
  return rows.map((row, index) => {
    if (row.length !== header.length)
      throw new Error(`Row ${index + 2} has ${row.length} columns. Expected ${header.length}.`);
    return Object.fromEntries(header.map((field, i) => [field, row[i].trim()])) as Record<string, string>;
  });
}

export function variantsFromCsv(value: string, c: Campaign, assets: Asset[]) {
  return variantsFromFeed(parseRows(value), c, assets);
}

export function variantsFromFeed(feed: Feed, c: Campaign, assets: Asset[], mapping?: ColumnMap, allScenes = false) {
  if (feed.length > 100) throw new Error('Import up to 100 variants at a time.');
  const rows = mappedFeed(feed, false, mapping);
  const seen = new Set(['original']);
  return rows.map((row, i): Variant => {
    const key = row.key || 'V' + (i + 1);
    const headline = row.headline;
    const label = 'Row ' + (i + 2);
    if (!headline) throw new Error(label + ' needs a headline, title or product.');
    if (seen.has(key.toLowerCase()))
      throw new Error('Use a unique key for row ' + (i + 2) + '. “Original” is reserved.');
    seen.add(key.toLowerCase());
    const visual = (file?: string, product = false) => {
      if (!file) return;
      const candidates = assets.filter(
        (a) =>
          (a.id === file || a.name === file) && (product ? a.mime.startsWith('image/') : !a.mime.startsWith('audio/')),
      );
      if (candidates.length !== 1)
        throw new Error(
          label +
            ' needs one matching ' +
            (product ? 'product image' : 'image or video') +
            ' in the library for “' +
            file +
            '”.',
        );
      return candidates[0].id;
    };
    if (row.url && !urlAllowed(row.url)) throw new Error(label + ' needs a valid http or https destination URL.');
    const scope = row.scope?.toLowerCase();
    if (scope && scope !== 'opening' && scope !== 'sequence')
      throw new Error(label + ' needs opening or sequence in the scope column.');
    const scenes: VariantScene[] = [];
    for (const field of Object.keys(row)) {
      const match = sceneHeader.exec(field);
      if (!match || !row[field]) continue;
      const number = Number(match[1]);
      if (number < 2 || number > c.shots.length)
        throw new Error(label + ' refers to scene ' + number + '. Use existing scenes after the opening.');
      if (scenes.some((s) => s.number === number)) continue;
      const prefix = 'scene_' + number + '_';
      const headline = row[prefix + 'headline'],
        body = row[prefix + 'body'],
        media = visual(row[prefix + 'media']);
      scenes.push({ number, ...(headline && { headline }), ...(body && { body }), ...(media && { media }) });
    }
    const extra = !!(row.product_image || row.narration || scenes.length || (row.product && row.product !== headline));
    if (!allScenes && scope === 'opening' && extra)
      throw new Error(label + ' has full ad fields. Set its scope to sequence or clear those fields.');
    const linked = allScenes || scope === 'sequence' || extra;
    const sequence = linked
      ? {
          ...(row.product && { product: row.product }),
          ...(row.product_image && { productImage: visual(row.product_image, true) }),
          ...(row.narration && { narration: row.narration }),
          ...(scenes.length && { scenes }),
        }
      : undefined;
    const variant = variantSchema.safeParse({
      key,
      headline,
      body: [row.body ?? (linked || row.price ? '' : c.shots[0].body), row.price].filter(Boolean).join(' · '),
      cta: row.cta || c.cta,
      locale: row.locale || '',
      media: visual(row.media),
      ...(row.url && { url: row.url }),
      ...(row.alt && { alt: row.alt }),
      ...(sequence && { sequence }),
    });
    if (!variant.success)
      throw new Error('Shorten ' + variant.error.issues[0].path.join(' ') + ' on row ' + (i + 2) + '.');
    return variant.data;
  });
}

export function variantSheet(rows: Variant[], sceneCount = 0) {
  const n = Math.max(sceneCount, ...rows.flatMap((v) => v.sequence?.scenes?.map((s) => s.number) ?? []));
  const extra = sceneColumns(n);
  return writeCsv(
    [...variantColumns, ...sequenceColumns, ...extra],
    rows.map((v) => {
      const q = v.sequence;
      return [
        v.key,
        v.headline,
        v.body,
        v.cta,
        v.locale,
        v.media ?? '',
        v.url ?? '',
        v.alt ?? '',
        q ? 'sequence' : 'opening',
        q?.product ?? '',
        q?.productImage ?? '',
        q?.narration ?? '',
        ...extra.map((field) => {
          const [, index, key] = field.split('_');
          return q?.scenes?.find((s) => s.number === Number(index))?.[key as 'headline' | 'body' | 'media'] ?? '';
        }),
      ];
    }),
  );
}

export function resultsFromCsv(value: string, c: Campaign) {
  return resultsFromFeed(parseRows(value), c);
}

export function resultsFromFeed(feed: Feed, c: Campaign, mapping?: ColumnMap) {
  const keys = ['Original', ...c.variants.map((v) => v.key)];
  const seen = new Set<string>();
  return mappedFeed(feed, true, mapping).map((row, i): Result => {
    const key = keys.find((k) => k.toLowerCase() === row.key?.toLowerCase());
    if (!key || seen.has(key)) throw new Error(`Row ${i + 2} needs a unique campaign variant key or Original.`);
    seen.add(key);
    const pairs = metricColumns
      .slice(1)
      .map((m) => [m, row[m] && /^\d+(?:\.\d+)?$/.test(row[m]) ? Number(row[m]) : NaN]);
    const result = resultSchema.safeParse({ ...Object.fromEntries(pairs), key });
    if (!result.success)
      throw new Error(`Enter a nonnegative number for ${result.error.issues[0].path.join(' ')} on row ${i + 2}.`);
    return result.data;
  });
}

export function rates(r: Result) {
  return {
    ctr: r.impressions ? ((r.clicks * 100) / r.impressions).toFixed(2) + '%' : '—',
    cpa: r.conversions ? (r.spend / r.conversions).toFixed(2) : '—',
    roas: r.spend ? (r.revenue / r.spend).toFixed(2) + '×' : '—',
  };
}

export function fileName(value: string) {
  return (
    value
      .normalize('NFKC')
      .replace(/[^\p{N}\p{L}-]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70)
      .toLowerCase() || 'campaign'
  );
}
