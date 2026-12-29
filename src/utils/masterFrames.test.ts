import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockLabel, frameAtTime, presentationTimes } from './masterFrames';

test('review uses presentation order and actual timestamps, including B-frames and variable durations', () => {
  const t = presentationTimes([0, 0.213, -0.03, 0.045, 0.102, 0.244]);
  assert.deepEqual(t, [0, 0.045, 0.102, 0.213, 0.244]);
  assert.deepEqual(
    [-0.1, 0, 0.044, 0.045, 0.09, 0.212, 0.213, 0.243, 0.245, 2].map((s) => frameAtTime(t, s)),
    [0, 0, 0, 1, 1, 2, 3, 3, 4, 4],
  );
  assert.equal(frameAtTime([0.02], 0), 0);
  assert.equal(clockLabel(655 / 30), '00:21.833');
  assert.equal(clockLabel(59.9996), '01:00.000');
});

test('review never adds a frame for an audio tail or guesses between duplicate timestamps', () => {
  const times = presentationTimes(Array.from({ length: 900 }, (_, i) => i / 30));
  assert.equal(frameAtTime(times, 30.016), 899);
  assert.equal(frameAtTime(times, 655 / 30), 655);
  assert.equal(frameAtTime(times, 656 / 30), 656);
  for (const bad of [[], [0, Infinity], [0, NaN], [0, 0.03, 0.03]])
    assert.throws(() => presentationTimes(bad), /timeline/);
});
