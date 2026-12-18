import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import { parseLoudnormJson, renderMasterAudio } from './headlessAudio';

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

async function integratedLufs(file: string): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']);
  const match = /I:\s+(-?[\d.]+) LUFS/.exec(stderr.slice(stderr.lastIndexOf('Summary:')));
  assert.ok(match, 'ebur128 summary present');
  return Number(match[1]);
}

/** flite speech, optionally preceded by leading silence. */
async function speechWav(dir: string, leadSec: number) {
  const file = path.join(dir, `speech-${leadSec}.wav`);
  const speech = 'flite=text=\'Compound interest grows your money faster every single year you leave it alone\':voice=slt';
  const args = leadSec > 0
    ? ['-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=24000:cl=mono:d=${leadSec}`, '-f', 'lavfi', '-i', speech,
      '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', '-ar', '24000', '-ac', '1', file]
    : ['-v', 'error', '-f', 'lavfi', '-i', speech, '-ar', '24000', '-ac', '1', file];
  await run('ffmpeg', args);
  return file;
}

function firstAudibleSec(wav: Buffer, thresholdDbfs = -45) {
  const threshold = 32768 * Math.pow(10, thresholdDbfs / 20);
  const samples = (wav.length - 44) / 2;
  for (let index = 0; index < samples; index++) {
    if (Math.abs(wav.readInt16LE(44 + index * 2)) > threshold) return index / 48000;
  }
  return Infinity;
}

test('a studio master measures -14 LUFS within 1 LU', async () => {
  await withWorkDir(async (dir) => {
    // Realistic narration density: a bare one-word scene is mostly quiet bed, which linear mode cannot lift to -14 under the -1.5 dBTP ceiling.
    const spoken = [
      'Compound interest grows your money faster every single year you leave it alone.',
      'Start with fifty dollars a month and let time do the heavy lifting for you.',
      'Most people wait too long, so open the account today and automate the deposit.',
    ].map((voiceover, index) => ({ sceneNumber: index + 1, startSec: index * 10, endSec: (index + 1) * 10, voiceover })) as unknown as StoryboardScene[];
    const result = await renderMasterAudio({ scenes: spoken, durationSec: 30, workDir: dir });
    const lufs = await integratedLufs(result.audioPath);
    assert.ok(Math.abs(lufs + 14) <= 1, `integrated loudness ${lufs} LUFS`);
  });
});

test('leading silence in a saved voiceover is trimmed and reported', async () => {
  await withWorkDir(async (dir) => {
    const result = await renderMasterAudio({
      scenes, durationSec: 30, workDir: dir, savedVoiceover: await speechWav(dir, 0.7), needDryNarration: true,
    });
    const trim = result.narrationTiming!.leadTrimSec;
    assert.ok(trim >= 0.55 && trim <= 0.7, `leadTrimSec ${trim}`);
    const onset = firstAudibleSec(result.dryNarration!);
    assert.ok(onset <= 0.15, `first audible sample at ${onset}s`);
  });
});

test('a voiceover with no leading silence is not trimmed', async () => {
  await withWorkDir(async (dir) => {
    const result = await renderMasterAudio({
      scenes, durationSec: 30, workDir: dir, savedVoiceover: await toneWav(dir, 20), needDryNarration: true,
    });
    assert.ok(result.narrationTiming!.leadTrimSec <= 0.05, `leadTrimSec ${result.narrationTiming!.leadTrimSec}`);
  });
});

test('parseLoudnormJson accepts the loudnorm block and rejects incomplete or non-numeric output', () => {
  const ok = 'noise\n{\n"input_i" : "-20.1",\n"input_tp" : "-3.0",\n"input_lra" : "4.0",\n"input_thresh" : "-30.5",\n"output_i":"-14.0","target_offset" : "0.2"\n}';
  assert.deepEqual(parseLoudnormJson(ok), { input_i: -20.1, input_tp: -3, input_lra: 4, input_thresh: -30.5, target_offset: 0.2 });
  assert.equal(parseLoudnormJson('no json here'), null);
  assert.equal(parseLoudnormJson('{"input_i":"-inf","input_tp":"1","input_lra":"1","input_thresh":"1","target_offset":"1"}'), null);
  assert.equal(parseLoudnormJson('{"input_i":"1;rm"}'), null);
});
