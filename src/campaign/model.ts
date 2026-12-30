import { captionIssue, captionsFor, captionTranscript, MAX_CUES } from './captions';
import { CAPTION_STYLES, EASINGS, ENTRANCES } from './motion';
import { sequenceVersion } from './sequence';
import { z } from 'zod';

export const FORMATS = {
  square: { name: 'Square', ratio: '1:1', w: 1200, h: 1200, use: 'Social feeds' },
  story: { name: 'Story', ratio: '9:16', w: 1080, h: 1920, use: 'Shorts, Reels, TikTok' },
  feed: { name: 'Portrait', ratio: '4:5', w: 1080, h: 1350, use: 'Mobile feeds' },
  wide: { name: 'Landscape', ratio: '16:9', w: 1920, h: 1080, use: 'Video, presentations' },
  link: { name: 'Link ad', ratio: '1.91:1', w: 1200, h: 628, use: 'LinkedIn, display' },
  pin: { name: 'Pin', ratio: '2:3', w: 1000, h: 1500, use: 'Product pins' },
  rectangle: { name: 'Rectangle', ratio: '300 × 250', w: 300, h: 250, use: 'Display' },
  banner: { name: 'Leaderboard', ratio: '728 × 90', w: 728, h: 90, use: 'Display' },
  half: { name: 'Half page', ratio: '300 × 600', w: 300, h: 600, use: 'Display' },
  billboard: { name: 'Billboard', ratio: '970 × 250', w: 970, h: 250, use: 'Display' },
  mobile: { name: 'Mobile', ratio: '320 × 100', w: 320, h: 100, use: 'Display' },
  uhd: { name: 'Ultra HD', ratio: '4K', w: 3840, h: 2160, use: 'Digital signage' },
} as const;
export type Format = keyof typeof FORMATS;
export const formats = Object.keys(FORMATS) as Format[];
export const KINDS = ['still', 'video', 'animation'] as const;
export const kindName = { still: 'Still image', video: 'Video', animation: 'Animation' } as const;
export type Kind = typeof KINDS[number];
export const LAYOUTS = ['Cover', 'Split', 'Poster', 'Editorial', 'Center', 'Frame'] as const;
export const MOTIONS = ['Glide', 'Reveal', 'Pulse', 'Type', 'None'] as const;
export const FACES = ['Modern', 'Classic', 'Display', 'Mono'] as const;
export const GOALS = ['Awareness', 'Traffic', 'Sales', 'Leads', 'Bookings', 'Downloads', 'Recruitment', 'Donations'] as const;
export const goalsCTA = ['Learn more', 'Explore', 'Shop now', 'Get a quote', 'Book now', 'Get the app', 'Apply now', 'Donate now'];
export const ART = ['citrus', 'pace', 'silk', 'atelier', 'drive', 'coast', 'horizon', 'house', 'audio', 'lunch', 'team', 'care', 'platform', 'couture', 'finance', 'insurance', 'courses', 'cinema', 'lounge', 'workshop', 'factory', 'solar', 'harvest', 'cargo', 'fiber', 'gather', 'civic', 'talent', 'vet', 'abstract', 'plain'] as const;
export type Illustration = typeof ART[number];

export const artLabel: Record<Illustration, string> = {
  citrus: 'Blood orange soda', pace: 'Running shoe', silk: 'Summer jacket', atelier: 'Rose perfume',
  drive: 'Electric car', coast: 'Mediterranean coast', horizon: 'Dunes at dusk', house: 'Courtyard home',
  audio: 'Wireless headphones', lunch: 'Burger and fries', team: 'Business meeting', care: 'Clinic visit',
  platform: 'Glass check mark', couture: 'Violet handbag', finance: 'Payment cards', insurance: 'Umbrella over a house',
  courses: 'Evening class', cinema: 'Outdoor cinema', lounge: 'Lounge chair', workshop: 'Woodworking',
  factory: 'Machined gear', solar: 'Rooftop solar', harvest: 'Wheat field', cargo: 'Freight crossing a bridge',
  fiber: 'Optical fiber', gather: 'Community dinner', civic: 'Public plaza', talent: 'Office portrait',
  vet: 'Corgi', abstract: 'Abstract gradient', plain: 'Solid color',
};

const color = z.string().regex(/^#[a-f0-9]{6}$/i);
export const assetKey = z.union([z.enum(ART), z.uuid()]);
export const kitSchema = z.object({
  name: z.string().max(55),
  logo: z.uuid().nullable(),
  accent: color, base: color, ink: color,
  face: z.enum(FACES),
  tone: z.string().max(180),
  disclosure: z.string().max(220),
  avoid: z.string().max(300),
  locked: z.boolean(),
}).strict();
export type BrandKit = z.infer<typeof kitSchema>;

const cropSchema = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  zoom: z.number().min(1).max(3), fit: z.enum(['fill', 'contain']),
}).strict();
export type Crop = z.infer<typeof cropSchema>;

export const PACKSHOT_SAMPLE='zest-can';
export const PRODUCT_MOTION=['Still','Lift','Push in','Sway'] as const;
const productPoseSchema=z.object({
  x:z.number().min(0).max(1).optional(),y:z.number().min(0).max(1).optional(),
  size:z.number().min(.1).max(1.5).optional(),angle:z.number().min(-90).max(90).optional(),
}).strict();
const productLayerSchema=productPoseSchema.extend({
  asset:z.union([z.uuid(),z.literal(PACKSHOT_SAMPLE)]),
  shadow:z.number().min(0).max(1),motion:z.enum(PRODUCT_MOTION),
  placements:z.partialRecord(z.enum(formats),productPoseSchema).optional(),
}).strict();
export type ProductLayer=z.infer<typeof productLayerSchema>;
export type ProductPose=z.infer<typeof productPoseSchema>;

const keySchema = z.object({
  at:z.number().int().min(0).max(100), opacity:z.number().min(0).max(1),
  scale:z.number().min(.5).max(1), y:z.number().min(-1).max(1),
}).strict();
export type TextKey=z.infer<typeof keySchema>;
const textMotionSchema = z.discriminatedUnion('mode',[
  z.object({ mode:z.enum(ENTRANCES), easing:z.enum(EASINGS), duration:z.number().min(.1).max(3) }).strict(),
  z.object({ mode:z.literal('Keyframes'), easing:z.enum(EASINGS), frames:z.array(keySchema).min(2).max(12)
    .refine(keys=>keys[0]?.at===0 && keys.at(-1)?.at===100 && keys.every((k,i)=>!i || k.at>keys[i-1].at),
      'Use ordered keyframes from 0% to 100%.') }).strict(),
]);
export type TextMotion=z.infer<typeof textMotionSchema>;

export const shotSchema = cropSchema.extend({
  textMotion: textMotionSchema.optional(),
  productLayer:productLayerSchema.optional(),
  headline: z.string().max(120), body: z.string().max(280), media: assetKey,
  crops: z.partialRecord(z.enum(formats),cropSchema).optional(),
  exposure: z.number().min(-0.6).max(0.6),
  motion: z.enum(MOTIONS), weight: z.number().int().min(1).max(12),
  start: z.number().min(0).max(3600),
  clipEnd: z.number().positive().max(3600).optional(),
  clipVolume: z.number().min(0).max(1).optional(),
}).strict();
export type Shot = z.infer<typeof shotSchema>;

export const defaultCrop = ():Crop=>({ x:.5,y:.5,zoom:1,fit:'fill' });

// Overrides are per scene and placement. Relinking discards only the local crop.
export function cropFor(s:Shot,format:Format):Crop {
  const {x,y,fit,zoom}=s;
  return s.crops?.[format] ?? {x,y,fit,zoom};
}
export function cropPatch(s:Shot,format:Format,patch:Partial<Crop>):Partial<Shot> {
  return s.crops?.[format] ? {crops:{...s.crops,[format]:{...cropFor(s,format),...patch}}} : patch;
}
export function setLocalCrop(s:Shot,format:Format,local:boolean):Partial<Shot> {
  const crops={...s.crops};
  if(local) crops[format]=cropFor(s,format);
  else delete crops[format];
  return {crops:Object.keys(crops).length ? crops : undefined};
}

const sequenceSceneSchema=z.object({
  number:z.number().int().min(2).max(12),
  headline:z.string().max(120).optional(), body:z.string().max(280).optional(),media:assetKey.optional(),
}).strict();
export type VariantScene=z.infer<typeof sequenceSceneSchema>;
const sequenceSchema=z.object({
  product:z.string().max(120).optional(), productImage:z.uuid().optional(), narration:z.string().max(2000).optional(),
  scenes:z.array(sequenceSceneSchema).max(11).refine(rows=>new Set(rows.map(s=>s.number)).size===rows.length).optional(),
}).strict();
export type VariantSequence=z.infer<typeof sequenceSchema>;
export const variantSchema = z.object({
  sequence:sequenceSchema.optional(),
  key: z.string().trim().min(1).max(64), headline: z.string().max(120), body: z.string().max(280),
  cta: z.string().max(38), locale: z.string().max(24), media: assetKey.optional(),
  url: z.string().max(2048).optional(), alt: z.string().max(400).optional(),
}).strict();
export type Variant = z.infer<typeof variantSchema>;
const audio = z.object({
  id: z.uuid(), volume: z.number().min(0).max(1), start: z.number().min(0).max(3600), loop: z.boolean(), rate: z.number().min(.75).max(1.25).optional(),
}).strict().nullable();
const metric = z.number().finite().nonnegative().max(1e13);
export const resultSchema = z.object({
  key: z.string().max(64), impressions: metric.int(), clicks: metric.int(), spend: metric, conversions: metric, revenue: metric,
}).strict();
export type Result = z.infer<typeof resultSchema>;
export const campaignSchema = z.object({
  title: z.string().max(120), kind: z.enum(KINDS), format: z.enum(formats),
  market: z.string().max(60).optional(), industry: z.string().max(100), brief: z.string().max(4000), product: z.string().max(130),
  audience: z.string().max(200), goal: z.enum(GOALS), url: z.string().max(2048),
  brand: kitSchema, layout: z.enum(LAYOUTS), cta: z.string().max(38),
  shots: z.array(shotSchema).min(1).max(12), duration: z.number().int().min(3).max(90),
  captionStyle:z.enum(CAPTION_STYLES).optional(),
  captionTrack:z.object({
    duration:z.number().int().min(3).max(90),
    cues:z.array(z.object({start:z.number(),end:z.number(),text:z.string().trim().max(2000)}).strict()).min(1).max(MAX_CUES),
  }).strict().optional(),
  duckingDb:z.number().int().min(1).max(36).optional(),
  voice: audio, soundtrack: audio, narration: z.string().max(2000), captions: z.boolean(),
  variants: z.array(variantSchema).max(100), results: z.array(resultSchema).max(101),
  alt: z.string().max(400), notes: z.string().max(1500), stageTopic: z.number().int().positive().nullable(),
  textScale: z.number().min(0.65).max(1.4),
  overlay: z.number().min(0).max(1),
  align: z.enum(['auto', 'left', 'center', 'right']),
  monochrome: z.boolean(),
}).strict().refine(d => new Set(d.variants.map(row => row.key.toLowerCase())).size === d.variants.length
  && !d.variants.some(v => v.key.toLowerCase() === 'original'), 'Variant names must be unique.')
  .superRefine(({captionTrack,narration},ctx)=>{
    if(!captionTrack)return;
    const message=captionIssue(captionTrack.cues,captionTrack.duration)||
      (captionTranscript(captionTrack.cues)!==narration?'Update captions to match the current transcript.':'');
    if(message)ctx.addIssue({code:'custom',path:['captionTrack'],message});
  });
export type Campaign = z.infer<typeof campaignSchema>;
export interface DocumentRecord<T> {
  id: string;
  revision: number;
  updated: string;
  content: T;
  approved: string | null;
}
export type Project = DocumentRecord<Campaign>;
export type Kit = DocumentRecord<BrandKit>;
export type Asset = { id: string; name: string; mime: string; bytes: number; created: string; origin: string };
export interface Library { campaigns: Project[]; templates: Project[]; brands: Kit[]; assets: Asset[] }
export interface Capabilities { image: boolean; copy: boolean; voice: boolean; localVoice: boolean }
export const emptyLibrary = (): Library => ({ campaigns: [], templates: [], brands: [], assets: [] });
export const mediaUrl = (key: string) => key === 'plain' || key === 'abstract' ? '' :
  (key===PACKSHOT_SAMPLE || (ART as readonly string[]).includes(key)) ? '/campaign/' + key + '.webp' : '/api/campaigns/assets/' + key;
export const mediaType = (mime: string) => mime.split('/')[0] as 'image' | 'video' | 'audio';
export const defaultKit = (): BrandKit => ({
  name: '', accent: '#f1f2ee', base: '#131416', ink: '#ffffff', logo: null,
  face: 'Modern', tone: 'Clear and conversational', disclosure: '', avoid: '', locked: false,
});
export const newShot = (headline = '', body = '', media = 'abstract'): Shot => ({
  headline, body, media, ...defaultCrop(), exposure: 0, motion: 'Glide', weight: 1, start: 0,
});
export const emptyCampaign = (): Campaign => ({
  title: 'Untitled campaign', kind: 'still', format: 'square', industry: 'Other', product: '', brief: '', audience: '',
  goal: 'Awareness', url: '', brand: defaultKit(), layout: 'Cover', cta: 'Learn more', shots: [newShot()],
  duration: 15, voice: null, soundtrack: null, narration: '', captions: false, variants: [], results: [],
  notes: '', alt: '', stageTopic: null, textScale: 1, overlay: .76, align: 'auto', monochrome: false,
});

// A reusable template has no production, review or performance context.
export const templateContent = (c: Campaign): Campaign => ({...c, title:c.title.trim(), notes:'', results:[], stageTopic:null});

export function projectAssets(content: Campaign | BrandKit) {
  const ids = 'shots' in content ? [
    ...content.shots.flatMap(s => [s.media,s.productLayer?.asset]), ...content.variants.flatMap(v=>[v.media,v.sequence?.productImage,...(v.sequence?.scenes??[]).map(s=>s.media)]),
    content.brand.logo, content.voice?.id, content.soundtrack?.id,
  ] : [content.logo];
  return [...new Set(ids.filter((id): id is string => Boolean(id) && id!==PACKSHOT_SAMPLE && !(ART as readonly unknown[]).includes(id)))];
}

export function assetUsesValid(content: Campaign | BrandKit, assets: Pick<Asset, 'id' | 'mime'>[]) {
  const mime = (id?: string | null) => assets.find(a => a.id === id)?.mime ?? '';
  const logo = 'shots' in content ? content.brand.logo : content.logo;
  if (logo && !mime(logo).startsWith('image/')) return false;
  if (!('shots' in content)) return true;
  if ([content.voice, content.soundtrack].some(a => a && !mime(a.id).startsWith('audio/'))) return false;
  if(content.shots.some(({productLayer:p})=>p && p.asset!==PACKSHOT_SAMPLE && !mime(p.asset).startsWith('image/')))return false;
  if (content.shots.some(s=>s.clipVolume && !mime(s.media).startsWith('video/'))) return false;
  if(content.variants.some(v=>v.sequence?.productImage&&!mime(v.sequence.productImage).startsWith('image/')))return false;
  const visuals = [...content.shots, ...content.variants,...content.variants.flatMap(v=>v.sequence?.scenes??[])];
  return visuals.every(v => !v.media || (ART as readonly string[]).includes(v.media) || /^(image|video)\//.test(mime(v.media)));
}

export function applyVariant(c: Campaign, v?: Variant): Campaign {
  if (!v) return c;
  if(v.sequence)return sequenceVersion(c,v,v.sequence);
  return { ...c, cta: v.cta, url: v.url?.trim() || c.url, alt: v.alt?.trim() || c.alt, shots: c.shots.map((s, i) => i !== 0 ? s : {
    ...s, headline: v.headline, body: v.body, media: v.media || s.media,
    ...(v.media && v.media!==s.media ? {clipVolume:undefined,clipEnd:undefined,start:0} : {}),
  }) };
}

/** Publishing and production bind approvals to a whole document. An individual
 * variant gets a separate draft so the original can never be sent in its place. */
export function variantDraft(c:Campaign, row:Variant):Campaign {
  const label=row.key.trim();
  return {...applyVariant(c,row),title:c.title.slice(0,117-label.length).trimEnd()+' · '+label,
    ...(row.locale.trim() && {market:row.locale.trim()}),variants:[],results:[],stageTopic:null,notes:''};
}

export function verticalDraft(c:Campaign):Campaign {
  const name=c.title.trim() || 'Campaign';
  return {...c,format:'story',kind:c.kind==='still'?'video':c.kind,
    title:name.slice(0,113).trimEnd()+' · 9:16',results:[],stageTopic:null,notes:''};
}

export function timeline(c: Campaign) {
  const shots = c.kind === 'still' ? c.shots.slice(0, 1) : c.shots;
  const total = shots.reduce((sum, s) => sum + s.weight, 0);
  let units = 0;
  return shots.map((s, index) => {
    const start = units * c.duration / total;
    units += s.weight;
    const end = units * c.duration / total;
    return { shot: s, start, end, index, length: end - start };
  });
}

export function atTime(c: Campaign, t: number) {
  const spans = timeline(c);
  const current = spans.find(s => t < s.end) ?? spans[spans.length - 1];
  return { ...current, progress: Math.max(0, Math.min(1, (t - current.start) / current.length)) };
}

export function campaignCopy(c: Campaign) {
  return [c.shots[0].headline, c.shots[0].body, [c.cta, c.url].filter(Boolean).join(' '), c.brand.disclosure].filter(Boolean).join('\n');
}

export function urlAllowed(value: string) {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch { return false; }
}

export function readableInk(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const val = parseInt(color.slice(i, i + 2), 16) / 255;
    return val <= .04045 ? val / 12.92 : Math.pow((val + .055) / 1.055, 2.4);
  });
  return r * .2126 + g * .7152 + b * .0722 > .179 ? '#000000' : '#ffffff';
}

function checkCreative(c: Campaign) {
  const issues: string[] = [];
  const shots = timeline(c).map(t => t.shot);
  if (!c.title.trim()) issues.push('Give this campaign a name.');
  if (!c.brand.name.trim() && !c.brand.logo) issues.push('Add a brand name or logo.');
  if (shots.some(s => !s.headline.trim())) issues.push('Add a headline to every scene.');
  if (!c.cta.trim()) issues.push('Add a call to action.');
  if (c.url.trim() && !urlAllowed(c.url)) issues.push('Check the destination URL.');
  const words = [...shots.flatMap(s => [s.headline, s.body]), c.cta, c.alt, c.narration].join('\n').toLowerCase();
  const avoid = c.brand.avoid.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const word of avoid) if (words.includes(word)) issues.push('Replace restricted wording “' + word + '”.');
  if (c.voice && c.soundtrack?.id === c.voice.id) issues.push('Use separate files for voice and soundtrack.');
  if (c.captions && !c.narration.trim() && c.kind !== 'still') issues.push('Enter a transcript for captions.');
  if(c.captionTrack && c.kind!=='still') {
    const problem=captionIssue(captionsFor(c),c.duration);
    if(problem)issues.push(problem);
  }
  return issues;
}

export function campaignChecks(c: Campaign) {
  const messages = checkCreative(c);
  for (const v of c.variants) {
    if(v.sequence?.scenes?.some(scene=>scene.number>c.shots.length)){
      messages.push('Variant “'+v.key+'” has edits for a removed scene. Review its scene fields.');
      if(messages.length>=5)break;
    }
    const issues = checkCreative(applyVariant(c,v)).filter(item => !messages.includes(item));
    if (issues.length) {
      messages.push('Variant “' + v.key + '” · ' + issues[0]);
      if (messages.length >= 5) break;
    }
  }
  return messages;
}
