import { execFile } from 'child_process';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { MEASURED_QA_SCHEMA, type MasterRenderResult, type MediaProbeReport, type QaCheck } from '../src/types/media';
import type { VideoFormat } from '../src/types/pipeline';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  resolveArtifactFilePath,
  resolveConfinedPath,
  getTopicRenderDir,
} from './storage';
import { measureMaster, measurementAbortError, type FontStatus, type MasterSource } from './fileQa';
import type { LayoutSample } from './frameLayout';

const execFileAsync = promisify(execFile);

export const ALLOWED_UPLOAD_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

export function getMaxVideoUploadBytes(): number {
  const rawMb = Number(process.env.MAX_VIDEO_UPLOAD_MB ?? 250);
  const clampedMb = Number.isFinite(rawMb) ? Math.min(1024, Math.max(10, Math.round(rawMb))) : 250;
  return clampedMb * 1024 * 1024;
}

export function assertAllowedUploadExtension(filename: string): string {
  const ext = path.extname(String(filename ?? '').trim()).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    throw Object.assign(
      new Error('Unsupported video format. Upload an MP4, MOV, WebM, MKV, or M4V file.'),
      { statusCode: 400 },
    );
  }
  return ext;
}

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
  campaign?: MediaProbeReport['campaign'];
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
  const durationPassed = params.campaign ? Math.abs(durationSec - params.campaign.duration) <= .081 : isLongMaster
    ? durationSec >= 62.0 && durationSec <= 68.0
    : durationSec >= 27.0 && durationSec <= 32.0;

  const qaChecks: QaCheck[] = [
    {
      id: 'bin-duration',
      label: 'Encoded Duration',
      passed: durationPassed,
      status: (durationPassed) ? 'pass' : 'fail',
      group: 'format',
      measured: `${durationSec.toFixed(2)}s`,
      requirement: params.campaign ? params.campaign.duration + 's ± 0.08s (approved campaign)' : isLongMaster ? '62.0–68.0s (strictly > 60s for TikTok CRP)' : '27.0–32.0s',
    },
    {
      id: 'bin-resolution',
      label: '9:16 Vertical Resolution',
      passed: width === 1080 && height === 1920,
      status: (width === 1080 && height === 1920) ? 'pass' : 'fail',
      group: 'format',
      measured: `${width}×${height}`,
      requirement: '1080×1920 full frame',
    },
    {
      id: 'bin-fps',
      label: 'Frame Rate',
      passed: fps >= 29.5 && fps <= 30.5,
      status: (fps >= 29.5 && fps <= 30.5) ? 'pass' : 'fail',
      group: 'format',
      measured: `${fps} fps`,
      requirement: '30 fps',
    },
    {
      id: 'bin-codec',
      label: 'H.264 + AAC Master Codecs',
      passed: videoCodec === 'h264' && audioCodec === 'aac',
      status: (videoCodec === 'h264' && audioCodec === 'aac') ? 'pass' : 'fail',
      group: 'format',
      measured: `${videoCodec.toUpperCase()} / ${(audioCodec ?? 'NONE').toUpperCase()}`,
      requirement: 'H.264 video + AAC audio',
    },
    {
      id: 'bin-bitrate',
      label: 'Master Bitrate',
      passed: videoBitrateMbps >= 5.0,
      status: (videoBitrateMbps >= 5.0) ? 'pass' : 'fail',
      group: 'format',
      measured: `${videoBitrateMbps.toFixed(2)} Mbps`,
      requirement: '≥ 5.0 Mbps',
    },
    {
      id: 'bin-silence',
      label: 'Audio Continuity (silencedetect)',
      passed: Boolean(audioCodec) && params.maxSilenceSec <= 0.5,
      status: (Boolean(audioCodec) && params.maxSilenceSec <= 0.5) ? 'pass' : 'fail',
      group: 'format',
      measured: audioCodec ? `Max silence ${params.maxSilenceSec.toFixed(2)}s` : 'No audio track',
      requirement: 'No silent stretch > 0.50s',
    },
  ];

  return {
    ...(params.campaign ? { campaign: params.campaign } : {}),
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

export interface MeasureRequest {
  source: MasterSource;
  layout?: LayoutSample[] | null;
  fonts?: FontStatus | 'not_recorded' | null;
  signal?: AbortSignal;
  /** The master is generated video with captions laid over it. */
  footage?: boolean;
}

/** Appends the measured checks to the six format checks; any fail or not_measured fails the master (D-13). */
export function combineReport(report: MediaProbeReport, measured: QaCheck[]): MediaProbeReport {
  const qaChecks = [...report.qaChecks, ...measured];
  return {
    ...report,
    qaChecks,
    qaSchema: MEASURED_QA_SCHEMA,
    passedAllHardChecks: qaChecks.every((c) => c.status !== 'fail' && c.status !== 'not_measured' && c.passed !== false),
  };
}

/**
 * Without `measure` this is the format-only probe used by POST /api/media/probe and MCP get_qa_report;
 * with it the final file is also measured (loudness, speech onset, proof, safe zone, fonts).
 */
export async function probeMediaFile(params: {
  filePath: string;
  filename: string;
  format: VideoFormat;
  campaign?: MediaProbeReport['campaign'];
  measure?: MeasureRequest;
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

  const formatReport = buildBinaryQAReport({
    filename: params.filename,
    sizeBytes: stat.size,
    probeJson,
    maxSilenceSec,
    format: params.format,
    campaign: params.campaign,
  });
  if (!params.measure) return formatReport;
  const { source, layout, fonts, signal, footage } = params.measure;
  const measured = await measureMaster(params.filePath, { source, layout: layout ?? null, fonts: fonts ?? null, signal, footage });
  return combineReport(formatReport, measured);
}

export async function finalizeMasterArtifact(params: {
  temporaryMaster: string;
  topicCode: string;
  format: VideoFormat;
  dataDir?: string;
  /** Versioned names (D-16): a passing master is renamed to `filename`, a failing one to `failedFilename`. */
  filename?: string;
  failedFilename?: string;
  /** Required: a master is never finalized without saying how it was made (T-05-07-01). */
  measure: MeasureRequest;
}) {
  const { temporaryMaster, topicCode, format, dataDir } = params;
  const stem = `VID_${topicCode}_1080x1920_30fps_master`;
  const passName = params.filename !== undefined ? assertSafeFilename(params.filename) : `${stem}.mp4`;
  const failName = params.failedFilename !== undefined ? assertSafeFilename(params.failedFilename) : `${stem}_failed_${randomUUID()}.mp4`;
  const report = await probeMediaFile({ filePath: temporaryMaster, filename: passName, format, measure: params.measure });
  // Cancelled while measuring: leave the temporary file for the caller's work-dir cleanup instead of keeping a master.
  if (params.measure.signal?.aborted) throw measurementAbortError();
  const filename = report.passedAllHardChecks ? report.filename : failName;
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
  /** Reserved version names (P2 WR-01, D-16); without them the legacy fixed name is used. */
  filename?: string;
  failedFilename?: string;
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
      filename: params.filename, failedFilename: params.failedFilename,
      measure: { source: 'browser-transcode' },
    });
  } finally {
    fs.rmSync(workDir, { force: true, recursive: true });
  }
}

export async function ingestExternalVideo(params: {
  tempFilePath: string;
  topicCode: string;
  originalFilename: string;
  format?: VideoFormat | 'auto';
  normalize?: boolean;
  campaign?: MediaProbeReport['campaign'];
  sourceTool?: string;
  dataDir?: string;
}): Promise<{ masterRender: MasterRenderResult; detectedFormat: VideoFormat }> {
  const safeCode = assertSafeTopicCode(params.topicCode);
  const ext = assertAllowedUploadExtension(params.originalFilename);
  const caps = await detectMediaBinaries();
  if (!caps.ffprobeAvailable) {
    throw Object.assign(
      new Error('FFprobe is required to inspect uploaded videos.'),
      { statusCode: 503 },
    );
  }
  if (params.normalize && !caps.ffmpegAvailable) {
    throw Object.assign(
      new Error('FFmpeg is required to normalize uploaded videos into 1080×1920 H.264/AAC masters.'),
      { statusCode: 503 },
    );
  }

  let initialProbe: {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
  };
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', params.tempFilePath],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
    );
    initialProbe = JSON.parse(stdout);
  } catch {
    throw Object.assign(
      new Error('Uploaded file could not be read as a valid video. Check that it is an uncorrupted MP4, MOV, WebM, MKV, or M4V.'),
      { statusCode: 400 },
    );
  }

  const streams = initialProbe.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const rawDuration = Number(initialProbe.format?.duration ?? 0);
  if (!videoStream || !videoStream.width || !videoStream.height || !Number.isFinite(rawDuration) || rawDuration <= 0) {
    throw Object.assign(
      new Error('Uploaded file does not contain a readable video track.'),
      { statusCode: 400 },
    );
  }

  const detectedFormat: VideoFormat =
    params.format === 'crosspost-65s' || params.format === 'rapid-30s'
      ? params.format
      : rawDuration >= 45
        ? 'crosspost-65s'
        : 'rapid-30s';

  const shortId = randomUUID().slice(0, 8);
  const finalExt = params.normalize ? '.mp4' : ext;
  const filename = `VID_${safeCode}_external_${shortId}${finalExt}`;
  const destinationPath = resolveArtifactFilePath(safeCode, filename, params.dataDir);
  const workDir = path.dirname(params.tempFilePath);

  let readyFilePath = params.tempFilePath;
  if (params.normalize) {
    const normalizedPath = resolveConfinedPath(workDir, `normalized_${shortId}.mp4`);
    const args = [
      '-v', 'error',
      '-i', params.tempFilePath,
      '-map', '0:v:0',
      ...(hasAudio ? ['-map', '0:a:0'] : []),
      '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=#0E1117,setsar=1',
      '-r', '30',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p',
      '-b:v', '6000k',
      '-minrate', '6000k',
      '-maxrate', '6000k',
      '-bufsize', '6000k',
      '-x264-params', 'nal-hrd=cbr:filler=1',
      ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
      '-movflags', '+faststart',
      normalizedPath,
    ];
    try {
      await execFileAsync('ffmpeg', args, { timeout: 240000, maxBuffer: 8 * 1024 * 1024 });
    } catch (err) {
      throw Object.assign(
        new Error('FFmpeg could not normalize this uploaded video. Try uploading without normalization or re-exporting as H.264 MP4.'),
        { statusCode: 422, cause: err },
      );
    }
    readyFilePath = normalizedPath;
  }

  const report = await probeMediaFile({
    filePath: readyFilePath,
    filename,
    format: detectedFormat,
    campaign: params.campaign,
    measure: { source: 'external-upload' },
  });

  fs.renameSync(readyFilePath, destinationPath);

  const cleanOriginal = path.basename(params.originalFilename).slice(0, 140);
  const cleanTool = params.sourceTool?.trim().slice(0, 80) || undefined;

  return {
    detectedFormat,
    masterRender: {
      filename,
      downloadUrl: `/api/media/download/${encodeURIComponent(safeCode)}/${encodeURIComponent(filename)}`,
      report: { ...report, filename },
      narration: 'external-upload',
      source: 'external-upload',
      originalFilename: cleanOriginal,
      externalSourceTool: cleanTool,
      uploadedAt: new Date().toISOString(),
    },
  };
}
