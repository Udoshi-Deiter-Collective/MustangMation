import { MAX_NARRATION_SPEED } from './narrationTimeline';

/** Browser draft narration. The live media element preserves pitch while changing tempo.
 * Offline Web Audio changes pitch with playbackRate, so join overlapping windows of the
 * recorded voice near matching waveforms. No generated audio or backing track is added. */
export async function fitRecordedSpeech(
  input: readonly Float32Array[],
  rate: number,
  lead: number,
  speed: number,
  duration: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (
    !input.length ||
    !input[0].length ||
    input.some((ch) => ch.length !== input[0].length) ||
    !Number.isSafeInteger(rate) ||
    rate < 8000 ||
    rate > 192000 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 90 ||
    !Number.isFinite(lead) ||
    lead < 0 ||
    lead * rate >= input[0].length ||
    !Number.isFinite(speed) ||
    speed < 1 / MAX_NARRATION_SPEED - 0.00001 ||
    speed > MAX_NARRATION_SPEED + 0.00001
  )
    throw new Error('Check the duration and voice timing before downloading this draft.');

  const channels = input.slice(0, 2);
  const length = Math.round(duration * rate);
  const trim = Math.round(lead * rate);
  const output = channels.map(() => new Float32Array(length));
  if (Math.abs(speed - 1) < 0.000001) {
    channels.forEach((source, ch) => output[ch].set(source.subarray(trim, trim + length)));
    return output;
  }
  const hop = Math.round(rate * 0.02);
  const overlap = Math.round(rate * 0.01);
  const radius = Math.round(rate * 0.006);
  const stride = Math.max(1, Math.floor(rate / 8000));
  const blend = Float32Array.from({ length: overlap }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / (overlap - 1)));
  const sourceLength = channels[0].length;

  // Score the overlap at a coarse sample rate, then refine the best lag. All
  // channels share the same source index so stereo phase cannot drift.
  function closeMatch(expected: number, at: number) {
    if (at === 0 || expected + overlap >= sourceLength || at + overlap >= length) return expected;
    let strongest = 0;
    let side = 0;
    for (const [ch, dest] of output.entries()) {
      let energy = 0;
      for (let i = 0; i < overlap; i += stride) energy += dest[at + i] ** 2;
      if (energy > strongest) {
        strongest = energy;
        side = ch;
      }
    }
    if (strongest < 1e-6) return expected;
    const dest = output[side];
    const src = channels[side];
    const from = Math.max(trim, expected - radius),
      to = Math.min(sourceLength - overlap, expected + radius);
    let best = -Infinity,
      position = expected;
    const score = (x: number) => {
      let dot = 0,
        power = 0;
      for (let i = 0; i < overlap; i += stride) {
        const sample = src[x + i];
        dot += dest[at + i] * sample;
        power += sample * sample;
      }
      // Discourage phase matches that would pull an entire syllable towards a pause.
      const similarity = (2 * dot) / (strongest + power) - (0.08 * Math.abs(x - expected)) / radius;
      if (similarity > best) {
        best = similarity;
        position = x;
      }
    };
    score(expected);
    for (let x = from; x <= to; x += stride) score(x);
    const centre = position;
    for (let x = Math.max(from, centre - stride + 1); x <= Math.min(to, centre + stride - 1); x++) score(x);
    return position;
  }

  for (let at = 0, i = 0; at < length; at += hop, i++) {
    // Anchor each block to the measured clock. A local match never changes
    // the next target or the length of the track.
    const expected = trim + Math.round(at * speed);
    if (expected >= sourceLength) break;
    if (i && i % 100 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    const start = closeMatch(expected, at);
    const count = Math.min(length - at, sourceLength - start, hop + overlap);
    for (const [ch, dest] of output.entries()) {
      const src = channels[ch];
      const cross = at ? Math.min(overlap, count) : 0;
      for (let k = 0; k < cross; k++) dest[at + k] += (src[start + k] - dest[at + k]) * blend[k];
      dest.set(src.subarray(start + cross, start + count), at + cross);
    }
  }
  return output;
}
