import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { FORMATS } from '../../src/campaign/model';
import type { Sql } from '../db/pool';
import { bindFinishedMaster, campaignRequest } from './master';
import { issue } from './repository';

const run = promisify(execFile);
const busy = new Set<string>();
const limit = 192 * 1024 * 1024;

// Browsers without a native AAC encoder provide Opus. Finish on the host, and
// normalize the full mix before the existing publisher measures the result.
export async function finishVideo(req: Request, res: Response, user: string, sql: Sql) {
  const campaign = campaignRequest(req.query);
  if (busy.has(user) || busy.size >= 3) issue(429, 'Other videos are finishing. Retry in a moment.');
  const format = req.is('video/webm') ? 'matroska' : req.is('video/mp4') ? 'mov' : null;
  if (!format) issue(400, 'Choose an MP4 or WebM file.');
  if (Number(req.get('content-length')) > limit) issue(413, 'The preview exceeds 192 MiB. Choose a smaller format.');
  const dir = await mkdtemp(path.join(tmpdir(), 'creative-export-'));
  const input = path.join(dir, 'source');
  const output = path.join(dir, 'creative.mp4');
  busy.add(user);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const { signal } = controller;
  try {
    let size = 0;
    await pipeline(req, new Transform({
      transform(chunk: Buffer, _, done) {
        size += chunk.length;
        if (size > limit) return done(Object.assign(new Error('The video exceeds 192 MiB.'), { statusCode: 413 }));
        done(null, chunk);
      },
    }), createWriteStream(input, { mode: 0o600 }), { signal });
    const source = ['-protocol_whitelist', 'file', '-f', format, '-i', input];
    const probe = await run('ffprobe', ['-v', 'error', ...source, '-show_streams','-show_format','-of','json'], { timeout: 12000, signal });
    const info = JSON.parse(probe.stdout) as { streams: { codec_type: string; codec_name: string; width: number; height: number }[]; format: { duration: string } };
    const v = info.streams.find(s => s.codec_type === 'video');
    const hasAudio = info.streams.some(s => s.codec_type === 'audio');
    const length = Number(info.format.duration);
    if (!v || !Number.isFinite(length) || length < 1 || length > 91 || info.streams.length > 2 ||
        !['h264','vp8','vp9','av1'].includes(v.codec_name) ||
        !Object.values(FORMATS).some(f => f.w === v.width && f.h === v.height)) {
      issue(422, 'Use a supported placement, codec and duration.');
    }
    const norm = 'loudnorm=I=-14:LRA=9:TP=-1.5';
    let audioFilter = norm;
    if (hasAudio) {
      const measured = await run('ffmpeg', ['-nostdin', '-v', 'info', ...source, '-vn', '-t', '91', '-af', norm + ':print_format=json', '-f', 'null', '-'],
        { signal, timeout: 60000, maxBuffer: 1024 * 1024 });
      const match = measured.stderr.match(/\{\s*"input_i"[^}]+\}/);
      if (match) {
        const values = JSON.parse(match[0]) as Record<string, string>;
        const parts = ['input_i','input_lra','input_tp','input_thresh','target_offset'].map(k => Number(values[k]));
        if (parts.every(Number.isFinite)) audioFilter += `:measured_I=${parts[0]}:measured_LRA=${parts[1]}:measured_TP=${parts[2]}:measured_thresh=${parts[3]}:offset=${parts[4]}:linear=true`;
      }
    }
    const rate = v.width > 2000 ? '20000k' : '7000k';
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-threads', '3', ...source, '-map', '0:v:0', '-map_metadata', '-1', '-t', '90',
      '-c:v', 'libx264', '-threads', '4', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-r', '30',
      '-b:v', rate, '-minrate', rate, '-maxrate', rate, '-bufsize', rate, '-x264-params', 'nal-hrd=cbr:filler=1',
      ...(hasAudio ? ['-map','0:a:0','-af',audioFilter,'-c:a','aac','-b:a','192k','-ar','48000'] : ['-an']),
      '-movflags','+faststart',output,
    ], { signal, timeout: 240000, maxBuffer: 1024 * 1024 });
    if (campaign) await bindFinishedMaster(sql,user,campaign,output);
    res.type('video/mp4');
    await new Promise<void>((resolve, reject) => res.sendFile(output, err => err ? reject(err) : resolve()));
  } catch (err) {
    if (signal.aborted) return;
    if ((err as { statusCode?: number }).statusCode) throw err;
    issue(422, 'Could not finish this video. Check the audio tracks and available FFmpeg codecs.');
  } finally {
    busy.delete(user);
    await rm(dir, { force: true, recursive: true });
  }
}
