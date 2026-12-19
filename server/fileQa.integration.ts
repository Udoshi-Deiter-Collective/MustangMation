import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { StoryboardScene } from '../src/types/pipeline';
import type { LayoutSample } from './frameLayout';
import { renderMasterAudio } from './headlessAudio';
import { finalizeMasterArtifact } from './mediaEngine';
import { getTopicRenderDir } from './storage';
import {
  loudnessCheck,
  measureBoxLuma,
  measureCaptionLines,
  measureLoudness,
  measureMaster,
  measureOutsideZoneLuma,
  measureSpeechOnset,
  OUTSIDE_ZONE_MAX_LUMA,
  safeZoneCheck,
  speechOnsetCheck,
} from './fileQa';

const run = promisify(execFile);

interface Rect { x: number; y: number; w: number; h: number }
interface ClipOptions {
  rects?: Rect[];
  /** Seconds of silence before the 2 kHz "speech" tone starts. */
  speechDelaySec?: number;
  /** Add a quiet 300 Hz bed from t=0 (stands in for music). */
  bed?: boolean;
  /** Use a 1 kHz tone calibrated to about -14 LUFS instead of speech. */
  calibratedTone?: boolean;
  durationSec?: number;
}

async function withDir(body: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-fileqa-'));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function makeClip(dir: string, name: string, options: ClipOptions = {}) {
  const duration = options.durationSec ?? 3;
  const file = path.join(dir, `${name}.mp4`);
  const boxes = (options.rects ?? []).map((r) => `drawbox=x=${r.x}:y=${r.y}:w=${r.w}:h=${r.h}:color=white:t=fill`);
  const video = ['color=c=0x0E1117:s=1080x1920:r=30:d=' + duration, ...boxes].join(',');
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', video];
  let filter: string;
  if (options.calibratedTone) {
    args.push('-f', 'lavfi', '-i', `sine=f=1000:d=${duration}`);
    filter = '[1:a]volume=2.254[a]';
  } else {
    const delay = Math.round((options.speechDelaySec ?? 0) * 1000);
    args.push('-f', 'lavfi', '-i', `sine=f=2000:d=${duration}`);
    if (options.bed) args.push('-f', 'lavfi', '-i', `sine=f=300:d=${duration + 1}`);
    const speech = delay > 0 ? `[1:a]adelay=${delay}|${delay},volume=0.3[s]` : '[1:a]volume=0.3[s]';
    filter = options.bed
      ? `${speech};[2:a]volume=0.05[b];[s][b]amix=inputs=2:normalize=0:duration=longest[a]`
      : `${speech};[s]anull[a]`;
  }
  args.push('-filter_complex', filter, '-map', '0:v', '-map', '[a]', '-t', String(duration), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '6M', '-c:a', 'aac', '-b:a', '192k', file);
  await run('ffmpeg', args, { timeout: 60000 });
  return file;
}

const INSIDE: Rect = { x: 200, y: 400, w: 600, h: 400 };

test('integrated loudness is measured from the file', async () => {
  await withDir(async (dir) => {
    const file = await makeClip(dir, 'tone', { calibratedTone: true, durationSec: 4 });
    const measured = await measureLoudness(file);
    assert.ok(measured, 'loudness measured');
    assert.ok(Math.abs(measured.lufs - -14) <= 1, `got ${measured.lufs}`);
    assert.equal(loudnessCheck(measured).passed, true);
  });
});

test('speech onset is found through the speech band despite a music bed', async () => {
  await withDir(async (dir) => {
    const late = await makeClip(dir, 'late', { speechDelaySec: 0.6, bed: true });
    const lateOnset = await measureSpeechOnset(late);
    assert.ok(lateOnset !== null && lateOnset >= 0.55 && lateOnset <= 0.65, `late onset ${lateOnset}`);
    assert.equal(speechOnsetCheck(lateOnset, 'studio-render').passed, false);

    const early = await makeClip(dir, 'early', { speechDelaySec: 0.2, bed: true });
    const earlyOnset = await measureSpeechOnset(early);
    assert.ok(earlyOnset !== null && earlyOnset <= 0.25, `early onset ${earlyOnset}`);
    assert.equal(speechOnsetCheck(earlyOnset, 'studio-render').passed, true);
  });
});

/**
 * A studio master through the real pipeline: the studio pluck bed from renderMasterAudio, local flite narration
 * (ffmpeg's built-in flite filter), two-pass loudnorm, then AAC in an MP4 like the render job writes.
 * Scene 1 carries no narration, so the narration scene starts at `narrationStartSec` over a bed-only intro.
 */
async function studioMaster(dir: string, name: string, narrationStartSec: number, voiceover = 'Your paycheck already lost money before you even saw it.') {
  const durationSec = 6;
  const narration = { visualAction: '', kineticText: '', audioSfx: '', visualTemplate: 'metric-callout', hasFace: false, highlightWords: [], assetPrompt: '' };
  const scenes = [
    ...(narrationStartSec > 0 ? [{ ...narration, sceneNumber: 1, startSec: 0, endSec: narrationStartSec, voiceover: '' }] : []),
    { ...narration, sceneNumber: 2, startSec: narrationStartSec, endSec: durationSec, voiceover },
  ] as StoryboardScene[];
  const workDir = path.join(dir, name);
  await run('mkdir', ['-p', workDir]);
  const { audioPath } = await renderMasterAudio({ scenes, durationSec, workDir });
  const file = path.join(dir, `${name}.mp4`);
  await run('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x0E1117:s=1080x1920:r=30:d=${durationSec}`, '-i', audioPath,
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', file,
  ], { timeout: 60000 });
  return file;
}

test('speech onset on a studio master is not fooled by the pluck bed', async () => {
  await withDir(async (dir) => {
    // flite leads each utterance with about 0.22 s of silence, so a narration scene at 1.5 s speaks at about 1.7 s.
    const late = await studioMaster(dir, 'late', 1.5);
    const lateOnset = await measureSpeechOnset(late);
    assert.ok(lateOnset !== null && lateOnset >= 1.6 && lateOnset <= 1.85, `late onset ${lateOnset}`);
    assert.equal(speechOnsetCheck(lateOnset, 'studio-render').passed, false);

    // Narration from the first frame: the first word is audible at about 0.22 s, inside the 0.33 s gate.
    const early = await studioMaster(dir, 'early', 0);
    const earlyOnset = await measureSpeechOnset(early);
    assert.ok(earlyOnset !== null && earlyOnset >= 0.15 && earlyOnset <= 0.3, `early onset ${earlyOnset}`);
    assert.equal(speechOnsetCheck(earlyOnset, 'studio-render').passed, true);

    // A short first word before a pause ("If ...") is still the first spoken word, not the word after the pause.
    const shortFirst = await studioMaster(dir, 'short-first', 0, 'If "Buy Now, Pay Later" charges zero interest, how do they make billions?');
    const shortOnset = await measureSpeechOnset(shortFirst);
    assert.ok(shortOnset !== null && shortOnset >= 0.15 && shortOnset <= 0.3, `short first word onset ${shortOnset}`);
  });
});

test('a master with only the music bed and no speech is Not measured, never a pass', async () => {
  await withDir(async (dir) => {
    const bedOnly = await studioMaster(dir, 'bed', 6);
    const onset = await measureSpeechOnset(bedOnly);
    assert.equal(onset, null, `bed-only onset ${onset}`);
    assert.equal(speechOnsetCheck(onset, 'studio-render').status, 'not_measured');
  });
});

test('content below the safe zone fails and content inside passes', async () => {
  await withDir(async (dir) => {
    const bad = await makeClip(dir, 'bad', { rects: [{ x: 300, y: 1300, w: 400, h: 60 }] });
    const badLuma = await measureOutsideZoneLuma(bad);
    assert.ok(badLuma.bottom > OUTSIDE_ZONE_MAX_LUMA, `bottom ${badLuma.bottom}`);
    const captions = { maxLines: 0, maxWordsPerLine: 0, minWordsPerLine: 0, outOfBand: [] };
    assert.equal(safeZoneCheck({ regionMaxLuma: badLuma, captions, offenders: [] }, 'studio-render').passed, false);

    const good = await makeClip(dir, 'good', { rects: [INSIDE] });
    const goodLuma = await measureOutsideZoneLuma(good);
    for (const luma of Object.values(goodLuma)) assert.ok(luma <= OUTSIDE_ZONE_MAX_LUMA, `region ${luma}`);
    assert.equal(safeZoneCheck({ regionMaxLuma: goodLuma, captions, offenders: [] }, 'studio-render').passed, true);
  });
});

test('caption lines are counted from decoded frames', async () => {
  await withDir(async (dir) => {
    const band = (y: number): Rect => ({ x: 200, y, w: 500, h: 20 });
    const three = await makeClip(dir, 'three', { rects: [band(990), band(1050), band(1110)] });
    assert.equal((await measureCaptionLines(three)).maxLines, 3);
    const two = await makeClip(dir, 'two', { rects: [band(990), band(1050)] });
    assert.equal((await measureCaptionLines(two)).maxLines, 2);
  });
});

test('box luma reads a declared box from the encoded frame', async () => {
  await withDir(async (dir) => {
    const file = await makeClip(dir, 'box', { rects: [INSIDE] });
    assert.ok((await measureBoxLuma(file, 1.0, { x0: 200, y0: 400, x1: 800, y1: 800 })) >= 200);
    assert.ok((await measureBoxLuma(file, 1.0, { x0: 100, y0: 1400, x1: 300, y1: 1500 })) <= 40);
  });
});

test('measureMaster marks layout checks not assessed on uploads', async () => {
  await withDir(async (dir) => {
    const file = await makeClip(dir, 'upload', { rects: [INSIDE], speechDelaySec: 0.1 });
    const checks = await measureMaster(file, { source: 'external-upload', layout: null, fonts: null });
    assert.equal(checks.length, 5);
    const byId = Object.fromEntries(checks.map((check) => [check.id, check]));
    for (const id of ['bin-proof', 'bin-safezone', 'bin-fonts']) assert.equal(byId[id].status, 'not_assessed');
    assert.ok(byId['bin-speech-start'].status === 'pass' || byId['bin-speech-start'].status === 'fail');
    assert.notEqual(byId['bin-loudness'].status, 'not_measured');
  });
});

test('measureMaster verifies the declared proof box on a studio render', async () => {
  await withDir(async (dir) => {
    const file = await makeClip(dir, 'studio', { rects: [INSIDE], speechDelaySec: 0.1 });
    const layout: LayoutSample[] = [
      { timeSec: 1.0, boxes: [{ text: '0% APR', x0: 200, y0: 400, x1: 800, y1: 800, px: 84, font: '700 84px x', role: 'proof' }] },
    ];
    const checks = await measureMaster(file, { source: 'studio-render', layout, fonts: { loaded: ['DM Sans'], missing: [] } });
    const byId = Object.fromEntries(checks.map((check) => [check.id, check]));
    assert.equal(byId['bin-proof'].status, 'pass');
    assert.equal(byId['bin-safezone'].status, 'pass');
    assert.equal(byId['bin-fonts'].status, 'pass');

    const blank: LayoutSample[] = [
      { timeSec: 1.0, boxes: [{ text: '0% APR', x0: 100, y0: 1400, x1: 300, y1: 1500, px: 84, font: '700 84px x', role: 'proof' }] },
    ];
    const lied = await measureMaster(file, { source: 'studio-render', layout: blank, fonts: null });
    assert.equal(lied.find((check) => check.id === 'bin-proof')?.passed, false);
  });
});

test('measureMaster degrades to Not measured for an unreadable file', async () => {
  const layout: LayoutSample[] = [
    { timeSec: 1.0, boxes: [{ text: '0% APR', x0: 200, y0: 400, x1: 800, y1: 800, px: 84, font: '700 84px x', role: 'proof' }] },
  ];
  const checks = await measureMaster('/nonexistent/path/master.mp4', { source: 'studio-render', layout, fonts: { loaded: [], missing: [] } });
  assert.equal(checks.length, 5);
  for (const check of checks.filter((c) => c.id !== 'bin-fonts')) {
    assert.equal(check.status, 'not_measured', check.id);
    assert.equal(check.passed, false);
  }
});

test('cancelling during measurement is a cancellation, not a Not measured master', async () => {
  const layout: LayoutSample[] = [{ timeSec: 1.0, boxes: [] }];
  await assert.rejects(
    measureMaster('/nonexistent/path/master.mp4', { source: 'studio-render', layout, fonts: null, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  );
});

test('a render cancelled during qa_checks is not finalized under the failed name', async () => {
  await withDir(async (dir) => {
    const temporaryMaster = await makeClip(dir, 'cancelled', { rects: [INSIDE], durationSec: 2 });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      finalizeMasterArtifact({
        temporaryMaster, topicCode: '013', format: 'rapid-30s', dataDir: dir,
        filename: 'VID_013_master_v9.mp4', failedFilename: 'VID_013_master_v9_failed.mp4',
        measure: { source: 'studio-render', layout: [], fonts: null, signal: controller.signal },
      }),
      { name: 'AbortError' },
    );
    assert.ok((await stat(temporaryMaster)).isFile(), 'the temporary master is left for the work-dir cleanup');
    assert.deepEqual((await readdir(getTopicRenderDir('013', dir))).filter((name) => name.endsWith('.mp4')), []);
  });
});
