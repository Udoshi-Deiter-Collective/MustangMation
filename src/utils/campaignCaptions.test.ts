import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignCaptions,
  captionGap,
  captionMarker,
  stepCaptionFrame,
  canSplitCue,
  captionChanges,
  captionIssue,
  captionsFor,
  editFields,
  formatSrt,
  parseSrt,
  splitCue,
} from '../campaign/captions';
import { applyVariant, campaignSchema, emptyCampaign, type Campaign } from '../campaign/model';
import { localDraft, sourceCopy } from '../campaign/localization';

const srt =
  '\uFEFF1\r\n00:00:00,111 --> 00:00:02,000\r\nThe view\r\nfrom here.\r\n\r\n2\r\n00:00:02.500 --> 00:00:05.100\r\nもう一度。\r\n';
const cues = [
  { start: 0.111, end: 2, text: 'The view\nfrom here.' },
  { start: 2.5, end: 5.1, text: 'もう一度。' },
];
function subject(): Campaign {
  return { ...emptyCampaign(), kind: 'video', duration: 6, captions: true, ...captionChanges(cues, 6) };
}

test('SRT preserves silence, explicit line breaks, millisecond positions, right-to-left and unspaced text', () => {
  assert.deepEqual(parseSrt(srt, 6), cues);
  assert.deepEqual(parseSrt(formatSrt(cues), 6), cues);
  assert.deepEqual(parseSrt('00:00:00,050 --> 00:00:03,000\nمرحبا بك', 3), [{ start: 0.05, end: 3, text: 'مرحبا بك' }]);
  const c = subject();
  assert.equal(c.narration, 'The view from here. もう一度。');
  assert.deepEqual(captionsFor(c), cues);
  c.duration = 9;
  assert.deepEqual(captionsFor(c), [
    { start: 0.167, end: 3, text: cues[0].text },
    { start: 3.75, end: 7.65, text: cues[1].text },
  ]);
  c.duration = 6;
  assert.deepEqual(captionsFor(c), cues);
});

test('invalid or incomplete captions never silently replace, clip or reorder a transcript', () => {
  for (const bad of [
    '',
    'WEBVTT',
    srt.replace('02.500', '01.500'),
    srt.replace('02.500', '02.50'),
    srt.replace('05.100', '09.000'),
    srt.replace('The', '<b>The</b>'),
    srt.replace('もう一度。', ''),
    srt.replace('00,111', '02,000'),
    srt.replace('The', 'x'.repeat(2001)),
    srt.replace('もう一度。', '\ufffd'),
  ])
    assert.throws(() => parseSrt(bad, 6));
  const c = subject();
  assert.equal(campaignSchema.safeParse(c).success, true);
  assert.equal(campaignSchema.safeParse({ ...c, narration: 'Mismatched text' }).success, false);
  assert.equal(
    campaignSchema.safeParse({ ...c, captionTrack: { duration: 6, cues: [cues[1], cues[0]] } }).success,
    false,
  );
  for (const start of [-1, NaN, 2, Infinity]) assert.ok(captionIssue([{ text: 'One', start, end: 2 }], 6));
  assert.ok(captionIssue([{ text: 'One', start: 1.999, end: 2 }], 6));
});

test('updates and translations never leak the previous transcript or stale timings into burn-in or file output', () => {
  const c = subject();
  assert.deepEqual(editFields(c, { title: 'Version 2' }).captionTrack, c.captionTrack);
  assert.deepEqual(editFields(c, { narration: 'Our news' }).captionTrack, undefined);
  assert.deepEqual(captionsFor({ ...c, narration: 'Our news' }), [{ text: 'Our news', start: 0, end: 6 }]);
  const translated = localDraft(
    c,
    'France',
    { ...sourceCopy(c), narration: 'Bienvenue.' },
    { url: '', disclosure: '', keepSoundtrack: true },
  );
  const row = { headline: 'Bonjour', body: 'Nouveau', cta: 'Découvrir', locale: 'fr', key: 'French' };
  const version = applyVariant(c, { ...row, sequence: { narration: 'Bienvenue.' } });
  for (const copy of [version, translated]) {
    assert.equal(copy.captionTrack, undefined);
    assert.deepEqual(captionsFor(copy), [{ text: 'Bienvenue.', start: 0, end: 6 }]);
  }
  assert.deepEqual(applyVariant(c, row).captionTrack, c.captionTrack);
});

test('splitting snaps to the playhead and keeps words and grapheme clusters intact', () => {
  assert.deepEqual(splitCue({ text: 'From here to there.', start: 0, end: 4 }, 2), [
    { text: 'From here', start: 0, end: 2 },
    { text: 'to there.', start: 2, end: 4 },
  ]);
  const halves = splitCue({ text: '🌈🏳️‍🌈', start: 1, end: 5 }, 5);
  assert.deepEqual(
    halves.map((c) => c.text),
    ['🌈', '🏳️‍🌈'],
  );
  assert.equal(halves[1].start, 3);
});

test('a short or indivisible cue never creates an empty caption and invalid sidecars are rejected before encoding', () => {
  const original = { text: '🏳️‍🌈', start: 0, end: 0.1 };
  assert.equal(canSplitCue(original), false);
  assert.deepEqual(splitCue(original, 0.05), [original]);
  assert.equal(canSplitCue({ ...original, text: 'ab', end: 0.067 }), false);
  assert.equal(canSplitCue({ ...original, text: 'ab', end: 0.068 }), true);
  for (const text of ['  ', 'a\n\nb', '<b>Invisible tags</b>', 'a --> b', '{\\an7}Position']) {
    assert.throws(() => formatSrt([{ ...original, text }]), /Caption 1/);
  }
  assert.throws(() => formatSrt([{ ...original, end: 0.0001 }]), /millisecond/);
  assert.throws(() => formatSrt([original, original]), /Caption 2/);
});

test('30fps stepping round trips through every SRT millisecond boundary without dropping a frame', () => {
  for (let frame = 0; frame <= 2700; frame++) {
    const actual = frame / 30;
    const stamp = captionMarker(actual);
    assert.ok(stamp <= actual && stamp > (frame - 1) / 30, 'frame ' + frame);
    for (const time of [actual, stamp]) {
      assert.equal(stepCaptionFrame(time, -1, 90), Math.max(0, frame - 1) / 30);
      assert.equal(stepCaptionFrame(time, 1, 90), Math.min(2700, frame + 1) / 30);
    }
  }
  assert.equal(captionMarker(2 / 30), 0.066);
  assert.equal(captionMarker(0.067), 0.067);
  assert.equal(stepCaptionFrame(0.25, 1, 15), 8 / 30);
  assert.equal(stepCaptionFrame(0.25, -1, 15), 7 / 30);
  assert.equal(splitCue({ start: 0, end: 1, text: 'First, second.' }, 2 / 30)[1].start, 0.066);
});

test('alignment preserves every word and gap and rejects clipped starts and ends', () => {
  const shifted = alignCaptions(cues, 1, 3, 6);
  assert.deepEqual(shifted, [
    { ...cues[0], start: 0.611, end: 2.5 },
    { ...cues[1], start: 3, end: 5.6 },
  ]);
  assert.deepEqual(alignCaptions(shifted, 0, 0.111, 6), cues);
  assert.throws(() => alignCaptions(cues, 1, 2, 6), /outside/);
  assert.throws(() => alignCaptions(cues, 0, 1.1, 6), /outside/);
  assert.equal(captionGap(cues, 0.12, 6), null);
  assert.equal(captionGap(cues, 2.467, 6), null);
  assert.deepEqual(captionGap(cues, 2.466, 6), { index: 1, cue: { start: 2.466, end: 2.5, text: '' } });
  assert.deepEqual(captionGap(cues, 0, 6)?.cue, { start: 0, end: 0.111, text: '' });
  assert.deepEqual(captionGap(cues, 5.1, 6)?.cue, { start: 5.1, end: 6, text: '' });
});
