import Papa from 'papaparse';
import { resultSchema, urlAllowed, variantSchema, type Asset, type Campaign, type Result, type Variant } from './model';

export const variantColumns = ['key','headline','body','cta','locale','media','url','alt'];
export const metricColumns = ['key','impressions','clicks','spend','conversions','revenue'];
export type Feed = Record<string,string>[];
export type ColumnMap = Record<string,string>;

const aliases: Record<string, string[]> = {
  key: ['sku','id','variant','variant id','product id','creative id'],
  headline: ['title','product','name','product name'],
  body: ['description','caption','text','product description'],
  cta: ['call to action','action','button'],
  locale: ['market','language','region'],
  media: ['image','filename','visual','asset id','image filename'],
  url: ['link','destination','product url','landing page','destination url'],
  alt: ['alt text','image description','alternative text'],
  spend: ['cost','amount spent'], revenue: ['sales','conversion value'],
};
export const columnsFor = (metrics:boolean) => metrics ? metricColumns : [...variantColumns,'price'];

export function matchColumns(headers:string[],metrics:boolean):ColumnMap {
  const simplified=headers.map(key=>key.toLowerCase().replace(/[-_]+/g,' '));
  return Object.fromEntries(columnsFor(metrics).map(field=>{
    const name=[field,...(aliases[field] ?? [])].find(alias=>simplified.includes(alias));
    return [field,name ? headers[simplified.indexOf(name)] : ''];
  }));
}

function mappedFeed(feed:Feed,metrics:boolean,mapping?:ColumnMap) {
  const map=mapping ?? matchColumns(Object.keys(feed[0]),metrics);
  for (const field of metrics ? metricColumns : ['headline']) {
    if(!map[field] || !Object.hasOwn(feed[0],map[field])) throw new Error(`Choose a column for ${field}.`);
  }
  return feed.map(row=>Object.fromEntries(columnsFor(metrics)
    .filter(field=>map[field] && Object.hasOwn(row,map[field]))
    .map(field=>[field,row[map[field]]])));
}

export const writeCsv = (fields: string[], rows: (string | number)[][]) =>
  '\ufeff' + Papa.unparse({ fields, data: rows }, { escapeFormulae: true, newline: '\r\n' });

export function parseRows(value: string) {
  if (value.length > 512_000) throw new Error('Use a CSV file under 500 KB.');
  const result = Papa.parse<string[]>(value.trim(), { skipEmptyLines: 'greedy', delimitersToGuess: [',','\t',';'] });
  if (result.errors.length) throw new Error('Check the column separators and quotation marks in the CSV file.');
  const [head, ...rows] = result.data;
  if (!head || !rows.length) throw new Error('Add a header and at least one data row.');
  if (rows.length > 101) throw new Error('Use up to 100 variants with one original.');
  if (head.length > 256) throw new Error('Use up to 256 columns per file.');
  const header = head.map(s => s.trim().toLowerCase());
  if (header.some(s => !s) || new Set(header).size !== header.length) throw new Error('Use a unique name for each column.');
  return rows.map((row, index) => {
    if (row.length !== header.length) throw new Error(`Row ${index + 2} has ${row.length} columns. Expected ${header.length}.`);
    return Object.fromEntries(header.map((field, i) => [field, row[i].trim()])) as Record<string, string>;
  });
}

export function variantsFromCsv(value: string, c: Campaign, assets: Asset[]) {
  return variantsFromFeed(parseRows(value),c,assets);
}

export function variantsFromFeed(feed:Feed, c:Campaign, assets:Asset[], mapping?:ColumnMap) {
  if (feed.length > 100) throw new Error('Import up to 100 variants at a time.');
  const rows = mappedFeed(feed,false,mapping);
  const seen = new Set(['original']);
  return rows.map((row, i): Variant => {
    const key = row.key || 'V' + (i + 1);
    const headline = row.headline;
    if (!headline) throw new Error(`Row ${i + 2} needs a headline, title or product.`);
    if (seen.has(key.toLowerCase())) throw new Error(`Use a unique key for row ${i + 2}. “Original” is reserved.`);
    seen.add(key.toLowerCase());
    const file = row.media;
    const candidates = file ? assets.filter(a => (a.id === file || a.name === file) && !a.mime.startsWith('audio/')) : [];
    if (file && candidates.length !== 1) throw new Error(`Row ${i + 2} needs one matching image or video in the library for “${file}”.`);
    if(row.url && !urlAllowed(row.url)) throw new Error(`Row ${i+2} needs a valid http or https destination URL.`);
    const variant = variantSchema.safeParse({
      key, headline, body: [row.body ?? c.shots[0].body, row.price].filter(Boolean).join(' · '),
      cta: row.cta || c.cta, locale: row.locale || '', media: candidates[0]?.id,
      ...(row.url && {url:row.url}), ...(row.alt && {alt:row.alt}),
    });
    if (!variant.success) throw new Error(`Shorten ${variant.error.issues[0].path.join(' ')} on row ${i + 2}.`);
    return variant.data;
  });
}

export function resultsFromCsv(value: string, c: Campaign) {
  return resultsFromFeed(parseRows(value),c);
}

export function resultsFromFeed(feed:Feed,c:Campaign,mapping?:ColumnMap) {
  const keys = ['Original', ...c.variants.map(v => v.key)];
  const seen = new Set<string>();
  return mappedFeed(feed,true,mapping).map((row, i): Result => {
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
