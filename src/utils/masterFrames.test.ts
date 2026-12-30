import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VideoSample } from 'mediabunny';
import { clockLabel, frameAtTime, presentationTimes, reviewCopy } from './masterFrames';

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

test('BT.601 review preserves decoded planes, levels, presentation time and orientation', async () => {
  const bytes = Uint8Array.of(16, 70, 180, 235, 93, 127, 54, 95, 170, 192, 64, 88);
  const init = {
    format: 'I420', codedWidth: 4, codedHeight: 2, rotation: 90, flip: true, timestamp: 21.866, duration: 1 / 30,
  } as const;
  for (const fullRange of [false, true]) {
    const sample = new VideoSample(bytes, {
      ...init, colorSpace: { matrix: 'bt470bg', fullRange, primaries: 'bt709', transfer: 'bt709' },
    });
    const copy = await reviewCopy(sample);
    try {
      assert.ok(copy);
      assert.deepEqual(copy.colorSpace.toJSON(), { ...sample.colorSpace.toJSON(), matrix: 'smpte170m' });
      assert.equal(sample.colorSpace.matrix, 'bt470bg');
      for (const key of ['displayWidth', 'displayHeight', 'flip', 'rotation', 'timestamp', 'duration'] as const)
        assert.equal(copy[key], sample[key]);
      const planes = new Uint8Array(copy.allocationSize());
      await copy.copyTo(planes);
      assert.deepEqual(planes, bytes);
      assert.equal(await reviewCopy(copy), null);
    } finally {
      copy?.close();
      sample.close();
    }
  }
});

test('BT.709 and preconverted RGB pictures take the native path without a copy', async () => {
  for (const format of ['I420', 'BGRX'] as const) {
    const sample = new VideoSample(new Uint8Array(16), {
      format, codedWidth: 2, codedHeight: 2, timestamp: 0,
      colorSpace: { matrix: format === 'I420' ? 'bt709' : 'bt470bg' },
    });
    try {
      assert.equal(await reviewCopy(sample), null);
    } finally {
      sample.close();
    }
  }
});
