import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
/** A 30 s 1080x1920 clip with speech from the first frame, made locally. */
export function speechClip(): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), 'mm-e2e-clip-'));
  try {
    const file = path.join(dir, 'clip.mp4');
    const line = 'Every frosty window has a story to tell, and here is the tiny detail that reveals how it formed. ';
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=30',
      '-f', 'lavfi', '-i', `flite=text='${line.repeat(8).replace(/[,.]/g, '')}':voice=slt`, '-t', '30',
      '-af', 'acompressor=threshold=0.05:ratio=8:makeup=6,loudnorm=I=-14:TP=-1:LRA=11', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', '7M', '-minrate', '7M', '-maxrate', '7M', '-bufsize', '7M', '-x264-params', 'nal-hrd=cbr:filler=1',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', file]);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
