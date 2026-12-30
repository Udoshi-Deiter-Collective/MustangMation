import { aacTiming, writeAudio } from './exportAudio';
import { FPS } from '../utils/narrationTimeline';

interface EncodeOptions {
  canvas: HTMLCanvasElement;
  audio?: AudioBuffer;
  frames: number;
  draw: (frame: number, time: number) => void | Promise<void>;
  signal: AbortSignal;
  progress: (fraction: number) => void;
  /** The server transcodes the intermediate audio to AAC before delivering a master. */
  finishing?: boolean;
}

/** Browser-only file encoder for campaign placements and low resolution storyboard drafts.
 * Draw in exact frame order, independent of screen refresh or elapsed wall time. */
export async function encodeMovie({ canvas, audio, frames, draw, signal, progress, finishing }: EncodeOptions) {
  signal.throwIfAborted();
  const {
    Output,
    BufferTarget,
    CanvasSource,
    AudioBufferSource,
    Mp4OutputFormat,
    WebMOutputFormat,
    canEncodeVideo,
    canEncodeAudio,
  } = await import('mediabunny');
  const { width, height } = canvas;
  const bitrate = width > 2000 ? 18000000 : width < 1000 ? 2000000 : 8000000;
  const videoConfig = { width, height, bitrate, frameRate: FPS };
  const soundConfig = {
    numberOfChannels: audio?.numberOfChannels ?? 2,
    sampleRate: audio?.sampleRate ?? 48000,
    bitrate: 192000,
  };
  const avc = await canEncodeVideo('avc', videoConfig);
  const aac = audio && avc && (await canEncodeAudio('aac', soundConfig)) ? await aacTiming(soundConfig) : null;
  const mp4 = avc && (!audio || aac !== null || finishing);
  if (!mp4 && !(await canEncodeVideo('vp9', videoConfig)))
    throw new Error(
      'This browser cannot encode the selected size. Try a smaller placement or a current Chrome browser on HTTPS.',
    );
  if (audio && !aac && !(await canEncodeAudio('opus', soundConfig)))
    throw new Error('This browser cannot encode the audio. Try a desktop browser with WebCodecs audio support.');
  signal.throwIfAborted();
  const output = new Output({
    target: new BufferTarget(),
    format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
  });
  const visual = new CanvasSource(canvas, {
    codec: mp4 ? 'avc' : 'vp9',
    bitrate,
    keyFrameInterval: 1,
    latencyMode: 'quality',
  });
  output.addVideoTrack(visual, { frameRate: FPS });
  const codec = aac ? 'aac' : 'opus';
  const sound = audio
    ? new AudioBufferSource({ codec, bitrate: soundConfig.bitrate }, { startTimestamp: aac?.startTimestamp ?? 0 })
    : null;
  if (sound) output.addAudioTrack(sound);
  try {
    await output.start();
    if (sound && audio) {
      await writeAudio(sound, audio, codec, aac?.flushSamples ?? 0, signal);
      sound.close();
    }
    for (let frame = 0; frame < frames; frame++) {
      signal.throwIfAborted();
      await draw(frame, frame / FPS);
      signal.throwIfAborted();
      await visual.add(frame / FPS, 1 / FPS);
      if (frame % 5 === 0) progress(frame / frames);
    }
    visual.close();
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    return new Blob([output.target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' });
  } catch (err) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw err;
  }
}
