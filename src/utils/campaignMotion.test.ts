import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import {
  activeCaption,
  captionUnits,
  eased,
  ENTRANCES,
  EASINGS,
  initialKeys,
  poseAt,
  textPose,
} from '../campaign/motion';
import { FORMATS, emptyCampaign, campaignSchema, type TextMotion } from '../campaign/model';
import { paint } from '../campaign/paint';

test('interpolation is clamped, monotonic and anchored on the original keys after a resize', () => {
  for (const easing of EASINGS) {
    assert.equal(eased(-0.01, easing), 0);
    assert.equal(eased(1.2, easing), 1);
    for (let n = 1; n <= 100; n++) assert.ok(eased(n / 100, easing) >= eased((n - 1) / 100, easing));
    const frames = initialKeys();
    const action = { mode: 'Keyframes', easing, frames } as const;
    for (const { at, ...rest } of frames) assert.deepEqual(poseAt(frames, at, easing), rest);
    assert.deepEqual(textPose(action, 0.2, 4), textPose(action, 1, 20));
  }
  assert.equal(eased(0.5, 'Ease out'), 0.875);
  assert.equal(eased(0.5, 'Ease in and out'), 0.5);
});

test('all text entrances settle in a short scene, including the last cascading line', () => {
  for (const mode of ENTRANCES) {
    const motion: TextMotion = { mode, easing: 'Ease out', duration: 2 };
    for (const length of [0.12, 5]) {
      assert.deepEqual(textPose(motion, 0.9 * length, length, 7, 8), { opacity: 1, y: 0, scale: 1, reveal: 1 });
    }
  }
  const action: TextMotion = { mode: 'Cascade', easing: 'Linear', duration: 1 };
  assert.equal(textPose(action, 0.05, 1, 1, 2).opacity, 0);
  assert.ok(textPose(action, 0.05, 1, 0, 2).opacity > 0);
});

test('ad schema preserves previous projects and rejects ambiguous key times and gain values', () => {
  const c = emptyCampaign();
  assert.deepEqual(campaignSchema.parse(c), c);
  c.shots[0].textMotion = { mode: 'Keyframes', easing: 'Ease in', frames: initialKeys() };
  c.duckingDb = 12;
  c.captionStyle = 'Karaoke';
  assert.deepEqual(campaignSchema.parse(c), c);
  for (const db of [-2, 0, 200]) assert.equal(campaignSchema.safeParse({ ...c, duckingDb: db }).success, false);
  for (const at of [0, 0.5, 100, 101]) {
    c.shots[0].textMotion.frames[1].at = at;
    assert.equal(campaignSchema.safeParse(c).success, false);
  }
});

test('word and continuous highlighting follow measured lines, including unspaced and right-to-left scripts', () => {
  const lines = ['Hello, world', 'hello again'];
  assert.deepEqual(activeCaption(lines, 0.375, 'Karaoke'), { line: 0, from: 7, to: 12, fraction: 0.5 });
  assert.deepEqual(activeCaption(lines, 0.5, 'Highlight word'), { line: 1, from: 0, to: 5, fraction: 1 });
  assert.equal(activeCaption(lines, 0, 'Plain'), null);
  assert.equal(activeCaption(lines, 1, 'Karaoke')?.fraction, 1);
  assert.ok(captionUnits(['明日の朝を楽しもう']).length > 1);
  const rtl = 'صباح الخير';
  const first = captionUnits([rtl])[0];
  assert.equal(rtl.slice(first.from, first.to), 'صباح');
});

test('rendered ad frames change with the keyframed text and retain the fixed footer', () => {
  const c = emptyCampaign();
  c.kind = 'animation';
  c.duration = 6;
  c.brand.disclosure = 'Available while supplies last.';
  c.shots[0] = {
    ...c.shots[0],
    headline: 'Rise and shine',
    media: 'plain',
    motion: 'None',
    textMotion: { mode: 'Keyframes', easing: 'Ease out', frames: initialKeys() },
  };
  const surface = createCanvas(1200, 1200);
  const ctx = surface.getContext('2d');
  const frame = (time: number) => {
    assert.deepEqual(paint(ctx as unknown as CanvasRenderingContext2D, c, new Map(), time), []);
    return Buffer.from(ctx.getImageData(0, 0, 1200, 1200).data);
  };
  const first = frame(0),
    settled = frame(1);
  assert.ok(!first.equals(settled));
  assert.ok(first.subarray(-1200 * 90 * 4).equals(settled.subarray(-1200 * 90 * 4)));
  assert.ok(first.equals(frame(0)));
});

test('display banners leave the product and disclosure in place as spoken words advance', () => {
  const c = emptyCampaign();
  c.kind = 'video';
  c.captionStyle = 'Karaoke';
  c.captions = true;
  c.narration = 'Only today. Save on your next purchase.';
  c.brand.disclosure = 'While supplies last.';
  c.brand.name = 'Mira';
  c.cta = 'Shop';
  c.duration = 5;
  c.shots[0] = { ...c.shots[0], media: 'plain', motion: 'None', headline: 'Ready to go' };
  for (const format of ['banner', 'billboard', 'mobile'] as const) {
    c.format = format;
    const { w, h } = FORMATS[format];
    const ctx = createCanvas(w, h).getContext('2d');
    function read(time: number) {
      assert.deepEqual(paint(ctx as unknown as CanvasRenderingContext2D, c, new Map(), time), [], format);
      return Buffer.from(ctx.getImageData(0, 0, w, h).data);
    }
    const start = read(0.15),
      end = read(4.8);
    assert.ok(!start.equals(end), format);
    const cutoff = 4 * w * (h - Math.round(h * 0.26));
    assert.ok(start.subarray(0, cutoff).equals(end.subarray(0, cutoff)), format);
    assert.ok(!start.subarray(cutoff).equals(end.subarray(cutoff)), format);
  }
});
