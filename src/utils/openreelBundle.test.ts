import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atTime, emptyCampaign, newShot, timeline, type Campaign } from '../campaign/model';
import { editingCuts, timecode, wavStem } from './openreelBundle';

const note = (startSec: number) => ({ startSec, headline: 'Launch', body: 'A new collection' });

test('fractional cuts match every original frame across placements, unequal weights and minute boundaries', () => {
  for (const weights of [[4, 4, 3], [1, 3, 7, 2, 9, 1], [8, 4, 3, 9, 2], [1], [5, 5, 5]]) {
    for (const duration of [3, 7, 15, 30, 61, 65, 90]) {
      const campaign: Campaign = {
        ...emptyCampaign(),
        kind: 'video',
        duration,
        shots: weights.map((weight) => ({ ...newShot(), weight })),
      };
      const count = duration * 30;
      const cuts = editingCuts(
        timeline(campaign).map((seg) => note(seg.start)),
        count,
      );
      assert.equal(
        cuts.reduce((n, c) => n + c.frames, 0),
        count,
      );
      cuts.forEach((cut, index) => {
        assert.equal(cut.inFrame, index ? cuts[index - 1].outFrame : 0);
        assert.equal(cut.scene, index + 1);
        for (let f = cut.inFrame; f < cut.outFrame; f++) assert.equal(atTime(campaign, f / 30).index, index);
      });
    }
  }
  assert.equal(timecode(1801), '00:01:00:01');
  assert.equal(timecode(899), '00:00:29:29');
});

test('a scene with no video frame produces a clear error instead of a broken clip', () => {
  assert.throws(() => editingCuts([note(0), note(0.008), note(0.021)], 30), /Scene 2/);
  assert.throws(() => editingCuts([note(0), note(NaN)], 30), /timings/);
  assert.throws(() => editingCuts([note(0)], 2701), /90 seconds/);
  assert.throws(() => editingCuts([], 30), /video/);
});

function sound(...channels: Float32Array<ArrayBuffer>[]) {
  return {
    sampleRate: 48000,
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: (i: number) => channels[i],
  };
}
test('WAV stems store signed interleaved PCM with a complete header and a sample-exact silent tail', () => {
  const left = new Float32Array(1600);
  const right = new Float32Array(1600);
  left.set([-1.2, 0, 0.5]);
  right.set([1.2, 0.5, -0.5]);
  const bytes = wavStem(sound(left, right), 1);
  const data = Buffer.from(bytes);
  assert.equal(data.subarray(0, 4).toString(), 'RIFF');
  assert.equal(data.subarray(8, 16).toString(), 'WAVEfmt ');
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.readUInt16LE(20), 1);
  assert.equal(data.readUInt16LE(22), 2);
  assert.equal(data.readUInt32LE(24), 48000);
  assert.equal(data.readUInt32LE(28), 192000);
  assert.equal(data.readUInt32LE(40), 6400);
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => data.readInt16LE(44 + 2 * i)),
    [-32768, 32767, 0, 16384, 16384, -16384],
  );
  assert.ok(data.subarray(56).every((v) => !v));
  assert.equal(wavStem(sound(left), 1).length, 3244);
  assert.throws(() => wavStem(sound(left), 2), /duration/);
  assert.throws(() => wavStem({ ...sound(left), sampleRate: 44100 }, 1), /duration/);
});
