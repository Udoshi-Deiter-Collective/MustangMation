import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import type { StoryboardScene } from '../src/types/pipeline';
import { CAPTION_FONT, renderVideoFrame } from '../src/utils/canvasRenderer';
import { recordTextBoxes, type LayoutSample, type TextBox } from './frameLayout';
import {
  captionLineStats,
  countCaptionLines,
  findFirstProof,
  fontsCheck,
  loudnessCheck,
  parseEbur128Summary,
  parseSignalstatsYmax,
  proofCheck,
  safeZoneCheck,
  speechBandLevelsDb,
  speechOnsetCheck,
  speechOnsetFromLevels,
} from './fileQa';

const box = (text: string, y0: number, y1: number, px: number, font = '700 84px x', x0 = 100): TextBox => ({
  text,
  x0,
  x1: x0 + 50,
  y0,
  y1,
  px,
  font,
});

test('ebur128 summary is parsed, and missing summary is null', () => {
  const stderr = '[Parsed_ebur128_0] t: 1\n  Summary:\n\n  Integrated loudness:\n    I:         -14.1 LUFS\n    Threshold: -24.1 LUFS\n\n  Loudness range:\n    LRA:         5.2 LU\n\n  True peak:\n    Peak:       -1.5 dBFS\n';
  assert.deepEqual(parseEbur128Summary(stderr), { lufs: -14.1, lra: 5.2, truePeakDbfs: -1.5 });
  assert.equal(parseEbur128Summary('nothing here'), null);
});

/** A studio pluck in 10 ms speech-band windows: sharp attack, then about 1.5 dB of decay per window. */
const pluck = (peakDb: number) => Array.from({ length: 27 }, (_, i) => Math.max(-70, peakDb - 1.5 * i));
const syllable = [-48, -41, -38, -34, -31, -29, -28, -26, -25, -26, -28, -30, -32, -31, -29, -27];
/** A short function word ("If") that ends abruptly before a pause, as flite says it above 3 kHz. */
const shortWord = [-37, -31, -28, -31, -36, -40, -45, -50, -50, -47, -47, -47, -48, -50, -59];
const near = (actual: number | null, expected: number, tolerance = 0.02) =>
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `onset ${actual}, expected about ${expected}`);

test('speech onset ignores bed plucks and finds the first sustained speech', () => {
  const intro = [...pluck(-36), ...pluck(-33), ...pluck(-31), ...pluck(-34), ...pluck(-35)];
  const levels = [...intro, ...syllable, ...syllable, ...syllable, ...pluck(-40)];
  near(speechOnsetFromLevels(levels), intro.length / 100 + 0.01);
  near(speechOnsetFromLevels([...syllable, ...syllable]), 0);
});

test('a short first word before a pause is the onset, not the next word', () => {
  const intro = [...pluck(-45), ...pluck(-44), ...pluck(-46)];
  const levels = [...intro, ...shortWord, ...syllable, ...syllable, ...syllable];
  near(speechOnsetFromLevels(levels), intro.length / 100);
});

test('speech onset fails closed instead of defaulting to 0', () => {
  assert.equal(speechOnsetFromLevels([]), null, 'no audio');
  assert.equal(speechOnsetFromLevels(syllable.slice(0, 5)), null, 'too short to judge');
  assert.equal(speechOnsetFromLevels(Array(300).fill(-120)), null, 'digital silence');
  assert.equal(speechOnsetFromLevels([...pluck(-33), ...pluck(-31), ...pluck(-35), ...pluck(-32)]), null, 'bed only');
  assert.equal(speechOnsetFromLevels([...syllable, Number.NaN]), null, 'unparseable level');
});

test('speech-band levels are RMS per 10 ms window', () => {
  const pcm = Buffer.alloc(160 * 2 * 3 + 10);
  for (let i = 160; i < 320; i++) pcm.writeInt16LE(i % 2 ? 16384 : -16384, i * 2);
  const levels = speechBandLevelsDb(pcm);
  assert.equal(levels.length, 3);
  assert.ok(levels[0] < -100);
  assert.ok(Math.abs(levels[1] - -6.02) < 0.05, `level ${levels[1]}`);
});

test('signalstats YMAX values are collected per frame', () => {
  assert.deepEqual(parseSignalstatsYmax('frame:0 pts:0\nlavfi.signalstats.YMAX=33\nframe:1\nlavfi.signalstats.YMAX=31\n'), [33, 31]);
});

function grayWithBands(bands: Array<[number, number]>, width = 900, height = 300) {
  const gray = new Uint8Array(width * height);
  for (const [start, rows] of bands) {
    for (let row = start; row < start + rows; row++) gray.fill(255, row * width + 100, row * width + 400);
  }
  return gray;
}

test('caption lines are counted from row runs', () => {
  assert.equal(countCaptionLines(grayWithBands([[40, 20], [120, 20]]), 900, 300).lines, 2);
  assert.equal(countCaptionLines(grayWithBands([[20, 20], [100, 20], [180, 20]]), 900, 300).lines, 3);
  const thin = countCaptionLines(grayWithBands([[40, 8]]), 900, 300);
  assert.equal(thin.lines, 0);
  // Measured from "you'll know why / you're seeing...": the tails of the first line stand on their own.
  assert.equal(countCaptionLines(grayWithBands([[143, 58], [215, 13], [229, 45]]), 900, 300).lines, 2);
  assert.deepEqual(countCaptionLines(grayWithBands([[40, 20]]), 900, 300).runs, [[40, 59]]);
});

const proofBox = (text: string, y0: number, y1: number, px: number): TextBox => ({ ...box(text, y0, y1, px), role: 'proof' });

test('first proof ignores digit-free boxes and small kicker digits', () => {
  const layout: LayoutSample[] = [
    { timeSec: 0, boxes: [proofBox('HOOK', 400, 460, 84), proofBox('26 kicker', 1190, 1210, 26)] },
    { timeSec: 0.1, boxes: [proofBox('0% ICE', 417, 481, 84)] },
  ];
  const found = findFirstProof(layout);
  assert.equal(found?.timeSec, 0.1);
  assert.equal(found?.box.text, '0% ICE');
  assert.equal(findFirstProof([layout[0]]), null);
});

test('first proof counts only boxes the renderer tagged as a proof figure', () => {
  const layout: LayoutSample[] = [
    { timeSec: 0, boxes: [box('SCENE 01', 417, 450, 32), box('2024', 1010, 1050, 48, CAPTION_FONT), { ...box('3 WAYS', 520, 580, 62), role: 'label' }] },
    { timeSec: 0.1, boxes: [{ ...proofBox('25°', 540, 580, 42), alpha: 0 }] },
    { timeSec: 0.2, boxes: [proofBox('0% ICE', 417, 481, 84)] },
  ];
  const found = findFirstProof(layout);
  assert.equal(found?.timeSec, 0.2, 'untagged, label, caption and invisible boxes are not proof');
  assert.equal(found?.box.text, '0% ICE');
});

const sceneBase = { visualAction: '', audioSfx: '', hasFace: false, highlightWords: [] as string[], assetPrompt: '' };

/** Draws every third frame of a storyboard through the real renderer and the layout recorder, as a render does. */
function recordLayout(scenes: StoryboardScene[], durationSec: number): LayoutSample[] {
  const canvas = createCanvas(1080, 1920);
  const recorder = recordTextBoxes(canvas.getContext('2d') as unknown as CanvasRenderingContext2D);
  const layout: LayoutSample[] = [];
  for (let frame = 0; frame < durationSec * 30; frame += 3) {
    recorder.boxes.length = 0;
    renderVideoFrame(recorder.ctx, { scenes, timeSec: frame / 30, topicTitle: 'Proof fixture', overlay: 'none', includeBrandMark: false });
    layout.push({ timeSec: frame / 30, boxes: recorder.boxes.slice(0, 200) });
  }
  return layout;
}

test('a metric-callout storyboard with no stat has no proof figure, despite SCENE 01 and digit captions', () => {
  const scenes = [
    { ...sceneBase, sceneNumber: 1, startSec: 0, endSec: 3, voiceover: 'In 2024 we saw rainbows on 3 days.', kineticText: 'WHY RAINBOWS FORM', visualTemplate: 'metric-callout' },
    { ...sceneBase, sceneNumber: 2, startSec: 3, endSec: 6, voiceover: 'Light bends.', kineticText: 'LIGHT BENDS', visualTemplate: 'metric-callout' },
  ] as StoryboardScene[];
  const layout = recordLayout(scenes, 6);
  assert.ok(layout[0].boxes.some((b) => b.text === 'SCENE 01'), 'the decorative scene label is drawn');
  assert.equal(findFirstProof(layout), null);
  assert.equal(proofCheck('none', 'studio-render').passed, false);
});

test('a stat value in scene 1 is the first proof figure', () => {
  const scenes = [
    { ...sceneBase, sceneNumber: 1, startSec: 0, endSec: 3, voiceover: 'Zero percent is frozen.', kineticText: '0% FROZEN', visualTemplate: 'reveal-card', graphicLabels: { label: 'ICE', value: '0% ICE' } },
    { ...sceneBase, sceneNumber: 2, startSec: 3, endSec: 6, voiceover: 'Light bends.', kineticText: 'LIGHT BENDS', visualTemplate: 'metric-callout' },
  ] as StoryboardScene[];
  const found = findFirstProof(recordLayout(scenes, 6));
  assert.equal(found?.box.text, '0% ICE');
  assert.equal(found?.box.role, 'proof');
  assert.equal(found?.timeSec, 0);
});

test('caption stats group boxes into lines and flag boxes outside the band', () => {
  const layout: LayoutSample[] = [
    {
      timeSec: 0,
      boxes: [
        box('ONE', 1010, 1050, 48, CAPTION_FONT, 100),
        box('TWO', 1010, 1050, 48, CAPTION_FONT, 200),
        box('THREE', 1074, 1114, 48, CAPTION_FONT, 100),
        box('ignored', 1300, 1340, 20),
      ],
    },
  ];
  const stats = captionLineStats(layout);
  assert.equal(stats.maxLines, 2);
  assert.equal(stats.maxWordsPerLine, 2);
  assert.equal(stats.minWordsPerLine, 1);
  assert.equal(stats.outOfBand.length, 0);
  const off = captionLineStats([{ timeSec: 0, boxes: [box('LOW', 1240, 1280, 48, CAPTION_FONT)] }]);
  assert.equal(off.outOfBand.length, 1);
});

test('caption lines are recognised by role, whatever font they were drawn in', () => {
  const caption = (text: string, y0: number, x0: number): TextBox => ({ ...box(text, y0, y0 + 40, 52, '700 52px "DM Sans"', x0), role: 'caption' });
  const stats = captionLineStats([
    // A label in the old caption font is not a caption once the layout names its captions.
    { timeSec: 0, boxes: [{ ...box('SCENE LABEL', 400, 440, 48, CAPTION_FONT), role: 'label' }] },
    { timeSec: 0.1, boxes: [caption('ICE', 1010, 100), caption('FLOATS', 1010, 200), caption('HERE', 1082, 100)] },
  ]);
  assert.deepEqual(stats, { maxLines: 2, maxWordsPerLine: 2, minWordsPerLine: 1, outOfBand: [] });
});

test('a stored layout without a caption role is still read by the old caption font', () => {
  // Boxes as the 9-word renderer recorded them, before captions carried a role.
  const row = (words: string[], y: number) => words.map((word, i) => box(word, y - 18, y + 18, 48, CAPTION_FONT, 160 + i * 150));
  const layout: LayoutSample[] = [
    { timeSec: 0, boxes: [box('0% ICE', 417, 481, 84), ...row(['Look', 'closely', 'at', 'the', 'next'], 1032), ...row(['bee', 'you', 'see', 'today.'], 1096)] },
    { timeSec: 0.1, boxes: [box('0% ICE', 417, 481, 84)] },
  ];
  const stats = captionLineStats(layout);
  assert.deepEqual(stats, { maxLines: 2, maxWordsPerLine: 5, minWordsPerLine: 4, outOfBand: [] });
  assert.equal(safeZoneCheck({ regionMaxLuma: { top: 33, bottom: 32, left: 31, right: 33 }, captions: stats, offenders: [] }, 'studio-render').passed, true);
});

test('loudness verdicts', () => {
  const pass = loudnessCheck({ lufs: -14.6, truePeakDbfs: -1.2 });
  assert.equal(pass.passed, true);
  assert.equal(pass.status, 'pass');
  assert.equal(pass.measured, '-14.6 LUFS');
  assert.equal(pass.secondary, 'Peak -1.2 dBTP');
  assert.equal(pass.requirement, '-14 LUFS ±1');
  const fail = loudnessCheck({ lufs: -15.8, truePeakDbfs: -1.5 });
  assert.equal(fail.passed, false);
  assert.equal(fail.detail, 'Loudness is -15.8 LUFS, 1.8 LU away from the -14 target. Re-render after adjusting the voiceover level.');
  const none = loudnessCheck(null);
  assert.equal(none.status, 'not_measured');
  assert.equal(none.passed, false);
  assert.equal(none.measured, 'Not measured');
  assert.equal(none.detail, 'Could not measure this check. Render again; if it keeps happening, contact an admin.');
});

test('speech onset verdicts', () => {
  const pass = speechOnsetCheck(0.31, 'studio-render');
  assert.equal(pass.passed, true);
  assert.equal(pass.measured, '0.31 s');
  assert.equal(pass.requirement, 'at or before 0.33 s');
  const fail = speechOnsetCheck(0.6, 'studio-render');
  assert.equal(fail.passed, false);
  assert.equal(fail.detail, 'Speech starts at 0.60 s, 0.27 s too late. Trim leading silence in the voiceover and render again.');
  assert.equal(speechOnsetCheck(0.1, 'external-upload').secondary, 'Uploaded file: music may mask the onset');
  assert.equal(speechOnsetCheck(null, 'studio-render').status, 'not_measured');
});

test('proof verdicts', () => {
  const found = { timeSec: 3.8, box: box('0% ICE', 417, 481, 84), verifiedLuma: 235 };
  const pass = proofCheck(found, 'studio-render');
  assert.equal(pass.passed, true);
  assert.equal(pass.measured, '3.8 s');
  assert.equal(pass.requirement, 'before 5.0 s');
  const late = proofCheck({ ...found, timeSec: 6.0 }, 'studio-render');
  assert.equal(late.passed, false);
  assert.match(late.detail ?? '', /The first proof figure appears at 6\.0 s\. Move a stat or source earlier in the storyboard and render again\./);
  assert.equal(proofCheck('none', 'studio-render').detail, 'No proof figure was found in the video. Add a stat scene and render again.');
  const unseen = proofCheck({ ...found, verifiedLuma: 40 }, 'studio-render');
  assert.equal(unseen.passed, false);
  assert.match(unseen.detail ?? '', /declared .* not visible in the encoded frame/);
  assert.equal(proofCheck({ ...found, verifiedLuma: null }, 'studio-render').passed, false);
  const upload = proofCheck(null, 'external-upload');
  assert.equal(upload.status, 'not_assessed');
  assert.equal(upload.passed, true);
  assert.equal(upload.measured, 'Not assessed (uploaded file)');
  assert.equal(proofCheck(null, 'browser-transcode').measured, 'Not assessed (browser recording)');
  assert.equal(proofCheck(null, 'studio-render').status, 'not_measured');
});

test('safe zone verdicts', () => {
  const clean = { maxLines: 2, maxWordsPerLine: 5, minWordsPerLine: 1, outOfBand: [] };
  const ok = safeZoneCheck({ regionMaxLuma: { top: 33, bottom: 32, left: 31, right: 33 }, captions: clean, offenders: [] }, 'studio-render');
  assert.equal(ok.passed, true);
  assert.equal(ok.measured, 'All text inside');
  assert.equal(ok.secondary, 'Captions: up to 2 lines, 1–5 words per line');
  const outside = safeZoneCheck(
    { regionMaxLuma: { top: 33, bottom: 210, left: 31, right: 33 }, captions: clean, offenders: ["'ICE: UP TO 6%' bottom edge y=1262"] },
    'studio-render',
  );
  assert.equal(outside.passed, false);
  assert.equal(outside.measured, '1 outside');
  assert.ok(outside.detail?.startsWith('1 element(s) fall outside the safe zone:'));
  const three = safeZoneCheck({ regionMaxLuma: { top: 33, bottom: 32, left: 31, right: 33 }, captions: { ...clean, maxLines: 3 }, offenders: [] }, 'studio-render');
  assert.equal(three.passed, false);
  assert.equal(three.detail, 'Captions run 3 lines. Shorten them to 2 lines.');
  const wide = safeZoneCheck({ regionMaxLuma: { top: 33, bottom: 32, left: 31, right: 33 }, captions: { ...clean, maxWordsPerLine: 8 }, offenders: [] }, 'studio-render');
  assert.equal(wide.passed, false);
  assert.equal(safeZoneCheck(null, 'external-upload').status, 'not_assessed');
});

test('fonts verdicts and identities', () => {
  const pass = fontsCheck({ loaded: ['JetBrains Mono', 'Bricolage Grotesque', 'DM Sans'], missing: [] }, 'studio-render');
  assert.equal(pass.passed, true);
  assert.equal(pass.measured, 'JetBrains Mono, Bricolage Grotesque, DM Sans');
  assert.equal(pass.requirement, 'all 3 loaded');
  const fail = fontsCheck({ loaded: [], missing: ['DM Sans'] }, 'studio-render');
  assert.equal(fail.measured, 'Missing: DM Sans');
  assert.equal(fail.detail, 'Brand font DM Sans did not load on the render host, so text used a fallback. This is a studio setup problem.');
  const old = fontsCheck('not_recorded', 'studio-render');
  assert.equal(old.status, 'not_assessed');
  assert.equal(old.measured, 'Not recorded (rendered before bundled fonts)');
  const ids = [
    loudnessCheck(null),
    speechOnsetCheck(null, 'studio-render'),
    proofCheck(null, 'studio-render'),
    safeZoneCheck(null, 'studio-render'),
    fontsCheck(null, 'studio-render'),
  ];
  assert.deepEqual(ids.map((check) => check.id), ['bin-loudness', 'bin-speech-start', 'bin-proof', 'bin-safezone', 'bin-fonts']);
  assert.deepEqual(ids.map((check) => check.label), ['Loudness', 'First spoken word', 'First proof figure', 'Safe zones', 'Brand fonts loaded']);
  assert.ok(ids.every((check) => check.group === 'measured'));
});
