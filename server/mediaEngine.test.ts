import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import {
  assertAllowedUploadExtension,
  buildBinaryQAReport,
  combineReport,
  detectMediaBinaries,
  ingestExternalVideo,
  parseFrameRate,
  parseMaxSilenceFromStderr,
  probeMediaFile,
} from './mediaEngine';

const execFileAsync = promisify(execFile);

test('parseFrameRate and parseMaxSilenceFromStderr parse FFmpeg/FFprobe outputs accurately', () => {
  assert.equal(parseFrameRate('30000/1001'), 29.97);
  assert.equal(parseFrameRate('30/1'), 30);
  assert.equal(
    parseMaxSilenceFromStderr(
      '[silencedetect @ 0x1] silence_start: 1.2\n[silencedetect @ 0x1] silence_end: 1.9 | silence_duration: 0.72\n[silencedetect @ 0x1] silence_duration: 0.41',
    ),
    0.72,
  );
});

test('buildBinaryQAReport passes compliant 65s 1080x1920 H.264/AAC master and fails non-compliant file', () => {
  const passReport = buildBinaryQAReport({
    filename: 'VID_001_master.mp4',
    sizeBytes: 50_000_000,
    format: 'crosspost-65s',
    maxSilenceSec: 0.25,
    probeJson: {
      format: { duration: '65.2', bit_rate: '6200000' },
      streams: [
        {
          codec_type: 'video',
          codec_name: 'h264',
          width: 1080,
          height: 1920,
          avg_frame_rate: '30/1',
          bit_rate: '6000000',
        },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
    },
  });
  assert.equal(passReport.passedAllHardChecks, true);

  const failReport = buildBinaryQAReport({
    filename: 'VID_BAD.mp4',
    sizeBytes: 5_000_000,
    format: 'crosspost-65s',
    maxSilenceSec: 1.4,
    probeJson: {
      format: { duration: '60.0', bit_rate: '2400000' },
      streams: [
        {
          codec_type: 'video',
          codec_name: 'vp9',
          width: 720,
          height: 1280,
          avg_frame_rate: '24/1',
          bit_rate: '2400000',
        },
      ],
    },
  });
  assert.equal(failReport.passedAllHardChecks, false);
  assert.equal(failReport.qaChecks.every((c) => !c.passed), true);
});

test('real FFmpeg and FFprobe smoke test generates and probes a synthetic 1080x1920 H.264/AAC clip', async () => {
  const caps = await detectMediaBinaries();
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-ffmpeg-'));
  const sampleMp4 = path.join(tempDir, 'smoke.mp4');
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=#0E1117:s=1080x1920:r=30:d=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-b:v',
        '6000k',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        sampleMp4,
      ],
      { timeout: 20000 },
    );

    const report = await probeMediaFile({
      filePath: sampleMp4,
      filename: 'smoke.mp4',
      format: 'rapid-30s',
    });
    assert.equal(report.width, 1080);
    assert.equal(report.height, 1920);
    assert.equal(report.videoCodec, 'h264');
    assert.equal(report.audioCodec, 'aac');
    assert.equal(report.fps, 30);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('assertAllowedUploadExtension allows video extensions and blocks non-video files', () => {
  assert.equal(assertAllowedUploadExtension('export.MP4'), '.mp4');
  assert.equal(assertAllowedUploadExtension('clip.mov'), '.mov');
  assert.equal(assertAllowedUploadExtension('reel.webm'), '.webm');
  assert.throws(() => assertAllowedUploadExtension('script.html'), { statusCode: 400 });
  assert.throws(() => assertAllowedUploadExtension('noext'), { statusCode: 400 });
});

test('ingestExternalVideo validates, normalizes, and probes uploaded videos and rejects corrupt files', async () => {
  const caps = await detectMediaBinaries();
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    return;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-upload-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-upload-src-'));
  try {
    // 1. Corrupt / disguised non-video file is rejected cleanly with HTTP 400
    const fakeMp4 = path.join(workDir, 'fake.mp4');
    fs.writeFileSync(fakeMp4, 'definitely not a valid mp4 stream');
    await assert.rejects(
      () =>
        ingestExternalVideo({
          tempFilePath: fakeMp4,
          topicCode: '145',
          originalFilename: 'fake.mp4',
          format: 'auto',
          normalize: false,
          dataDir,
        }),
      { statusCode: 400 },
    );

    // 2. Real 720x1280 24fps clip normalized to 1080x1920 30fps H.264/AAC
    const rawClip = path.join(workDir, 'capcut_raw.mp4');
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=#121110:s=720x1280:r=24:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '1200k',
        '-c:a', 'aac', '-b:a', '128k',
        rawClip,
      ],
      { timeout: 20000 },
    );

    const normalized = await ingestExternalVideo({
      tempFilePath: rawClip,
      topicCode: '145',
      originalFilename: 'My CapCut Cut (v2).mp4',
      format: 'auto',
      normalize: true,
      sourceTool: 'CapCut',
      dataDir,
    });

    assert.equal(normalized.detectedFormat, 'rapid-30s');
    assert.equal(normalized.masterRender.source, 'external-upload');
    assert.equal(normalized.masterRender.externalSourceTool, 'CapCut');
    assert.equal(normalized.masterRender.originalFilename, 'My CapCut Cut (v2).mp4');
    assert.equal(normalized.masterRender.report.width, 1080);
    assert.equal(normalized.masterRender.report.height, 1920);
    assert.equal(normalized.masterRender.report.fps, 30);
    assert.equal(normalized.masterRender.report.videoCodec, 'h264');
    assert.equal(normalized.masterRender.report.audioCodec, 'aac');
    assert.ok(fs.existsSync(path.join(dataDir, 'renders', 'topic_145', normalized.masterRender.filename)));

    // 3. Keep-original upload preserves source dimensions and runs FFprobe QA
    const keepCopy = path.join(workDir, 'keep_raw.mp4');
    fs.copyFileSync(rawClip, keepCopy);
    const kept = await ingestExternalVideo({
      tempFilePath: keepCopy,
      topicCode: '146',
      originalFilename: 'keep_raw.mp4',
      format: 'crosspost-65s',
      normalize: false,
      dataDir,
    });
    assert.equal(kept.detectedFormat, 'crosspost-65s');
    assert.equal(kept.masterRender.report.width, 720);
    assert.equal(kept.masterRender.report.height, 1280);
    assert.equal(kept.masterRender.report.passedAllHardChecks, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('combineReport appends measured checks and fails on any fail or not_measured', () => {
  const base = buildBinaryQAReport({
    filename: 'm.mp4', sizeBytes: 1,
    probeJson: {
      format: { duration: '29.5' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1', bit_rate: '6000000' },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
    },
    maxSilenceSec: 0.1, format: 'rapid-30s',
  });
  assert.equal(base.qaChecks.length, 6);
  assert.ok(base.qaChecks.every((c) => c.group === 'format' && c.status === 'pass'));
  assert.equal(base.qaSchema, undefined);
  const mk = (id: string, status: 'pass' | 'fail' | 'not_measured' | 'not_assessed') => ({
    id, label: id, passed: status === 'pass' || status === 'not_assessed', measured: '', requirement: '', group: 'measured' as const, status,
  });
  const ok = combineReport(base, ['a', 'b', 'c', 'd', 'e'].map((id, i) => mk(id, i < 3 ? 'pass' : 'not_assessed')));
  assert.equal(ok.qaChecks.length, 11);
  assert.equal(ok.qaSchema, 'measured-1');
  assert.equal(ok.passedAllHardChecks, true);
  assert.equal(combineReport(base, [mk('a', 'fail')]).passedAllHardChecks, false);
  assert.equal(combineReport(base, [mk('a', 'not_measured')]).passedAllHardChecks, false);
});
