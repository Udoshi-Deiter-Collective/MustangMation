import test from 'node:test';
import assert from 'node:assert/strict';
import { aacCorrection, writeAudio } from '../campaign/exportAudio';

test('AAC calibration leaves a correctly primed track alone and refuses unreliable measurements', () => {
  for (const start of [-1024, 0]) {
    assert.deepEqual(aacCorrection(start, 48000, 17), { startTimestamp: 0, flushSamples: 0 });
  }
  assert.equal(aacCorrection(1472, 48000, 17, new Float32Array(17408)), null);
  assert.equal(aacCorrection(1472, 48000, 17), null);
  assert.equal(aacCorrection(0, 48000, 1), null);
  const broken = new Float32Array(17408);
  broken[319] = 0.6;
  assert.equal(aacCorrection(1472, 48000, 17, broken), null);
  broken[15315] = 1;
  assert.equal(aacCorrection(1472, 48000, 17, broken), null);
});

test('a late AAC start accounts for the extra decoded samples and the packets already flushed', () => {
  // Linux WebKit reported the first packet at +1472. The local marker at
  // 4343 decoded at 6967. Only one extra 1024-sample packet was flushed.
  const pcm = new Float32Array(17408);
  pcm[6967] = -0.73;
  const offset = aacCorrection(1472, 48000, 17, pcm);
  assert.equal(offset!.startTimestamp * 48000, -4096);
  assert.equal(offset!.flushSamples, 1600);
  // Derive the correction from the actual encoder instead of hardcoding it.
  pcm[6967] = 0;
  pcm[4343 + 1920] = 0.75;
  assert.deepEqual(aacCorrection(128, 48000, 18, pcm), { startTimestamp: -2048 / 48000, flushSamples: 0 });
});

class Samples {
  readonly data: Float32Array[];
  readonly sampleRate: number;
  readonly length: number;
  readonly numberOfChannels: number;
  constructor({ length, numberOfChannels, sampleRate }: AudioBufferOptions) {
    this.sampleRate = sampleRate;
    this.length = length;
    this.numberOfChannels = numberOfChannels ?? 1;
    this.data = Array.from({ length: this.numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(i: number) {
    return this.data[i];
  }
  copyFromChannel(dest: Float32Array, ch: number, start: number) {
    assert.ok(start < this.length);
    dest.set(this.data[ch].subarray(start, start + dest.length));
  }
}

test('codec blocks preserve both channels at the last cut and silence only the compensation tail', async (t) => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'AudioBuffer');
  Object.defineProperty(globalThis, 'AudioBuffer', { configurable: true, value: Samples });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'AudioBuffer', saved);
    else Reflect.deleteProperty(globalThis, 'AudioBuffer');
  });
  for (const codec of ['aac', 'opus'] as const) {
    const stride = codec === 'aac' ? 1024 : 960;
    const extra = codec === 'aac' ? 1600 : 0;
    const length = 2 * stride + 13;
    const audio = new AudioBuffer({ sampleRate: 48000, numberOfChannels: 2, length });
    for (const ch of [0, 1]) audio.getChannelData(ch).fill(ch ? -0.625 : 0.375);
    const sizes: number[] = [],
      channels: number[][] = [[], []];
    await writeAudio(
      {
        async add(part) {
          sizes.push(part.length);
          for (const ch of [0, 1]) channels[ch].push(...part.getChannelData(ch));
        },
      },
      audio,
      codec,
      extra,
    );
    assert.deepEqual(sizes, codec === 'aac' ? [1024, 1024, 1024, 1024] : [960, 960, 13]);
    for (const ch of [0, 1]) {
      assert.deepEqual(channels[ch].slice(0, length), [...audio.getChannelData(ch)]);
      assert.ok(channels[ch].slice(length).every((v) => v === 0));
    }
    const controller = new AbortController();
    let count = 0;
    await assert.rejects(
      writeAudio(
        {
          async add() {
            count++;
            controller.abort();
          },
        },
        audio,
        codec,
        extra,
        controller.signal,
      ),
      { name: 'AbortError' },
    );
    assert.equal(count, 1);
  }
});
