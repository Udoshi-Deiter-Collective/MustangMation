import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import { audibleStems, campaignEditPlan, editCopy } from '../campaign/campaignEditingKit';
import { applyVariant, FORMATS, formats, LAYOUTS, newShot, emptyCampaign, type Campaign } from '../campaign/model';
import { paint } from '../campaign/paint';
import type { SceneMedia } from '../campaign/media';
import { parseEditReturn } from './editReturn';

const fixture = (): Campaign => ({
  ...emptyCampaign(),
  kind: 'video',
  format: 'story',
  duration: 3,
  shots: [newShot('Head out', 'Day one.'), newShot('Rest up', 'Day two.')],
  title: 'Coastal escape',
  cta: 'See more',
  market: 'en',
  notes: 'private comment',
  stageTopic: 779,
});
const track = (id: string, volume = 0.6) => ({ id, volume, loop: false, start: 0 });

test('an editing kit has only the selected creative, usable sound and public copy', () => {
  const c = fixture();
  c.voice = track('voice-private');
  c.soundtrack = track('track-private');
  c.shots[0].clipVolume = 0.5;
  c.brand.disclosure = 'Reservations required.';
  c.narration = 'Original intro';
  c.alt = 'Original';
  c.captionTrack = { duration: 3, cues: [{ start: 0.103, end: 2.5, text: c.narration }] };
  const media = { layers: new Map() } as SceneMedia;
  const original = campaignEditPlan(c, media);
  assert.deepEqual(original.captions, c.captionTrack.cues);
  assert.equal(original.captionTiming, 'edited cues');
  assert.deepEqual(Object.keys(original.audio), ['narration', 'soundtrack', 'clip-audio']);
  assert.equal(original.titleLayer, undefined);
  assert.deepEqual(parseEditReturn(JSON.stringify(original.info)), editCopy(c));
  assert.equal(original.info.requiredWording, c.brand.disclosure);
  const alt = applyVariant(c, {
    key: 'FR',
    locale: 'fr',
    headline: 'Le grand air',
    body: 'En route',
    media: '',
    cta: 'Visiter',
    sequence: { narration: 'Prenez la route.', scenes: [{ number: 2, headline: 'Le repos' }] },
  });
  const plan = campaignEditPlan(alt, media, 'FR', true);
  assert.equal(plan.variant, 'FR');
  assert.equal(plan.brand?.market, 'fr');
  assert.equal(plan.scenes[1].headline, 'Le repos');
  assert.equal(plan.captionTiming, 'estimated from transcript');
  assert.equal(plan.captions.map((s) => s.text).join(' '), 'Prenez la route.');
  assert.equal(typeof plan.titleLayer, 'function');
  assert.deepEqual(Object.keys(plan.audio), ['soundtrack']);
  assert.doesNotMatch(JSON.stringify(plan), /private|779|Original|Day one|voice-private|Head out/);
  assert.deepEqual(audibleStems({ ...alt, soundtrack: track('muted', 0) }), []);
  assert.throws(() => campaignEditPlan(emptyCampaign(), media), /video or animation/);
});

test('transparent title cards recompose over every designed placement and layout, without a burned-in subtitle', () => {
  assert.deepEqual(registerBrandFonts().missing, []);
  for (const format of formats)
    for (const layout of LAYOUTS) {
      const c = { ...fixture(), format, layout };
      c.brand.name = 'Maré';
      c.brand.disclosure = 'Dates vary.';
      c.shots[0].motion = 'None';
      const { w, h } = FORMATS[format];
      const scale = Math.min(1, 480 / Math.max(w, h));
      const make = () => createCanvas(Math.round(w * scale), Math.round(h * scale));
      const reference = make(),
        picture = make(),
        titles = make();
      const context = (canvas: typeof picture) => canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      const layers = new Map();
      const message = format + ' ' + layout;
      assert.deepEqual(paint(context(reference), c, layers, 0.4, { hold: true }), [], message);
      assert.deepEqual(paint(context(picture), c, layers, 0.4, { layer: 'picture' }), [], message);
      assert.deepEqual(paint(context(titles), c, layers, 0.4, { layer: 'titles' }), [], message);
      const data = (canvas: typeof picture) =>
        canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const text = data(titles);
      assert.equal(text[3], 0, message);
      assert.ok(
        text.some((v, i) => i % 4 === 3 && v === 255),
        message,
      );
      picture.getContext('2d').drawImage(titles, 0, 0);
      const actual = data(picture),
        expected = data(reference);
      let sum = 0;
      for (let i = 0; i < actual.length; i++) sum += Math.abs(actual[i] - expected[i]);
      assert.ok(sum / actual.length < 1, message + ' mean channel difference ' + sum / actual.length);
      const captions = { ...c, captions: true, narration: 'A fresh start.' };
      paint(context(titles), captions, layers, 0.4, { layer: 'titles' });
      const reserved = data(titles);
      paint(context(titles), { ...captions, narration: '他の言葉' }, layers, 0.4, { layer: 'titles' });
      assert.deepEqual(data(titles), reserved, message);
    }
});
