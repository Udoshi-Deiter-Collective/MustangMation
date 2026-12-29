import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creativeIntent, readBrief, shortCopy } from '../campaign/brief';
import { fromBrief } from '../campaign/catalog';
import { campaignCopy, campaignSchema, defaultKit } from '../campaign/model';

const ad = (brief: string) => fromBrief({ brief, kind: 'still', format: 'square' });
test('a structured brief separates offer details and instructions from the visible copy', () => {
  const c = ad(
    'Brand: Maré\nProduct: Weekend for two\nHeadline: “Take the long way.”\nOffer: Two nights for $349.99 through May 1.\nAudience: Couples\nCTA: Plan your stay\nNotes: Reuse only the approved shots\nDisclosure: Subject to availability.\nURL: https://example.test/stays?utm=ad',
  );
  assert.equal(c.title, 'Weekend for two');
  assert.equal(c.brand.name, 'Maré');
  assert.equal(c.shots[0].headline, 'Take the long way.');
  assert.equal(c.shots[0].body, 'Two nights for $349.99 through May 1.');
  assert.equal(c.audience, 'Couples');
  assert.equal(c.cta, 'Plan your stay');
  assert.equal(c.url, 'https://example.test/stays?utm=ad');
  assert.equal(c.brand.disclosure, 'Subject to availability.');
  assert.doesNotMatch(campaignCopy(c), /approved shots|Couples|Headline/);
  assert.match(c.brief, /approved shots/);
  campaignSchema.parse(c);
});
test('a conversational request keeps the product, audience, quote, call to action, price and dates', () => {
  const c = ad(
    'Create a 15-second video ad for Cedar coffee for day hikers with 15% off through June 7. “Ready for dawn?” Shop now.',
  );
  assert.equal(c.shots[0].headline, 'Ready for dawn?');
  assert.equal(c.product, 'Cedar coffee');
  assert.equal(c.industry, 'Food & beverage');
  assert.equal(c.audience, 'day hikers');
  assert.equal(c.cta, 'Shop now');
  assert.equal(c.shots[0].body, '15% off through June 7');
  const next = ad('Advertise our new EV to families in the Pacific Northwest. Book a demo.');
  assert.equal(next.audience, 'families in the Pacific Northwest');
  assert.equal(next.product, 'New EV');
  assert.equal(next.cta, 'Book a demo');
  assert.equal(
    readBrief('“Freedom to roam.” A coastal weekend for two. Book now.').product,
    'A coastal weekend for two',
  );
  assert.equal(readBrief('Amaya perfume for $42.00.').offer, '$42.00');
  assert.equal(readBrief('Product: Board; Price: $29; CTA: Shop; Objective: Sales').goal, 'Sales');
});
test('editing explicit details overrides inferred wording and does not invent a template endorsement', () => {
  const c = fromBrief({
    brief: 'Moonrise cream for travelers with 20% off. Order now.',
    kind: 'video',
    format: 'story',
    product: 'Beach balm',
    offer: '15% through Friday.',
    advertiser: 'Amaya',
    headline: 'At sundown.',
    action: 'Find a store',
    audience: 'Hikers',
  });
  assert.deepEqual([c.product, c.brand.name, c.audience, c.cta], ['Beach balm', 'Amaya', 'Hikers', 'Find a store']);
  assert.equal(c.shots[0].headline, 'At sundown.');
  assert.equal(c.shots[0].body, '15% through Friday.');
  assert.doesNotMatch(campaignCopy(c), /Moonrise|travelers|20%|Order now/);
  assert.equal(c.narration, 'At sundown. 15% through Friday. Find a store.');
  assert.equal(ad('Coffee for hikers').shots[0].headline, 'Coffee');
});
test('a conflicting kit disclosure, bad explicit URL or partial price is never silently accepted', () => {
  const kit = { ...defaultKit(), locked: true, name: 'Brand', disclosure: 'Residents only.' };
  assert.throws(
    () => fromBrief({ brief: 'Product: Card\nDisclosure: All customers.', kind: 'still', format: 'wide', kit }),
    /locked kit/,
  );
  assert.throws(() => ad('Product: Other\nURL: not a destination'), /destination/);
  assert.throws(() => ad('Product: X\nOffer: ' + 'X'.repeat(270) + ' $900 until Friday'), /Shorten the offer/);
  assert.equal(shortCopy('This will cost $725', 17), '');
  assert.equal(shortCopy('One sentence. Two words.', 15), 'One sentence.');
  assert.equal(ad('Brief for product photos https://example.test/photos').url, 'https://example.test/photos');
});

test('only explicit medium and placement directions set the canvas controls and length', () => {
  assert.deepEqual(creativeIntent('Create a 12-second 9:16 video ad for Cedar coffee.'), {
    kind: 'video',
    format: 'story',
    duration: 12,
  });
  assert.deepEqual(creativeIntent('A 300x250 animated banner ad for a book'), {
    kind: 'animation',
    format: 'rectangle',
    duration: undefined,
  });
  assert.equal(creativeIntent('Product: Square One video player').format, undefined);
  assert.equal(creativeIntent('Product: Square One video player').kind, undefined);
  assert.equal(creativeIntent('Product: Cedar coffee\nFormat: 6s 16:9 video').format, 'wide');
  const c = fromBrief({ brief: 'Create a 12-second 9:16 video ad for Cedar coffee.', kind: 'video', format: 'square' });
  assert.deepEqual([c.product, c.duration, c.format], ['Cedar coffee', 12, 'square']);
});

test('a chosen design never substitutes its sector, brand, facts or photo for supplied ones', async () => {
  const { catalog } = await import('../campaign/catalog');
  const look = catalog.find((item) => item.name === 'Electric reveal')!;
  const media = crypto.randomUUID();
  const c = fromBrief({
    brief: 'Brand: Acorn\nProduct: Cedar coffee\nOffer: 2 packs for $32.',
    format: 'feed',
    kind: 'still',
    look,
    media: [media],
  });
  assert.equal(c.brand.name, 'Acorn');
  assert.equal(c.brand.base, look.base);
  assert.equal(c.industry, 'Food & beverage');
  assert.equal(c.shots[0].media, media);
  assert.equal(c.shots[0].body, '2 packs for $32.');
  assert.doesNotMatch(campaignCopy(c), /Veloce|test drive/);
  assert.doesNotMatch(campaignCopy(ad('Tierra perfume for travelers')), /Élan/);
  assert.equal(creativeIntent('Product: Square One video for business').format, undefined);
  assert.equal(creativeIntent('Create a video ad for Acorn\nFormat: 300×250 still').kind, 'still');
});
test('a long offer never breaks a price or its conditions across a scene', () => {
  const offer = 'Available until July 30 at participating stores. '.repeat(3) + '$49 per month for 24 months.';
  const c = fromBrief({ brief: 'Weekend journal', kind: 'video', format: 'story', offer });
  assert.equal(c.shots[2].body, offer);
  assert.ok(campaignSchema.safeParse(c).success);
});

test('product and sector information outrank field names, links, action and style notes for category matching', () => {
  const c = ad(
    'Brand: Zest\nProduct: Sparkling blood orange\nHeadline: A splash of sun.\nOffer: Blood orange, ice cold.\nCTA: Find a store\nNotes: Use a car on the highway.',
  );
  assert.equal(c.industry, 'Food & beverage');
  assert.equal(ad('Industry: Software & SaaS\nProduct: Atlas').industry, 'Software & SaaS');
  assert.equal(ad('Sector: HVAC\nProduct: Atlas').industry, 'Construction & trades');
  assert.equal(ad('Product: Atlas\nURL: https://example.test/hospital/medical-care').industry, 'Other');
  assert.equal(ad('Product: Coffee\nOffer: Online store sale and promotion').industry, 'Food & beverage');
});
