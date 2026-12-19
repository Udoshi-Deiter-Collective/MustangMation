import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CaptionWord } from '../types/media';
import type { CaptionTimingsView } from '../types/pipeline';
import {
  groupByCaptionLine,
  isDirty,
  nudgeWord,
  resetWord,
  setWordTime,
  sourceLabel,
  validateTimings,
} from './captionTimingEdit';

function makeWords(n: number): CaptionWord[] {
  return Array.from({ length: n }, (_, i) => ({ text: `w${i}`, start: i * 0.5, end: i * 0.5 + 0.4 }));
}

function view(partial: Partial<CaptionTimingsView>): CaptionTimingsView {
  return {
    topicId: 1,
    basis: 'b',
    available: true,
    unavailableReason: null,
    source: 'flite',
    baselineSource: 'flite',
    provider: null,
    words: [],
    baseline: [],
    durationSec: 30,
    ...partial,
  };
}

describe('captionTimingEdit', () => {
  it('nudges a word by moving start and end together, immutably', () => {
    const words = makeWords(4);
    const next = nudgeWord(words, 2, 0.05);
    assert.equal(next[2].start, 1.05);
    assert.equal(next[2].end, 1.45);
    assert.equal(words[2].start, 1);
    assert.notEqual(next, words);
  });

  it('clamps a negative nudge at zero and keeps the word duration', () => {
    const words = makeWords(2);
    const next = nudgeWord(words, 0, -0.25);
    assert.equal(next[0].start, 0);
    assert.equal(next[0].end, 0.4);
  });

  it('rounds typed times to 0.01', () => {
    const next = setWordTime(makeWords(4), 2, 'start', 1.234);
    assert.equal(next[2].start, 1.23);
  });

  it('validates order, overlap and range with the UI-SPEC copy', () => {
    const words: CaptionWord[] = [
      { text: 'a', start: 0, end: 0.4 },
      { text: 'b', start: 0.5, end: 0.5 },
      { text: 'c', start: 0.2, end: 0.9 },
      { text: 'd', start: 1.0, end: 31 },
      { text: 'e', start: -0.1, end: 0.3 },
    ];
    const errors = validateTimings(words, 30);
    assert.equal(errors[0], undefined);
    assert.equal(errors[1], 'Start must come before end.');
    assert.equal(errors[2], 'This word overlaps the previous word.');
    assert.equal(errors[3], 'Times must stay within the voiceover length (30.0 s).');
    assert.ok(errors[4]);
  });

  it('accepts a valid list', () => {
    assert.deepEqual(validateTimings(makeWords(5), 30), {});
  });

  it('groups words by caption chunk and balanced lines like the renderer', () => {
    const groups = groupByCaptionLine(makeWords(11));
    assert.equal(groups.length, 2);
    assert.equal(groups[0].caption, 1);
    assert.equal(groups[0].words.length, 9);
    assert.deepEqual(groups[0].lines.map((l) => l.length), [5, 4]);
    assert.deepEqual(groups[1].lines.map((l) => l.length), [2]);
    assert.equal(groups[1].words[0].index, 9);
  });

  it('isDirty compares at 0.01 precision', () => {
    const words = makeWords(3);
    assert.equal(isDirty(words.map((w) => ({ ...w, start: w.start + 0.001 })), words), false);
    assert.equal(isDirty(nudgeWord(words, 1, 0.05), words), true);
  });

  it('resetWord restores one word from the baseline', () => {
    const base = makeWords(4);
    const edited = nudgeWord(base, 3, 0.25);
    const reset = resetWord(edited, base, 3);
    assert.deepEqual(reset[3], base[3]);
  });

  it('labels the timing source', () => {
    assert.equal(sourceLabel(view({ source: 'flite' })), 'Local alignment');
    assert.equal(sourceLabel(view({ source: 'provider', baselineSource: 'provider', provider: 'deepgram' })), 'Deepgram');
    assert.equal(sourceLabel(view({ source: 'provider', baselineSource: 'provider', provider: 'elevenlabs' })), 'ElevenLabs');
    assert.equal(sourceLabel(view({ source: 'estimated', baselineSource: 'estimated' })), 'Estimated');
    assert.equal(sourceLabel(view({ source: 'editor', baselineSource: 'flite' })), 'Local alignment');
  });
});
