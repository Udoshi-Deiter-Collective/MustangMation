import { execFile } from 'child_process';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import { promisify } from 'util';
import type { MediaProbeReport } from '../src/types/media';
import type { VideoFormat } from '../src/types/pipeline';
import {
  assertSafeTopicCode,
  resolveArtifactFilePath,
  resolveConfinedPath,
  getTopicRenderDir,
} from './storage';

const execFileAsync = promisify(execFile);

export interface MediaBinaryCapabilities {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
}

let cachedCapabilities: MediaBinaryCapabilities | null = null;

export async function detectMediaBinaries(): Promise<MediaBinaryCapabilities> {
  if (cachedCapabilities) return cachedCapabilities;

  let ffmpegAvailable = false;
  let ffprobeAvailable = false;
  let ffmpegVersion: string | null = null;

  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    ffmpegAvailable = true;
    ffmpegVersion = stdout.split('\n')[0]?.trim() ?? 'ffmpeg';
  } catch {
    ffmpegAvailable = false;
  }

  try {
    await execFileAsync('ffprobe', ['-version'], { timeout: 5000 });
    ffprobeAvailable = true;
  } catch {
    ffprobeAvailable = false;
  }

  cachedCapabilities = { ffmpegAvailable, ffprobeAvailable, ffmpegVersion };
  return cachedCapabilities;
}

export function parseFrameRate(raw?: string): number {
  if (!raw) return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den)) {
      return Number((num / den).toFixed(2));
    }
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : 0;
}

export function parseMaxSilenceFromStderr(stderr: string): number {
  const regex = /silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let maxDuration = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stderr)) !== null) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > maxDuration) {
      maxDuration = value;
    }
  }
  return Number(maxDuration.toFixed(2));
}

export function buildBinaryQAReport(params: {
  filename: string;
  sizeBytes: number;
  probeJson: {
    format?: { duration?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      bit_rate?: string;
    }>;
  };
  maxSilenceSec: number;
  format: VideoFormat;
}): MediaProbeReport {
  const streams = params.probeJson.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const durationSec = Number(Number(params.probeJson.format?.duration ?? 0).toFixed(2));
  const width = Number(videoStream?.width ?? 0);
  const height = Number(videoStream?.height ?? 0);
  const fps = parseFrameRate(videoStream?.avg_frame_rate || videoStream?.r_frame_rate);
  const videoCodec = videoStream?.codec_name ?? 'unknown';
  const audioCodec = audioStream?.codec_name ?? null;

  const rawBitrateBps = Number(
    videoStream?.bit_rate || params.probeJson.format?.bit_rate || 0,
  );
  const videoBitrateMbps = Number((rawBitrateBps / 1_000_000).toFixed(2));

  const isLongMaster = params.format === 'crosspost-65s';
  const durationPassed = isLongMaster
    ? durationSec >= 62.0 && durationSec <= 68.0
    : durationSec >= 27.0 && durationSec <= 32.0;

  const qaChecks = [
    {
      id: 'bin-duration',
      label: 'Encoded Duration',
      passed: durationPassed,
      measured: `${durationSec.toFixed(2)}s`,
      requirement: isLongMaster ? '62.0–68.0s (strictly > 60s for TikTok CRP)' : '27.0–32.0s',
    },
    {
      id: 'bin-resolution',
      label: '9:16 Vertical Resolution',
      passed: width === 1080 && height === 1920,
      measured: `${width}×${height}`,
      requirement: '1080×1920 full frame',
    },
    {
      id: 'bin-fps',
      label: 'Frame Rate',
      passed: fps >= 29.5 && fps <= 30.5,
      measured: `${fps} fps`,
      requirement: '30 fps',
    },
    {
      id: 'bin-codec',
      label: 'H.264 + AAC Master Codecs',
      passed: videoCodec === 'h264' && audioCodec === 'aac',
      measured: `${videoCodec.toUpperCase()} / ${(audioCodec ?? 'NONE').toUpperCase()}`,
      requirement: 'H.264 video + AAC audio',
    },
    {
      id: 'bin-bitrate',
      label: 'Master Bitrate',
      passed: videoBitrateMbps >= 5.0,
      measured: `${videoBitrateMbps.toFixed(2)} Mbps`,
      requirement: '≥ 5.0 Mbps',
    },
    {
      id: 'bin-silence',
      label: 'Audio Continuity (silencedetect)',
      passed: Boolean(audioCodec) && params.maxSilenceSec <= 0.5,
      measured: audioCodec ? `Max silence ${params.maxSilenceSec.toFixed(2)}s` : 'No audio track',
      requirement: 'No silent stretch > 0.50s',
    },
  ];

  return {
    filename: params.filename,
    sizeBytes: params.sizeBytes,
    durationSec,
    width,
    height,
    fps,
    videoCodec,
    audioCodec,
    videoBitrateMbps,
    maxSilenceSec: params.maxSilenceSec,
    qaChecks,
    passedAllHardChecks: qaChecks.every((c) => c.passed),
  };
}

export async function probeMediaFile(params: {
  filePath: string;
  filename: string;
  format: VideoFormat;
}): Promise<MediaProbeReport> {
  const caps = await detectMediaBinaries();
  if (!caps.ffprobeAvailable) {
    throw new Error('ffprobe binary is not installed in this environment.');
  }

  const stat = fs.statSync(params.filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', params.filePath],
    { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
  );

  const probeJson = JSON.parse(stdout);

  let maxSilenceSec = 0;
  if (caps.ffmpegAvailable && probeJson.streams?.some((stream: { codec_type: string }) => stream.codec_type === 'audio')) {
    try {
      const { stderr } = await execFileAsync(
        'ffmpeg',
        ['-i', params.filePath, '-vn', '-af', 'silencedetect=n=-45dB:d=0.4', '-f', 'null', '-'],
        { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      );
      maxSilenceSec = parseMaxSilenceFromStderr(stderr);
    } catch (err) {
      throw new Error('FFmpeg could not verify audio continuity.', { cause: err });
    }
  }

  return buildBinaryQAReport({
    filename: params.filename,
    sizeBytes: stat.size,
    probeJson,
    maxSilenceSec,
    format: params.format,
  });
}

export async function finalizeMasterArtifact(params: {
  temporaryMaster: string;
  topicCode: string;
  format: VideoFormat;
  dataDir?: string;
}) {
  const { temporaryMaster, topicCode, format, dataDir } = params;
  const stem = `VID_${topicCode}_1080x1920_30fps_master`;
  const report = await probeMediaFile({ filePath: temporaryMaster, filename: `${stem}.mp4`, format });
  const filename = report.passedAllHardChecks ? report.filename : `${stem}_failed_${randomUUID()}.mp4`;
  fs.renameSync(temporaryMaster, resolveArtifactFilePath(topicCode, filename, dataDir));
  return {
    filename,
    downloadUrl: `/api/media/download/${encodeURIComponent(topicCode)}/${encodeURIComponent(filename)}`,
    report: { ...report, filename },
  };
}

export async function transcodeMasterMp4(params: {
  topicCode: string;
  videoBase64: string;
  audioWavBase64?: string;
  format: VideoFormat;
  dataDir?: string;
}) {
  const caps = await detectMediaBinaries();
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    throw new Error('FFmpeg / FFprobe binaries are required for server-side MP4 mastering.');
  }

  const safeCode = assertSafeTopicCode(params.topicCode);
  const videoBuffer = Buffer.from(params.videoBase64, 'base64');
  if (videoBuffer.length === 0 || videoBuffer.length > 45 * 1024 * 1024) {
    throw new Error('Video payload is empty or exceeds the 45 MB limit.');
  }
  const topicDir = getTopicRenderDir(safeCode, params.dataDir);
  const workDir = fs.mkdtempSync(resolveConfinedPath(topicDir, '.transcode-'));

  try {
    const inputWebmPath = resolveConfinedPath(workDir, 'source.webm');
    fs.writeFileSync(inputWebmPath, videoBuffer);
    const args = ['-v', 'error', '-f', 'matroska', '-i', inputWebmPath];
    if (params.audioWavBase64) {
      const wavBuffer = Buffer.from(params.audioWavBase64, 'base64');
      if (wavBuffer.length > 0 && wavBuffer.length <= 20 * 1024 * 1024) {
        const inputWavPath = resolveConfinedPath(workDir, 'voiceover.wav');
        fs.writeFileSync(inputWavPath, wavBuffer);
        args.push('-i', inputWavPath, '-map', '0:v:0', '-map', '1:a:0', '-shortest');
      }
    }

    const temporaryMaster = resolveConfinedPath(workDir, 'master.mp4');
    args.push(
      '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=#0E1117,setsar=1',
      '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-b:v', '6000k', '-minrate', '6000k', '-maxrate', '6000k', '-bufsize', '6000k',
      '-x264-params', 'nal-hrd=cbr:filler=1',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart',
      temporaryMaster,
    );
    await execFileAsync('ffmpeg', args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    return await finalizeMasterArtifact({
      temporaryMaster, topicCode: safeCode, format: params.format, dataDir: params.dataDir,
    });
  } finally {
    fs.rmSync(workDir, { force: true, recursive: true });
  }
}
