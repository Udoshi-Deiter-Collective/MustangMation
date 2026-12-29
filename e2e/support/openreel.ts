import { expect, type Download, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { formatSrt } from '../../src/campaign/captions';

type Clip = { file: string; titleLayer?: string; frames: number; inFrame: number; outFrame: number; headline: string };
type Track = { file: string; track: string; inFrame: number; outFrame: number; sampleRate: number };
interface Manifest {
  format: string;
  version: number;
  title: string;
  publicCopy: string;
  requiredWording: string;
  variant?: string;
  clips: Clip[];
  audio: Track[];
  captions: null | { count: number; file: string; timing: string };
  sequence: { frames: number; fps: number; width: number; height: number };
}

export const mediaProbe = (file: string) =>
  JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-count_frames',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,nb_read_frames,sample_rate,duration,r_frame_rate',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    ),
  ).streams;

export async function kitDownload(page: Page, panel: Locator, info: TestInfo) {
  const request = page.waitForEvent('download', { timeout: 145000 });
  await panel.getByRole('button', { name: 'Download editing kit', exact: true }).click();
  const dl: Download = await Promise.race([
    request,
    panel
      .getByRole('alert')
      .first()
      .waitFor({ state: 'visible', timeout: 146000 })
      .then(async () => {
        throw new Error(await panel.getByRole('alert').first().innerText());
      }),
  ]);
  const name = dl.suggestedFilename();
  expect(name).toMatch(/-editing-kit\.zip$/);
  const target = info.outputPath(name);
  await dl.saveAs(target);
  const zip = await JSZip.loadAsync(await readFile(target), { checkCRC32: true });
  const root = info.outputPath('unpacked');
  const meta = await zip.file('manifest.json')!.async('string');
  expect(meta).not.toMatch(
    /\/api\/|blob:|assetId|notes\-private|advertiser\-secret|accountId|bearer|accessToken|stageTopic|versionId/,
  );
  const manifest: Manifest = JSON.parse(meta);
  expect(manifest).toMatchObject({ format: 'verio-edit', version: 1, sequence: { fps: 30 } });
  const { width, height, frames } = manifest.sequence;
  const allowed = [
    'manifest.json',
    'cuts.csv',
    'README.txt',
    ...manifest.clips.map((c) => c.file),
    ...manifest.audio.map((s) => s.file),
  ];
  for (const c of manifest.clips) {
    if (c.titleLayer) allowed.push(c.titleLayer);
  }
  if (manifest.captions) allowed.push('captions.srt');
  expect(
    Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name)
      .sort(),
  ).toEqual(allowed.sort());
  for (const name of allowed) {
    expect(name).toMatch(
      /^(clips\/\d\d\.(?:mp4|webm)|titles\/\d\d\.png|audio\/(?:narration|soundtrack|clip-audio)\.wav|captions\.srt|README\.txt|manifest\.json|cuts\.csv)$/,
    );
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, await zip.file(name)!.async('nodebuffer'));
  }
  const read = (name: string) => readFile(path.join(root, name), 'utf8');
  const list = await read('cuts.csv');
  expect(await read('README.txt')).toContain('11 File QA checks');
  let end = 0;
  for (const [i, c] of manifest.clips.entries()) {
    expect(c.file).toContain(String(i + 1).padStart(2, '0') + '.');
    if (c.titleLayer) {
      expect(c.titleLayer).toBe('titles/' + String(i + 1).padStart(2, '0') + '.png');
      const png = await readFile(path.join(root, c.titleLayer));
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([width, height, 6]);
      expect(list).toContain(c.titleLayer);
    }
    expect(c.inFrame).toEqual(end);
    expect(c.outFrame - c.inFrame).toBe(c.frames);
    expect(c.frames).toBeGreaterThan(0);
    expect(list).toContain(c.file);
    end = c.outFrame;
    const streams = mediaProbe(path.join(root, c.file));
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({ codec_type: 'video', width, height, nb_read_frames: String(c.frames) });
  }
  expect(end).toBe(frames);
  for (const t of manifest.audio) {
    expect(t).toMatchObject({ inFrame: 0, outFrame: frames, sampleRate: 48000 });
    const [track] = mediaProbe(path.join(root, t.file));
    expect(track).toMatchObject({ codec_type: 'audio', codec_name: 'pcm_s16le', sample_rate: '48000' });
    expect(Number(track.duration)).toBeCloseTo(frames / 30, 5);
  }
  return { manifest, root, read };
}

const lines = [
  'This weekend take the path that leads away from the crowds and down to the water.',
  'Start your morning in a sunlit courtyard with fresh coffee and a view of the sea.',
  'Swim in a quiet cove and linger over lunch in the shade of the olive trees.',
  'Explore the old town on foot and follow the coast road back as the sun goes down.',
  'Meet friends for dinner under the stars and settle in for an outdoor film by the sea.',
  'Discover the coast at your own pace and plan your weekend by the water today.',
];

/** Six original spoken lines, no music or provider access. */
export async function voiceAndCues(info: TestInfo) {
  const wav = info.outputPath('coastal-weekend.wav');
  const render = (input: string[]) =>
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...input, '-ar', '48000', '-ac', '1', '-f', 's16le', '-'], {
      maxBuffer: 6e6,
    });
  // Trim the synthesized pauses at both ends before fitting the six takes.
  // Keep a short breath on each side, even at a cut between two quiet consonants.
  const trim = 'silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.07';
  const speech = lines.map((line) =>
    render([
      '-f',
      'lavfi',
      '-i',
      "flite=text='" + line.slice(0, -1) + "':voice=slt",
      '-af',
      [trim, 'areverse', trim, 'areverse'].join(','),
    ]),
  );

  const takes = speech.map((bytes) =>
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '1',
        '-i',
        '-',
        '-filter:a',
        'atempo=' + bytes.length / (96000 * 4.97) + ',apad',
        '-t',
        '5',
        '-f',
        's16le',
        '-',
      ],
      { input: bytes },
    ),
  );
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', '-', '-c:a', 'pcm_s16le', wav],
    { input: Buffer.concat(takes) },
  );
  const srt = formatSrt(lines.map((text, i) => ({ text, start: i * 5, end: (i + 1) * 5 - 0.09 })));
  return { wav, srt };
}

/** Independent external edit from the extracted files only. Rebuild the cut,
 * subtitles and disclosure, mix narration, then conform the outgoing file. */
export async function assembleEdit({ root, manifest }: Awaited<ReturnType<typeof kitDownload>>) {
  const out = path.join(root, 'coast-edit.mp4');
  const ffmpeg = manifest.clips.map((c) => "file '" + c.file + "'").join('\n');
  await writeFile(path.join(root, 'cut.txt'), ffmpeg);
  const subtitle =
    "subtitles=captions.srt:force_style='Fontname=DejaVu Sans,Fontsize=11,MarginV=56,Outline=1,Shadow=0'";
  const legal =
    "drawtext=font='DejaVu Sans':text='Dates subject to availability.':fontcolor=white:fontsize=32:x=(w-text_w)/2:y=1560:box=1:boxcolor=black@0.65:boxborderw=12";
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      '-nostdin',
      '-y',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'cut.txt',
      '-i',
      'audio/narration.wav',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-vf',
      subtitle + ',' + legal,
      '-af',
      'acompressor=threshold=0.05:ratio=8:makeup=6,loudnorm=I=-14:TP=-1:LRA=11',
      '-t',
      '30',
      '-r',
      '30',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '4',
      '-preset',
      'veryfast',
      '-b:v',
      '7M',
      '-minrate',
      '7M',
      '-maxrate',
      '7M',
      '-bufsize',
      '7M',
      '-x264-params',
      'nal-hrd=cbr:filler=1',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      out,
    ],
    { cwd: root },
  );
  expect(mediaProbe(out)[0]).toMatchObject({ width: 1080, height: 1920, nb_read_frames: '900', codec_name: 'h264' });
  return out;
}
