import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedTranslation, localDraft, sameOffers, sourceCopy, translationInput } from '../campaign/localization';
import { applyVariant, campaignSchema, emptyCampaign, newShot, projectAssets, type Campaign } from '../campaign/model';
import { productionBrief } from '../campaign/bridge';

function ad(): Campaign {
  const base = emptyCampaign();
  return {
    ...base,
    title: 'Tasting menu',
    kind: 'video',
    market: 'English',
    product: 'Dinner',
    stageTopic: 43,
    notes: 'Invite staff',
    brief: 'Internal budget',
    brand: { ...base.brand, name: 'Casa', locked: true, disclosure: 'Weekdays only.' },
    shots: [
      { ...newShot('Dinner for 2', '$36.50 per person', 'lunch'), clipVolume: 0.43 },
      newShot('Reserve a table', 'Seats for 10'),
    ],
    voice: { id: crypto.randomUUID(), start: 0, loop: false, volume: 1 },
    soundtrack: { id: crypto.randomUUID(), start: 1, loop: true, volume: 0.3 },
    captions: true,
    narration: 'Dinner for 2. Reserve today.',
    alt: 'Dinner at Casa',
    url: 'https://example.test',
    variants: [{ key: 'B', locale: 'en-CA', headline: 'Dinner for 2', body: '$36.50 per person', cta: 'Reserve' }],
    results: [{ key: 'B', impressions: 10, clicks: 3, conversions: 2, spend: 5, revenue: 38 }],
  };
}
const french = () => ({
  scenes: [
    { number: 1, headline: 'Dîner pour 2', body: '$36.50 par personne' },
    { number: 2, headline: 'Réservez une table', body: 'Places pour 10' },
  ],
  cta: 'Réservez',
  narration: 'Dîner pour 2. Réservez.',
  alt: 'Dîner chez Casa',
});

test('a translation request includes only editorial copy, target and product identity', () => {
  const base = ad();
  const input = translationInput(applyVariant(base, base.variants[0]), ' Français ');
  assert.equal(input.copy.cta, 'Reserve');
  assert.deepEqual(Object.keys(input).sort(), ['brand', 'copy', 'market', 'product']);
  assert.equal(input.market, 'Français');
  assert.doesNotMatch(JSON.stringify(input), /Invite staff|Internal budget|example.test|Weekdays only|lunch|volume/);
});
test('a translated production starts with no approval, previous voice, notes, attached variant results or old delivery', () => {
  const source = ad();
  const before = structuredClone(source);
  const next = localDraft(source, 'French, Canada', french(), {
    url: 'https://example.test/fr',
    disclosure: 'Changed',
    keepSoundtrack: false,
  });
  assert.deepEqual(campaignSchema.parse(next), next);
  assert.deepEqual(
    next.shots.map((s) => s.headline),
    ['Dîner pour 2', 'Réservez une table'],
  );
  assert.equal(next.shots[0].clipVolume, 0);
  assert.equal(next.voice, null);
  assert.equal(next.soundtrack, null);
  assert.equal(next.stageTopic, null);
  assert.equal(next.notes, '');
  assert.deepEqual(next.results, []);
  assert.deepEqual(next.variants, []);
  assert.equal(next.brand.disclosure, 'Weekdays only.');
  assert.equal(next.url, 'https://example.test/fr');
  assert.equal(next.captions, true);
  assert.match(productionBrief(next).learningPearl, /Language and market · French, Canada/);
  assert.deepEqual(source, before);
  const unlocked = { ...source, brand: { ...source.brand, locked: false } };
  const music = localDraft(unlocked, 'fr', french(), { url: '', disclosure: 'En semaine.', keepSoundtrack: true });
  assert.deepEqual(projectAssets(music), [source.soundtrack?.id]);
  assert.equal(music.brand.disclosure, 'En semaine.');
});
test('invalid, reordered, incomplete and changed numeric offers are rejected, even for a different scene or alt text', () => {
  const source = sourceCopy(ad());
  const valid = french();
  assert.deepEqual(checkedTranslation(source, valid), valid);
  for (const wrong of [
    { ...valid, scenes: valid.scenes.slice(1) },
    { ...valid, scenes: valid.scenes.slice().reverse() },
    { ...valid, scenes: valid.scenes.map((s) => ({ ...s, body: s.body.replace('36.50', '3650') })) },
    { ...valid, scenes: valid.scenes.map((s) => ({ ...s, body: s.body.replace('$', '€') })) },
    { ...valid, cta: 'Réservez -10%' },
    { ...valid, alt: 'Visite à 5' },
    { ...valid, alt: ' ' },
    { ...valid, narration: 'Dîner pour deux.' },
    { ...valid, narration: 'z'.repeat(2001) },
    { ...valid, cta: 3 },
  ])
    assert.throws(() => checkedTranslation(source, wrong));
  assert.equal(sameOffers(source, { ...valid, cta: 'Économisez 60%' }), false);
  assert.throws(() => localDraft(ad(), ' ', valid, { url: '', disclosure: '', keepSoundtrack: false }));
});
