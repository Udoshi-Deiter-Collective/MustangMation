import assert from 'node:assert/strict';
import test from 'node:test';
import { advancePlayback, sameSound, soundClock } from '../campaign/playback';

const voice = { id: 'voice', start: 0, volume: 1, loop: false };
const player = () => ({ currentTime: 0, duration: 15, paused: false, seeking: false, ended: false, error: null });

test('a slow redraw follows the voice and never skips speech to catch up with a timer', () => {
  const el = player();
  const clock = soundClock(voice, el, 5);
  el.currentTime = 5.1;
  assert.equal(advancePlayback(5, .75, clock), 5.1);
  assert.ok(sameSound(clock, soundClock({ ...voice, volume: .3 }, el, 5.1)));
  el.seeking = true;
  el.currentTime = 8;
  assert.equal(advancePlayback(5.1, .1, clock), 5.1);
  el.seeking = false;
  assert.equal(advancePlayback(5.1, .1, clock), 8);
  el.currentTime = 7.999;
  assert.equal(advancePlayback(8, .1, clock), 8);
});

test('voice trim, rate and source changes move the playhead to the new timeline', () => {
  const el = player();
  const track = { ...voice, start: 2, rate: 1.25 };
  const clock = soundClock(track, el, 1);
  el.currentTime = 7;
  assert.equal(advancePlayback(1, .05, clock), 4);
  assert.ok(!sameSound(clock, soundClock({ ...track, rate: .75 }, el, 4)));
  assert.ok(!sameSound(clock, soundClock({ ...track, start: 1.5 }, el, 4)));
  assert.ok(!sameSound(clock, soundClock(track, player(), 4)));
  el.ended = el.paused = true;
  assert.equal(advancePlayback(10.3, .04, clock), 10.4);
  assert.equal(soundClock(track, el, 10.4), null);
});

test('a repeating recording wraps its source time without sending the campaign backwards', () => {
  const el = player();
  el.duration = 3;
  const bed = { ...voice, start: .5, loop: true };
  const first = soundClock(bed, el, 2.4);
  el.currentTime = 3;
  el.ended = true;
  assert.equal(advancePlayback(2.4, .02, first), 2.5);
  const next = soundClock(bed, el, 2.5);
  assert.ok(!sameSound(first, next));
  el.ended = false;
  el.currentTime = .25;
  assert.equal(advancePlayback(2.5, .025, next), 2.75);
  assert.equal(advancePlayback(11.5, .1, soundClock(bed, el, 11.5)), 11.75);
});

test('silent ads, rejected playback and the tail after the last word advance on the local clock', () => {
  const el = player();
  assert.equal(soundClock(null, el, 0), null);
  assert.equal(soundClock(voice, undefined, 0), null);
  el.paused = true;
  assert.equal(advancePlayback(1, .25, soundClock(voice, el, 1)), 1.25);
  assert.equal(advancePlayback(15, .25, soundClock(voice, el, 15)), 15.25);
  assert.equal(advancePlayback(1, -.25, null), 1);
});
