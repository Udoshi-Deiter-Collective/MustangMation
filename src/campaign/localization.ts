import { z } from 'zod';
import { campaignSchema, shotSchema, type Campaign } from './model';

export const localCopy = z
  .object({
    scenes: z
      .array(shotSchema.pick({ headline: true, body: true }).extend({ number: z.number().int().min(1).max(12) }))
      .min(1)
      .max(12),
    cta: campaignSchema.shape.cta,
    alt: campaignSchema.shape.alt,
    narration: campaignSchema.shape.narration,
  })
  .strict();
export type LocalCopy = z.infer<typeof localCopy>;

export const translationRequest = z
  .object({
    market: z.string().trim().min(1).max(60),
    product: campaignSchema.shape.product,
    brand: campaignSchema.shape.brand.shape.name,
    copy: localCopy,
  })
  .strict()
  .refine(
    (input) => input.copy.scenes.every((scene, i) => scene.number === i + 1),
    'Use scenes in their original order.',
  );

export function sourceCopy(c: Campaign): LocalCopy {
  return {
    scenes: c.shots.map(({ headline, body }, i) => ({ number: i + 1, headline, body })),
    cta: c.cta,
    alt: c.alt,
    narration: c.narration,
  };
}

// A provider never receives review comments, account data, assets, links or internal direction.
export function translationInput(c: Campaign, market: string) {
  return { market: market.trim(), product: c.product, brand: c.brand.name, copy: sourceCopy(c) };
}

// Keep numbers, prices and discounts exactly as written. A human editor can adjust
// local punctuation after reviewing the draft side by side.
function amounts(text: string) {
  return (text.normalize('NFKC').match(/[\p{Sc}%‰]|[+−-]?\p{N}+(?:[.,]\p{N}+)*/gu) ?? []).sort().join('|');
}
function comparableFields(copy: LocalCopy) {
  return [...copy.scenes.flatMap((scene) => [scene.headline, scene.body]), copy.cta, copy.alt, copy.narration];
}
export function sameOffers(source: LocalCopy, translated: LocalCopy) {
  const next = comparableFields(translated);
  return comparableFields(source).every((value, i) => amounts(value) === amounts(next[i] ?? ''));
}

export function checkedTranslation(source: LocalCopy, value: unknown): LocalCopy {
  const translated = localCopy.parse(value);
  const next = comparableFields(translated);
  if (
    translated.scenes.length !== source.scenes.length ||
    translated.scenes.some((s, i) => s.number !== source.scenes[i].number) ||
    comparableFields(source).some((s, i) => Boolean(s.trim()) !== Boolean(next[i]?.trim())) ||
    !sameOffers(source, translated)
  ) {
    throw new Error('Check all returned fields and offers against the source.');
  }
  return translated;
}

export function localDraft(
  source: Campaign,
  market: string,
  copy: LocalCopy,
  options: { url: string; disclosure: string; keepSoundtrack: boolean },
): Campaign {
  const label = market.trim();
  if (!label || label.length > 60) throw new Error('Enter a language and market.');
  if (source.shots.length !== copy.scenes.length || copy.scenes.some((s, i) => s.number !== i + 1))
    throw new Error('Check the order of the scenes.');
  const name = source.title.trim() || source.product.trim() || 'Campaign';
  return {
    ...source,
    title: name.slice(0, 117 - label.length).trimEnd() + ' · ' + label,
    market: label,
    cta: copy.cta,
    alt: copy.alt,
    narration: copy.narration,
    captionTrack: undefined,
    url: options.url.trim(),
    brand: { ...source.brand, disclosure: source.brand.locked ? source.brand.disclosure : options.disclosure },
    shots: source.shots.map((shot, i) => ({
      ...shot,
      headline: copy.scenes[i].headline,
      body: copy.scenes[i].body,
      clipVolume: shot.clipVolume ? 0 : shot.clipVolume,
    })),
    voice: null,
    soundtrack: options.keepSoundtrack ? source.soundtrack : null,
    notes: '',
    results: [],
    variants: [],
    stageTopic: null,
  };
}
