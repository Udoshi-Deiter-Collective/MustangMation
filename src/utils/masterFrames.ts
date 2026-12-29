import { studioVideo } from './previewDraft';

/** MP4 stores samples in decode order. Inspect their actual presentation times,
 * including B-frames and uneven intervals. A file's audio may outlast its picture. */
export function presentationTimes(timestamps: number[]) {
  const times = timestamps.filter((time) => time >= 0).sort((a, b) => a - b);
  if (!times.length || !timestamps.every(Number.isFinite) || times.some((t, i) => i > 0 && t <= times[i - 1]))
    throw new Error('This file has no unambiguous picture timeline. Check the downloaded video in your editor.');
  return times;
}

export function frameAtTime(times: readonly number[], seconds: number) {
  let current = 0,
    stop = times.length;
  while (current + 1 < stop) {
    const mid = Math.floor((current + stop) / 2);
    if (times[mid] <= seconds) current = mid;
    else stop = mid;
  }
  return current;
}

export function clockLabel(seconds: number) {
  const millis = Math.round(seconds * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(millis / 60000))}:${two(Math.floor(millis / 1000) % 60)}.${String(millis % 1000).padStart(3, '0')}`;
}

/** Only open the selected stored file on request. The index contains timestamps,
 * never a full set of decoded frames. No audio, job, re-render or QA submission. */
export async function openMasterFrames(url: string, signal: AbortSignal) {
  const { CanvasSink, EncodedPacketSink } = await import('mediabunny');
  const { stream, close } = await studioVideo(url, signal);
  try {
    const track = await stream.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error('This browser cannot inspect the video codec. Download the master to check it in your editor.');
    const [width, height] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    const stamps: number[] = [];
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
      signal.throwIfAborted();
      stamps.push(packet.timestamp);
      if (stamps.length > 36000)
        throw new Error('This video is too long for local frame inspection. Use the downloaded master.');
    }
    const times = presentationTimes(stamps);
    const sink = new CanvasSink(track, { poolSize: 1 });
    return {
      width,
      height,
      times,
      async read(frame: number) {
        signal.throwIfAborted();
        const time = times[frame];
        // Seek inside the interval so fractional timestamps survive decoder rounding.
        const sample = await sink.getCanvas(time + Math.min(0.001, ((times[frame + 1] ?? Infinity) - time) / 2));
        signal.throwIfAborted();
        if (!sample || Math.abs(sample.timestamp - time) > 0.00001)
          throw new Error('Could not verify this frame. Select another frame or check the downloaded video.');
        return sample.canvas;
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
export type MasterFrames = Awaited<ReturnType<typeof openMasterFrames>>;
