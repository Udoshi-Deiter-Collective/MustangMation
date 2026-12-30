import type { AudioBufferSource } from 'mediabunny';

type AacConfig = { sampleRate: number; numberOfChannels: number; bitrate: number };
type Timing = { startTimestamp: number; flushSamples: number };
const aacFrames = 1024;
const probeBlocks = 16;
const marker = 4 * aacFrames + 247;
const measured = new Map<string, Promise<Timing | null>>();

/** Some encoders stamp every output packet with its input buffer's start.
 * Supply one codec frame per buffer so timestamps advance with the sound,
 * including on WebKit. Each add copies its input before it resolves. */
export async function writeAudio(
  target: Pick<AudioBufferSource, 'add'>,
  audio: AudioBuffer,
  codec: 'aac' | 'opus',
  flushSamples: number,
  signal?: AbortSignal,
) {
  const { numberOfChannels, sampleRate } = audio;
  const block = codec === 'aac' ? aacFrames : Math.round(sampleRate * 0.02);
  const total = flushSamples ? Math.ceil((audio.length + flushSamples) / block) * block : audio.length;
  let buffer: AudioBuffer | undefined;
  for (let start = 0; start < total; start += block) {
    signal?.throwIfAborted();
    const length = Math.min(block, total - start);
    if (buffer?.length !== length) buffer = new AudioBuffer({ length, sampleRate, numberOfChannels });
    for (let ch = 0; ch < numberOfChannels; ch++) {
      const plane = buffer.getChannelData(ch);
      if (start + length > audio.length) plane.fill(0);
      if (start < audio.length) audio.copyFromChannel(plane, ch, start);
    }
    await target.add(buffer);
  }
}

/** A positive first timestamp on this zero-based mix signals incorrect
 * priming compensation. Count both the leading samples and the container
 * offset. Account for any padding the encoder already emits on flush. */
export function aacCorrection(
  firstSample: number,
  sampleRate: number,
  packets: number,
  decoded?: Float32Array,
): Timing | null {
  if (!Number.isFinite(firstSample) || packets < probeBlocks - 1 || packets > probeBlocks + 8) return null;
  if (firstSample <= 0) return { startTimestamp: 0, flushSamples: 0 };
  if (!decoded?.length) return null;
  let peak = 0;
  for (let i = 1; i < decoded.length; i++) if (Math.abs(decoded[i]) > Math.abs(decoded[peak])) peak = i;
  const delay = peak - marker;
  if (!(Math.abs(decoded[peak]) > 0.05) || delay < 0 || delay + firstSample > 8 * aacFrames) return null;
  return {
    startTimestamp: -(delay + firstSample) / sampleRate,
    flushSamples: Math.max(0, delay - (packets - probeBlocks) * aacFrames),
  };
}

async function measureAac(config: AacConfig): Promise<Timing | null> {
  const { Output, BufferTarget, AudioBufferSource, Mp4OutputFormat } = await import('mediabunny');
  const { sampleRate, numberOfChannels, bitrate } = config;
  const output = new Output({ target: new BufferTarget(), format: new Mp4OutputFormat({ fastStart: 'in-memory' }) });
  let first = 0;
  let previous = -Infinity;
  let ordered = true;
  let packets = 0;
  const source = new AudioBufferSource({
    codec: 'aac',
    bitrate,
    onEncodedPacket(packet) {
      const sample = Math.round(packet.timestamp * sampleRate);
      if (!packets) first = sample;
      if (!(sample > previous)) ordered = false;
      previous = sample;
      packets++;
    },
  });
  output.addAudioTrack(source);
  // Local calibration only. No user audio enters this buffer or the cache.
  const probe = new AudioBuffer({ length: probeBlocks * aacFrames, sampleRate, numberOfChannels });
  for (let ch = 0; ch < numberOfChannels; ch++) probe.getChannelData(ch)[marker] = 0.9;
  try {
    await output.start();
    await writeAudio(source, probe, 'aac', 0);
    source.close();
    await output.finalize();
  } catch (error) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw error;
  }
  if (!ordered || !packets) return null;
  if (first <= 0) return aacCorrection(first, sampleRate, packets);
  const ctx = new OfflineAudioContext(numberOfChannels, 1, sampleRate);
  const pcm = await ctx.decodeAudioData(output.target.buffer!);
  return aacCorrection(first, sampleRate, packets, pcm.getChannelData(0));
}

/** Cache a successful measurement for the tab. If an advertised AAC encoder
 * cannot produce a reliable clock, the caller can still choose Opus. */
export function aacTiming(config: AacConfig): Promise<Timing | null> {
  const key = [config.sampleRate, config.numberOfChannels, config.bitrate].join(':');
  const cached = measured.get(key);
  if (cached) return cached;
  const pending = measureAac(config).catch(() => null);
  measured.set(key, pending);
  void pending.then((result) => {
    if (!result) measured.delete(key);
  });
  return pending;
}
