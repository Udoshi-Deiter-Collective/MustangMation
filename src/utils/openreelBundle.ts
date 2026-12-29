import { fileName, writeCsv } from '../campaign/batch';
import { formatSrt } from '../campaign/captions';
import { encodeMovie } from '../campaign/encodeMovie';
import type { CaptionCue } from '../campaign/typography';
import type { EditReturn } from './editReturn';
import { FPS } from './narrationTimeline';

export const STEM_NAMES = ['narration', 'soundtrack', 'clip-audio'] as const;
export type Stem = (typeof STEM_NAMES)[number];
export type EditProgress = (fraction: number, label: string) => void;

export interface SceneNote {
  startSec: number;
  headline: string;
  body: string;
  source?: { offsetSec: number; endSec: number; rate: number; loop: boolean };
}
export interface EditPlan {
  info: EditReturn;
  width: number;
  height: number;
  frames: number;
  scenes: SceneNote[];
  captions: readonly CaptionCue[];
  captionTiming: string;
  pictureNotes: string;
  variant?: string;
  brand?: {
    name: string;
    accent: string;
    base: string;
    ink: string;
    face: string;
    action: string;
    market: string;
    alt: string;
  };
  audio: Partial<Record<Stem, () => Promise<AudioBuffer | undefined>>>;
  titleLayer?: (ctx: CanvasRenderingContext2D, frame: number) => void;
  draw: (ctx: CanvasRenderingContext2D, frame: number, index: number) => void | Promise<void>;
}

const SAMPLE_RATE = 48000;
const MAX_BYTES = 400 * 1024 * 1024;

export function timecode(frame: number) {
  return [
    Math.floor(frame / (FPS * 3600)),
    Math.floor(frame / (FPS * 60)) % 60,
    Math.floor(frame / FPS) % 60,
    frame % FPS,
  ]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
}

/** The first frame whose clock reaches a cut belongs to the following scene.
 * Compute adjacent boundaries once, including fractional scene weights. */
export function editingCuts(scenes: readonly SceneNote[], frames: number) {
  if (!scenes.length || !Number.isSafeInteger(frames) || frames < 1 || frames > FPS * 90)
    throw new Error('Choose a video or animation up to 90 seconds.');
  const starts = scenes.map((s, i) => {
    if (!Number.isFinite(s.startSec) || s.startSec < 0) throw new Error('Review the scene timings before exporting.');
    if (i === 0) return 0;
    const frame = Math.floor(s.startSec * FPS);
    return frame / FPS < s.startSec ? frame + 1 : frame;
  });
  return scenes.map((s, i) => {
    const inFrame = starts[i];
    const outFrame = starts[i + 1] ?? frames;
    if (outFrame <= inFrame)
      throw new Error(`Scene ${i + 1} needs at least one frame. Adjust its length and try again.`);
    return {
      scene: i + 1,
      inFrame,
      outFrame,
      frames: outFrame - inFrame,
      inTimecode: timecode(inFrame),
      outTimecode: timecode(outFrame),
      headline: s.headline,
      body: s.body,
      ...(s.source && { source: s.source }),
    };
  });
}

/** Little-endian 16-bit PCM. Aligned stems each start at frame zero, including
 * silence between clips. Reject drift rather than silently resampling a stem. */
export function wavStem(
  track: Pick<AudioBuffer, 'numberOfChannels' | 'sampleRate' | 'length' | 'getChannelData'>,
  frames: number,
) {
  const { numberOfChannels: n, sampleRate: rate, length } = track;
  if ((n !== 1 && n !== 2) || rate !== SAMPLE_RATE || length !== frames * (rate / FPS))
    throw new Error('An audio track does not match the duration of the edit.');
  const channels = Array.from({ length: n }, (_, i) => track.getChannelData(i));
  const bytes = length * n * 2;
  const data = new Uint8Array(44 + bytes);
  const view = new DataView(data.buffer);
  const label = (at: number, s: string) => data.set(new TextEncoder().encode(s), at);
  label(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, n, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * n * 2, true);
  view.setUint16(32, n * 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, bytes, true);
  for (let i = 0, p = 44; i < length; i++) {
    for (let ch = 0; ch < n; ch++, p += 2) {
      const v = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(p, Math.round(v * (v < 0 ? 32768 : 32767)), true);
    }
  }
  return data;
}

function instructions(p: EditPlan, tracks: Stem[]) {
  return [
    'Verio  /  Editing kit',
    p.info.title,
    '',
    '1. Unzip this folder. Create a project in OpenReel or another video editor.',
    `   Use ${p.width} × ${p.height}, ${FPS} fps. Total ${timecode(p.frames)} (${p.frames} frames).`,
    '2. Import the video files in clips/. Place them end to end on one video track.',
    '   In OpenReel, move to the start. Select only the numbered clips in the media bin.',
    '   Choose Automate to Sequence, Sort order (name) and Sequentially at playhead.',
    '   Leave default transitions off to preserve the cut lengths.',
    '   cuts.csv uses zero-based frames. Each out point is the first frame AFTER a clip.',
    '   The clips are silent. Trims, loops and picture speed have already been applied.',
    '   ' + p.pictureNotes,
    tracks.length
      ? '3. Place each WAV from audio/ on a separate track starting at zero. Levels and fades are included.'
      : '3. No audio tracks were selected. Add cleared sound in your editor if needed.',
    p.captions.length
      ? '4. Import captions.srt as subtitles. Check sync after every cut. Timing · ' + p.captionTiming + '.'
      : '4. No caption text was provided. Add subtitles for any dialogue.',
    p.titleLayer
      ? '5. Place each transparent PNG from titles/ above the clip with the same number.'
      : '5. Rebuild the titles, action and brand elements using cuts.csv and manifest.json.',
    p.titleLayer
      ? '   Align both ends at the cut points in cuts.csv. These cards are static. Edit text by recreating it from the manifest.'
      : '',
    '   SRT carries no position or style. Check subtitle size and placement in the exported file.',
    '   Verify all claims, rights, legibility, timing, and required wording in the finished video.',
    p.info.requiredWording ? '   Required wording · ' + p.info.requiredWording : '',
    '',
    'Return to Verio',
    'For short-form publishing, export a finished portrait MP4 up to 250 MB at 1080 × 1920,',
    '30 fps with H.264 video at 5 Mbps or more and AAC audio. Burn in captions and disclosures.',
    'In OpenReel, check Project settings in Export. Some presets change the frame rate.',
    'The short-form QA duration windows are 27–32 seconds and 62–68 seconds.',
    'In Upload a finished video, choose the video. Optionally load manifest.json to restore the public copy.',
    'For 1080 × 1920 MP4 or WebM edits with audio up to 192 MiB, Optimize volume and bitrate',
    'prepares a copy at 30 fps targeting 7 Mbps and -14 LUFS. It cannot restore lost picture detail.',
    'Verio measures the upload again. Inspect all 11 File QA checks and review visual details manually.',
    'This package contains media and an edit list. No channel connections or approvals are transferred.',
    '',
  ].join('\n');
}

function makeZip(zip: import('jszip'), signal: AbortSignal, report: EditProgress) {
  signal.throwIfAborted();
  const stream = zip.generateInternalStream({ type: 'uint8array', compression: 'STORE', streamFiles: true });
  return new Promise<Blob>((resolve, reject) => {
    const parts: BlobPart[] = [];
    let last = -1;
    const stop = () => {
      stream.pause();
      parts.length = 0;
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    stream
      .on('data', (chunk, meta) => {
        if (signal.aborted) return;
        parts.push(chunk as Uint8Array<ArrayBuffer>);
        const percent = Math.floor(meta.percent);
        if (percent !== last) {
          last = percent;
          report(0.94 + (0.06 * percent) / 100, 'Packaging editing files');
        }
      })
      .on('error', (error) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      })
      .on('end', () => {
        signal.removeEventListener('abort', stop);
        if (!signal.aborted) resolve(new Blob(parts, { type: 'application/zip' }));
      })
      .resume();
  });
}

/** The archive contains only the selected cut, its public text and enabled
 * sound. Nothing is posted to an editor or sent through server finishing. */
export async function openreelBundle(plan: EditPlan, signal: AbortSignal, report: EditProgress) {
  signal.throwIfAborted();
  const { width, height, frames, info, variant } = plan;
  const cuts = editingCuts(plan.scenes, frames);
  const subtitles = formatSrt(plan.captions);
  const zip = new (await import('jszip')).default();
  let bytes = 0;
  const add = (name: string, data: Uint8Array | string) => {
    signal.throwIfAborted();
    bytes += typeof data === 'string' ? new TextEncoder().encode(data).length : data.byteLength;
    if (bytes > MAX_BYTES) throw new Error('This kit exceeds 400 MiB. Choose a smaller placement or shorten the edit.');
    zip.file(name, data);
  };
  const tracks = STEM_NAMES.filter((key) => plan.audio[key]);
  const audio = [];
  for (const [i, track] of tracks.entries()) {
    signal.throwIfAborted();
    report((0.1 * i) / tracks.length, 'Preparing ' + track.replace('-', ' '));
    const buffer = await plan.audio[track]!();
    signal.throwIfAborted();
    if (!buffer) throw new Error('The ' + track + ' track is missing. Check the preview and retry.');
    const file = 'audio/' + track + '.wav';
    add(file, wavStem(buffer, frames));
    audio.push({
      track,
      file,
      inFrame: 0,
      outFrame: frames,
      sampleRate: SAMPLE_RATE,
      channels: buffer.numberOfChannels,
    });
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('This browser cannot draw video frames.');
  const clips = [];
  const titles = plan.titleLayer ? document.createElement('canvas') : null;
  if (titles) {
    titles.width = width;
    titles.height = height;
  }
  const text = titles?.getContext('2d');
  if (titles && !text) throw new Error('This browser cannot draw transparent title cards.');
  try {
    for (const [index, cut] of cuts.entries()) {
      signal.throwIfAborted();
      const progress = (fraction: number) =>
        report(
          0.1 + (0.84 * (cut.inFrame + cut.frames * fraction)) / frames,
          `Encoding clip ${cut.scene} of ${cuts.length}`,
        );
      progress(0);
      const number = String(cut.scene).padStart(2, '0');
      let titleLayer: string | undefined;
      if (titles && text && plan.titleLayer) {
        plan.titleLayer(text, cut.inFrame);
        const png = await new Promise<Blob>((resolve, reject) =>
          titles.toBlob(
            (blob) =>
              blob ? resolve(blob) : reject(new Error('Could not save the scene title. Try a smaller placement.')),
            'image/png',
          ),
        );
        titleLayer = 'titles/' + number + '.png';
        add(titleLayer, new Uint8Array(await png.arrayBuffer()));
      }
      const video = await encodeMovie({
        canvas,
        frames: cut.frames,
        signal,
        progress,
        draw: (local) => plan.draw(ctx, cut.inFrame + local, index),
      });
      const file = `clips/${number}.${video.type === 'video/mp4' ? 'mp4' : 'webm'}`;
      add(file, new Uint8Array(await video.arrayBuffer()));
      clips.push({ ...cut, file, titleLayer });
    }
  } finally {
    canvas.width = canvas.height = 1;
    if (titles) titles.width = titles.height = 1;
  }

  if (subtitles) add('captions.srt', subtitles);
  add(
    'cuts.csv',
    writeCsv(
      [
        'clip',
        'in_frame',
        'out_frame_exclusive',
        'frames',
        'in_timecode',
        'out_timecode_exclusive',
        'headline',
        'body',
        'title_layer',
      ],
      clips.map((c) => [
        c.file,
        c.inFrame,
        c.outFrame,
        c.frames,
        c.inTimecode,
        c.outTimecode,
        c.headline,
        c.body,
        c.titleLayer ?? '',
      ]),
    ),
  );
  add(
    'manifest.json',
    JSON.stringify(
      {
        ...info,
        variant,
        brand: plan.brand,
        sequence: { width, height, fps: FPS, frames, durationSec: frames / FPS, exclusiveOut: true },
        pictureNotes: plan.pictureNotes,
        clips,
        audio,
        captions: plan.captions.length
          ? { file: 'captions.srt', count: plan.captions.length, timing: plan.captionTiming }
          : null,
      },
      null,
      2,
    ) + '\n',
  );
  add('README.txt', instructions(plan, tracks));
  const file = await makeZip(zip, signal, report);
  signal.throwIfAborted();
  const base = [fileName(info.title), variant && fileName(variant), width + 'x' + height, 'editing-kit']
    .filter(Boolean)
    .join('-');
  return { file, name: base + '.zip' };
}
