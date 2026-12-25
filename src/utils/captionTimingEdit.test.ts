import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import { captionLineStats, safeZoneCheck } from '../../server/fileQa';
import { recordTextBoxes, type TextBox } from '../../server/frameLayout';
import type { CaptionWord } from '../types/media';
import type { CaptionTimingsView, StoryboardScene } from '../types/pipeline';
import { renderVideoFrame } from './canvasRenderer';
import { captionPageAt, pageCaptions, paginate } from './captionPager';
import { estimatedWords, PAGER_FIXTURES } from './captionPagerFixtures';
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

  it('groups words into the pages the viewer sees', () => {
    for (const { name, text } of PAGER_FIXTURES) {
      const words = estimatedWords(text, 30);
      const groups = groupByCaptionLine(words);
      const pages = paginate(words);
      assert.deepEqual(groups.map((group) => group.caption), pages.map((_, i) => i + 1), name);
      pages.slice(0, -1).forEach((page, i) => assert.ok(page.words.length >= 5 && page.words.length <= 7, `${name} page ${i + 1}`));
      // Every editable word appears exactly once, in order, with its own index.
      assert.deepEqual(groups.flatMap((group) => group.words.map((entry) => entry.index)), words.map((_, i) => i), name);
      for (const group of groups) {
        assert.ok(group.lines.length <= 2, name);
        assert.deepEqual(group.lines.flat(), group.words.map((entry) => entry.index), name);
        for (const entry of group.words) assert.equal(entry.word, words[entry.index]);
      }
    }
  });

  it('keeps group sizes at five to seven words except the last', () => {
    const sizes = groupByCaptionLine(makeWords(23)).map((group) => group.words.length);
    assert.equal(sizes.reduce((sum, size) => sum + size, 0), 23);
    for (const size of sizes.slice(0, -1)) assert.ok(size >= 5 && size <= 7, sizes.join(','));
  });

  it('lists a word the viewer sees split at a dash once, on the page where it begins', () => {
    const words = makeWords(12).map((word, i) => (i === 5 ? { ...word, text: 'sprays—they' } : word));
    const groups = groupByCaptionLine(words);
    assert.deepEqual(groups.flatMap((group) => group.words.map((entry) => entry.index)), words.map((_, i) => i));
  });

  it('has no groups without words', () => {
    assert.deepEqual(groupByCaptionLine([]), []);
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

describe('burned captions on the canvas renderer', () => {
  registerBrandFonts();

  const sceneOf = (partial: Partial<StoryboardScene> = {}): StoryboardScene => ({
    sceneNumber: 1, startSec: 0, endSec: 30, visualAction: '', audioSfx: '', hasFace: false, assetPrompt: '',
    voiceover: '', kineticText: '', highlightWords: [], visualTemplate: 'metric-callout', ...partial,
  } as StoryboardScene);

  function newRecorder() {
    const canvas = createCanvas(1080, 1920);
    return recordTextBoxes(canvas.getContext('2d') as unknown as CanvasRenderingContext2D);
  }

  function captionsAt(recorder: ReturnType<typeof newRecorder>, scene: StoryboardScene, timeSec: number, captionWords?: CaptionWord[]): TextBox[] {
    recorder.boxes.length = 0;
    renderVideoFrame(recorder.ctx, {
      scenes: [scene], timeSec, topicTitle: 't', overlay: 'none', includeBrandMark: false, overlayOnly: true, captionWords,
    });
    return recorder.boxes.filter((entry) => entry.role === 'caption');
  }

  it('draws exactly the pager page and lines, inside the caption band, for every fixture', () => {
    const recorder = newRecorder();
    const measure = (text: string) => {
      recorder.ctx.font = '700 60px "DM Sans", "DejaVu Sans", sans-serif';
      return recorder.ctx.measureText(text).width;
    };
    for (const { name, text } of PAGER_FIXTURES) {
      const words = estimatedWords(text, 30);
      const pages = pageCaptions(words, { measure, maxWidth: 840, durationSec: 30 });
      const layout = [];
      for (let timeSec = 0; timeSec < 30; timeSec += 0.2) {
        const boxes = captionsAt(recorder, sceneOf(), timeSec, words);
        const page = captionPageAt(pages, timeSec);
        assert.equal(boxes.map((entry) => entry.text).join(' '), page?.lines.join(' ') ?? '', `${name} at ${timeSec}`);
        for (const entry of boxes) {
          assert.ok(entry.x0 >= 90 && entry.x1 <= 990 && entry.y0 >= 950 && entry.y1 <= 1250, `${name}: ${JSON.stringify(entry)}`);
          assert.ok(entry.px >= 40 && entry.px <= 60 && Number.isInteger(entry.px), `${name}: ${entry.px}px`);
        }
        layout.push({ timeSec, boxes });
      }
      const stats = captionLineStats(layout);
      assert.equal(stats.maxLines, Math.max(...pages.map((page) => page.lines.length)), name);
      const perLine = pages.flatMap((page) => page.lines.map((line) => line.split(' ').length));
      assert.equal(stats.maxWordsPerLine, Math.max(...perLine), name);
    }
  });

  it('shrinks a lone word wider than the band at the smallest size until it fits', () => {
    const words = [{ text: 'pneumonoultramicroscopicsilicovolcanoconiosis', start: 0, end: 2 }];
    const boxes = captionsAt(newRecorder(), sceneOf(), 1, words);
    assert.equal(boxes.length, 1);
    assert.ok(boxes[0].px < 40 && boxes[0].x0 >= 90 && boxes[0].x1 <= 990);
  });

  it('pages the scene narration when no word times exist, through the end of the scene', () => {
    const scene = sceneOf({ voiceover: PAGER_FIXTURES[1].text });
    const recorder = newRecorder();
    const shown = new Set<string>();
    for (let timeSec = 0; timeSec <= 30; timeSec += 0.1) {
      const line = captionsAt(recorder, scene, timeSec).map((entry) => entry.text).join(' ');
      assert.ok(line, `no caption at ${timeSec}`);
      shown.add(line);
    }
    assert.deepEqual([...shown].join(' '), PAGER_FIXTURES[1].text);
    assert.ok(captionsAt(recorder, scene, 30).length > 0);
  });

  it('pages once per word list, not once per frame', () => {
    const { ctx } = newRecorder();
    let measured = 0;
    const counting = new Proxy(ctx, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (prop === 'measureText') measured += 1;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
      set: (target, prop, value) => Reflect.set(target, prop, value, target),
    });
    const words = estimatedWords(PAGER_FIXTURES[0].text, 30);
    const frame = (list: CaptionWord[]) => {
      measured = 0;
      renderVideoFrame(counting, { scenes: [sceneOf()], timeSec: 1, topicTitle: 't', overlay: 'none', includeBrandMark: false, overlayOnly: true, captionWords: list });
      return measured;
    };
    const first = frame(words);
    const second = frame(words);
    assert.ok(second < first / 3, `${second} measurements after ${first}`);
    assert.ok(frame([...words]) > second, 'a new word list is paged again');
  });

  it('redraws the stored words of an older master as captions that pass the safe-zone check', () => {
    // captionWordsUsed as an older master stores it: untouched script tokens, dash-glued words included.
    const words = estimatedWords(PAGER_FIXTURES[0].text, 30);
    const recorder = newRecorder();
    const layout = Array.from({ length: 300 }, (_, i) => ({ timeSec: i / 10, boxes: captionsAt(recorder, sceneOf(), i / 10, words) }));
    const captions = captionLineStats(layout);
    assert.ok(captions.maxLines > 0);
    assert.equal(safeZoneCheck({ regionMaxLuma: { top: 33, bottom: 32, left: 31, right: 33 }, captions, offenders: [] }, 'studio-render').passed, true);
  });
});
