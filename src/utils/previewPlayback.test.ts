import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameAt, frameCount, pictureAt, playhead, soundAt } from './previewPlayback';

const timing = { durationSec: 27, narrationSpeed: 0.89, narrationLeadSec: 0.38, filmSpeed: 1.07 };

test('the audio file clock is authoritative through buffering, non-unit tempo and lead trim', () => {
  const take = { currentTime: soundAt(8, timing), duration: 25, ended: false, seeking: false };
  assert.equal(playhead(7.7, 1, timing, take), 8);
  assert.equal(playhead(8, 1, timing, take), 8);
  assert.equal(playhead(2, 1, timing, { ...take, seeking: true }), 2);
  assert.equal(playhead(0, 0.1, timing, { ...take, currentTime: 0.015 }), 0);
  assert.equal(playhead(0, 2.25, timing, null), 2.25);
  assert.equal(playhead(24, 0.3, timing, { ...take, ended: true }), 24.3);
  assert.equal(playhead(26, 0.25, timing, { ...take, duration: 22 }), 26.25);
});

test('frame selection is stable at fractional boundaries, at the last frame and after a backward seek', () => {
  assert.equal(frameCount(28.66667), 860);
  for (let i = 0; i < 810; i++) assert.equal(frameAt(i / 30, 27), i);
  assert.equal(frameAt(27, 27), 809);
  assert.equal(frameAt(-0.08, 27), 0);
  assert.equal(frameAt(20, 27), 600);
  assert.equal(frameAt(6, 27), 180);
  assert.equal(pictureAt(10, timing, 30), 10 * 1.07);
  assert.equal(pictureAt(27, timing, 28.82), 28.82 - 0.001);
  assert.equal(soundAt(10, timing), 0.38 + 0.89 * 10);
});
