import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { catalog, fromDirection } from '../campaign/catalog';
import { variantsFromCsv, variantsFromFeed, parseRows, variantSheet } from '../campaign/batch';
import {
  applyVariant,
  assetUsesValid,
  campaignChecks,
  campaignSchema,
  projectAssets,
  variantDraft,
  type Asset,
} from '../campaign/model';
import { subtitleFile } from '../campaign/export';
import { packageCampaign, readCampaign, restoreCampaign } from '../campaign/portable';
import { CampaignClient } from '../campaign/client';

const file = (name: string, mime: string): Asset => ({
  id: randomUUID(),
  name,
  mime,
  created: '',
  origin: 'upload',
  bytes: 7,
});
const visual = file('tea.jpg', 'image/jpeg');
const product = file('tin.webp', 'image/webp');
const clip = file('garden.mp4', 'video/mp4');
const assets = [visual, product, clip];
const sheet =
  'sku,scope,product,headline,body,cta,product_image,media,scene_2_media,scene_3_headline,scene_3_body,link,script\nNEW,sequence,Garden tea,Break for tea,2 tins for $30,Shop now,tin.webp,tea.jpg,garden.mp4,At home or away,Conditions apply.,https://example.test/tea,Pour a cup of Garden tea.';
test('sequence rows link the product, repeated artwork and script, and keep independent copy and timings', () => {
  const c = fromDirection(catalog[0]);
  c.shots[1].clipVolume = 0.3;
  c.shots[2].start = 4;
  c.shots[2].clipEnd = 8;
  c.voice = { id: randomUUID(), volume: 1, start: 0, loop: false };
  c.soundtrack = { id: randomUUID(), volume: 0.5, start: 0, loop: true };
  c.brand.disclosure = 'Participating stores only.';
  const [row] = variantsFromCsv(sheet, c, assets);
  const v = campaignSchema.parse(variantDraft(c, row));
  assert.deepEqual(
    v.shots.map((s) => s.media),
    [visual.id, clip.id, visual.id],
  );
  assert.equal(v.product, 'Garden tea');
  assert.equal(v.url, 'https://example.test/tea');
  assert.deepEqual(
    v.shots.map((s) => s.headline),
    ['Break for tea', 'Garden tea', 'At home or away'],
  );
  assert.deepEqual(
    v.shots.map((s) => s.body),
    ['2 tins for $30', '', 'Conditions apply.'],
  );
  assert.deepEqual(
    v.shots.map((s) => s.weight),
    c.shots.map((s) => s.weight),
  );
  assert.ok(
    v.shots.every(
      (s) =>
        s.productLayer?.asset === product.id && s.clipVolume === undefined && s.clipEnd === undefined && s.start === 0,
    ),
  );
  assert.equal(v.voice, null);
  assert.ok(subtitleFile(v).includes('Garden tea'));
  assertDoesNotContainOldProduct(v);
  assert.deepEqual(v.soundtrack, c.soundtrack);
  assert.equal(v.brand.disclosure, c.brand.disclosure);
  assert.equal(c.shots[1].clipVolume, 0.3);
  assert.equal(c.shots[0].productLayer, undefined);
  assert.equal(c.shots[0].media, 'citrus');
  assert.deepEqual(variantsFromCsv(variantSheet([row]), c, assets), [row]);
});
function assertDoesNotContainOldProduct(c: ReturnType<typeof variantDraft>) {
  assert.doesNotMatch(JSON.stringify([c.shots, c.narration, c.alt, c.brief]), /bright by nature|blood orange/i);
}
test('opening tests preserve audio and other shots. Full ads change exact repetitions only', () => {
  const c = fromDirection(catalog[0]);
  c.shots.push({ ...c.shots[0], headline: 'The Zest factory', body: 'Doors open at 8.' });
  c.voice = { id: randomUUID(), volume: 1, start: 0, loop: false };
  const feed = parseRows('key,headline,body\nA,Summer tea,Leaves and herbs');
  const [hook] = variantsFromFeed(feed, c, assets);
  const v = applyVariant(c, hook);
  assert.deepEqual(v.voice, c.voice);
  assert.deepEqual(v.shots.slice(1), c.shots.slice(1));
  const [row] = variantsFromFeed(feed, c, assets, undefined, true);
  const q = applyVariant(c, row);
  assert.equal(q.shots[2].headline, 'Leaves and herbs');
  assert.equal(q.shots[3].headline, 'The Zest factory');
  assert.equal(q.shots[3].body, 'Doors open at 8.');
  assert.equal(q.voice, null);
  assert.equal(q.narration, 'Summer tea. Leaves and herbs. Find a store.');
});
test('invalid full ad files and stale scene references cannot be silently accepted', () => {
  const c = fromDirection(catalog[0]);
  const [row] = variantsFromCsv(sheet, c, assets);
  const withRow = { ...c, variants: [row] };
  assert.deepEqual(new Set(projectAssets(withRow)), new Set(assets.map((a) => a.id)));
  assert.equal(assetUsesValid(withRow, assets), true);
  assert.equal(assetUsesValid(withRow, [clip, visual]), false);
  assert.equal(assetUsesValid(withRow, [clip, visual, { ...product, mime: 'video/mp4' }]), false);
  assert.equal(assetUsesValid(withRow, [visual, product, { ...clip, mime: 'audio/wav' }]), false);
  assert.match(campaignChecks({ ...withRow, shots: c.shots.slice(0, 2) }).join(), /removed scene/);
  assert.throws(() => variantsFromCsv(sheet.replace('scene_2_media', 'scene_12_media'), c, assets), /scene 12/);
  assert.throws(() => variantsFromCsv(sheet.replace('tin.webp', 'garden.mp4'), c, assets), /product image/);
  assert.throws(() => variantsFromCsv(sheet.replace('sequence', 'unknown'), c, assets), /scope/);
  assert.throws(() => variantsFromCsv(sheet.replace('sequence', 'opening'), c, assets), /full ad fields/);
});
test('private portable files remap a product and later-scene photo used only by a full ad row', async () => {
  const guest = new CampaignClient(false);
  const restored = new CampaignClient(false);
  try {
    const c = fromDirection(catalog[0]);
    const assets = await Promise.all(
      ['tea.webp', 'image.webp'].map((name) =>
        guest.upload(new File(['RIFF1234WEBP', name], name, { type: 'image/webp' })),
      ),
    );
    c.variants = variantsFromCsv('headline,product_image,scene_3_media\nNew,tea.webp,image.webp', c, assets);
    const data = await packageCampaign(c, assets, guest);
    const { saved, assets: uploads } = await restoreCampaign(await readCampaign(data), restored);
    const next = applyVariant(saved.content, saved.content.variants[0]);
    assert.equal(next.shots[2].media, uploads.find((a) => a.name === 'image.webp')?.id);
    assert.equal(next.shots[0].productLayer?.asset, uploads.find((a) => a.name === 'tea.webp')?.id);
    assert.ok(!JSON.stringify(next).includes(assets[0].id));
  } finally {
    guest.dispose();
    restored.dispose();
  }
});
