import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import { renderMasterAudio } from './headlessAudio';

const run = promisify(execFile);
const scenes = [{ sceneNumber: 1, startSec: 0, endSec: 30, voiceover: 'Narration.' }] as unknown as StoryboardScene[];

async function withWorkDir(body: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-audio-'));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A continuous tone stands in for narration so its end is measurable in the dry track. */
async function toneWav(dir: string, seconds: number) {
  const file = path.join(dir, `tone-${seconds}.wav`);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-ar', '24000', '-ac', '1', file]);
  return file;
}

/** Seconds from the start of a 48 kHz s16 mono WAV to its last sample above the threshold. */
function lastAudibleSec(wav: Buffer) {
  const samples = (wav.length - 44) / 2;
  for (let index = samples - 1; index >= 0; index--) {
    if (Math.abs(wav.readInt16LE(44 + index * 2)) > 1000) return index / 48000;
  }
  return 0;
}

test('a saved voiceover longer than the storyboard is sped up to fit instead of being cut off', async () => {
  await withWorkDir(async (dir) => {
    const result = await renderMasterAudio({
      scenes, durationSec: 30, workDir: dir, savedVoiceover: await toneWav(dir, 33.3), needDryNarration: true,
    });
    assert.ok(result.narrationTiming, 'render reports narration timing');
    assert.ok(Math.abs(result.narrationTiming.sourceSec - 33.3) < 0.05, `source ${result.narrationTiming.sourceSec}`);
    assert.ok(result.narrationTiming.speed > 1.1 && result.narrationTiming.speed < 1.15, `speed ${result.narrationTiming.speed}`);
    const end = lastAudibleSec(result.dryNarration!);
    assert.ok(end > 29.5 && end < 29.95, `narration should finish just before the end, ended at ${end}s`);
  });
});

test('a voiceover that fits plays at its natural speed', async () => {
  await withWorkDir(async (dir) => {
    const result = await renderMasterAudio({
      scenes, durationSec: 30, workDir: dir, savedVoiceover: await toneWav(dir, 26), needDryNarration: true,
    });
    assert.equal(result.narrationTiming?.speed, 1);
    assert.ok(Math.abs(lastAudibleSec(result.dryNarration!) - 26) < 0.05);
  });
});

test('a voiceover too long to fit naturally fails with an actionable error', async () => {
  await withWorkDir(async (dir) => {
    await assert.rejects(
      renderMasterAudio({ scenes, durationSec: 30, workDir: dir, savedVoiceover: await toneWav(dir, 40) }),
      { statusCode: 422, message: /voiceover runs 40\.0 s.*30\.0 s storyboard/ },
    );
  });
});
