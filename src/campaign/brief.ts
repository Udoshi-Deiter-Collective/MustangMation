import { GOALS, urlAllowed, type Kind, type Format } from './model';

const fields = {
  sector: 'industry',
  industry: 'industry',
  category: 'industry',
  product: 'product',
  service: 'product',
  advertiser: 'advertiser',
  brand: 'advertiser',
  'brand name': 'advertiser',
  'product or service': 'product',
  headline: 'headline',
  tagline: 'headline',
  audience: 'audience',
  'target audience': 'audience',
  offer: 'offer',
  'supporting text': 'offer',
  body: 'offer',
  price: 'offer',
  details: 'offer',
  action: 'action',
  cta: 'action',
  'call to action': 'action',
  goal: 'goal',
  objective: 'goal',
  link: 'url',
  url: 'url',
  destination: 'url',
  'destination url': 'url',
  disclosure: 'disclosure',
  'required wording': 'disclosure',
  'required disclosure': 'disclosure',
  notes: 'internal',
  style: 'internal',
  'visual direction': 'internal',
  imagery: 'internal',
  tone: 'internal',
  avoid: 'internal',
  'private notes': 'internal',
  background: 'internal',
  format: 'internal',
  instructions: 'internal',
} as const;
type Label = (typeof fields)[keyof typeof fields];
const limit = {
  advertiser: 55,
  product: 130,
  audience: 200,
  headline: 120,
  offer: 280,
  action: 38,
  disclosure: 220,
  url: 2048,
};
const sizes: [RegExp, Format][] = [
  [/\b(?:9\s*:\s*16|1080\s*[x×]\s*1920|vertical|story|reels?)\b/i, 'story'],
  [/\b(?:16\s*:\s*9|1920\s*[x×]\s*1080|landscape|horizontal|widescreen)\b/i, 'wide'],
  [/\b(?:4\s*:\s*5|1080\s*[x×]\s*1350|portrait)\b/i, 'feed'],
  [/\b(?:1\s*:\s*1|1200\s*[x×]\s*1200|square)\b/i, 'square'],
  [/\b(?:1\.91\s*:\s*1|1200\s*[x×]\s*628)\b/i, 'link'],
  [/\b(?:2\s*:\s*3|1000\s*[x×]\s*1500)\b/i, 'pin'],
  [/\b300\s*[x×]\s*250\b/i, 'rectangle'],
  [/\b728\s*[x×]\s*90\b/i, 'banner'],
  [/\b300\s*[x×]\s*600\b/i, 'half'],
  [/\b970\s*[x×]\s*250\b/i, 'billboard'],
  [/\b320\s*[x×]\s*100\b/i, 'mobile'],
  [/\b(?:4k|3840\s*[x×]\s*2160)\b/i, 'uhd'],
];
// Infer output controls from an explicit instruction or a format line. Words
// like "square" in a product name and video descriptions on a product page are not controls.
function requestPrefix(text: string) {
  if (/^[\p{L} ]{2,24}:/u.test(text)) return '';
  const medium =
    /\b(?:ad|advertisement|promotion|campaign|reel|spot|poster|banner|image|photo|still|video|animation|gif)s?\s+(?:for|about|promoting)\b/i.exec(
      text.split('\n', 1)[0].slice(0, 135),
    );
  if (!medium || medium.index > 105) return '';
  const start = text.slice(0, medium.index);
  // A leading request can include a duration, aspect ratio and medium. For
  // bare phrases, accept only design terms so a product name stays intact.
  const instruction =
    /^(?:(?:please\s+)?(?:create|make|design|write|generate|build|draft)\s+|(?:i|we)\s+(?:need|want)\s+|(?:a|an)\s+)/i;
  const design =
    /^(?:(?:a|an|the|video|vertical|horizontal|landscape|portrait|short|still|animated|image|photo|social|instagram|tiktok|facebook|product|launch|display|banner|square|print|digital|widescreen|4k|\d+[- ]?(?:s|sec|second)s?|\d+(?:\.\d+)?\s*[:x×]\s*\d+)\s+)*$/i;
  return instruction.test(start) || design.test(start) ? text.slice(0, medium.index + medium[0].length) : '';
}
export function creativeIntent(text: string): { kind?: Kind; format?: Format; duration?: number } {
  const phrase = text.match(/(?:^|;\s*)format:\s*([^;\n]+)/im)?.[1] || requestPrefix(text.trim());
  const duration = Number(phrase.match(/\b(\d{1,2})[- ]?(?:s|secs?|seconds?)\b/i)?.[1]);
  const kind: Kind | undefined = /\b(?:animations?|animated|gifs?)\b/i.test(phrase)
    ? 'animation'
    : /\b(?:videos?|reels?|motion)\b/i.test(phrase) || duration >= 3
      ? 'video'
      : /\b(?:still|photo|image|poster|banner)s?\b/i.test(phrase)
        ? 'still'
        : undefined;
  const format = sizes.find(([pattern]) => pattern.test(phrase))?.[1];
  return { kind, format, duration: duration >= 3 && duration <= 90 ? duration : undefined };
}
const action =
  /^(?:shop now|book now|buy now|learn more|find a store|sign up(?: now)?|register(?: now)?|order (?:today|now)|try it(?: now)?|book a (?:demo|visit|table|tour)|request a demo|get (?:a quote|started|tickets|the app)|subscribe(?: now)?|download now|apply now|donate (?:today|now)|reserve (?:today|now))\s*[!.]?$/i;
const unquote = (text: string) => text.replace(/^[“"]([^"”]+)["”]$/u, '$1');
const plain = (text: string) => text.replace(/^[,.:;\s–—-]+|[,.:;\s–—-]+$/gu, '').trim();
const title = (text: string) => text.replace(/^[a-z](?=[a-z])/u, (letter) => letter.toUpperCase());

// Only copy explicitly supplied facts. Style notes, target audience and instructions
// are useful during planning and do not belong in the public message.
export function readBrief(raw: string) {
  const supplied: Partial<Record<Label, string>> = {};
  const free: string[] = [];
  for (const line of raw.split(/[\r\n]+|;\s*(?=[\p{L} ]{2,24}:)/u)) {
    const match = line.trim().match(/^([\p{L} ]{2,24}):\s*(.*)$/u);
    const key = match?.[1].trim().toLowerCase() ?? '';
    if (!match || !Object.hasOwn(fields, key)) {
      free.push(line);
      continue;
    }
    const field = fields[key as keyof typeof fields];
    const value = unquote(match[2].trim());
    if (value && field !== 'internal') supplied[field] = supplied[field] ? [supplied[field], value].join(' · ') : value;
  }
  const prose = free.join('\n').trim();
  const link = prose.match(/https?:\/\/[^\s<>“”"]+/iu)?.[0]?.replace(/[).,;!]+$/, '') || '';
  const quote = prose.match(/[“"]([^"”\n]+)["”]/u);
  const withoutQuote = quote && quote[1].length <= 120 && !supplied.headline ? prose.replace(quote[0], '') : prose;
  const remaining = withoutQuote.trim();
  const content = remaining.slice(requestPrefix(remaining).length).trim();
  const sentences = content
    .replace(/https?:\/\/[^\s<>“”"]+/giu, '')
    .split(/[\n]+|(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
  const ctaIndex = sentences.findIndex((text) => action.test(text));
  if (ctaIndex !== -1) {
    const [text] = sentences.splice(ctaIndex, 1);
    supplied.action ??= text.replace(/[!.]$/, '');
  }
  const intro = sentences[0] || '';
  const directed = /^(?:please\s+)?(?:advertise|promote|market)\s+/i.test(intro);
  const lead = intro
    .replace(/^(?:please\s+)?(?:advertise|promote|market)\s+(?:our\s+)?/i, '')
    .replace(directed ? /\s+to\s+/i : /\s+targeted at\s+/i, ' for ');
  const subject = plain(
    lead.split(
      /\s+(?:for(?!\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|sale|\d+\s+(?:people|days|hours|nights))\b)|with|featuring|targeting|aimed at)\s+|,(?!\d)|:(?!\d)|[|—]|\s+–\s+/iu,
    )[0],
  );
  const audience = lead
    .slice(subject.length)
    .match(/\s+(?:for|targeting|aimed at)\s+([^,;–—]+?)(?=\s+(?:with|featuring)\b|[,;–—]|$)/iu)?.[1];
  const offer = lead
    .slice(subject.length)
    .match(/(?:\b(?:with|featuring)\s+|[,|:–—]\s*|\bfor\s+(?=\p{Sc}|\d))(.+)$/iu)?.[1];
  const extra = sentences
    .slice(1)
    .filter(
      (text) =>
        !/^(?:(?:use|make|show|add|avoid|include|target|mention|write|highlight|focus on)\s+|no\s+(?:text|logo|music)\b)/iu.test(
          text,
        ),
    );
  const body = [offer && plain(offer), ...extra].filter(Boolean).join(' ');
  const target = supplied.url || link;
  const invalid = Object.entries(limit).find(([key, max]) => (supplied[key as Label]?.length ?? 0) > max);
  return {
    product: supplied.product || title(subject),
    advertiser: supplied.advertiser,
    industry: supplied.industry,
    headline: supplied.headline || ((quote?.[1].length ?? 0) <= 120 ? quote?.[1] : undefined),
    audience:
      supplied.audience || (audience && !/^(?:[\p{Sc}\d]|sale\b)/u.test(audience) ? plain(audience) : undefined),
    offer: supplied.offer || body,
    action: supplied.action,
    disclosure: supplied.disclosure,
    url: target && urlAllowed(target) ? target : '',
    goal: GOALS.find((goal) => goal.toLowerCase() === supplied.goal?.toLowerCase()),
    error: invalid
      ? 'Shorten the ' + invalid[0] + ' to ' + invalid[1] + ' characters.'
      : supplied.url && !urlAllowed(supplied.url)
        ? 'Check the destination URL in your brief.'
        : '',
  };
}

// For automatically inferred text, keep complete words, and never cut through
// a price or the conditions of an offer. Full direction stays in the saved brief.
export function shortCopy(value: string, max: number) {
  if (value.length <= max) return value;
  const sentences = value.split(/(?<=[.!?])\s+/);
  let result = '';
  for (const sentence of sentences) {
    const next = [result, sentence].filter(Boolean).join(' ');
    if (next.length > max) break;
    result = next;
  }
  if (result) return result;
  if (/[\p{Sc}\p{N}%]/u.test(value)) return '';
  return value
    .slice(0, max - 1)
    .replace(/\s*\S+$/u, '')
    .trim();
}
