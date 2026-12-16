import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import {
  buildBinaryQAReport,
  detectMediaBinaries,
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
