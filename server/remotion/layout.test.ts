import assert from 'node:assert/strict';
import test from 'node:test';
import { estimatedWords, PAGER_FIXTURES } from '../../src/utils/captionPagerFixtures';
import { CAPTION_BOX, refineCaptionSizes, resolveLayout, SAFE_ZONE, type MeasureFont } from '../../src/video/layout';
import { masterInputFromStoryboard, resolvedLayoutSchema, type Box, type MasterInput, type ResolvedLayout } from '../../src/video/props';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './compositionFixture';

const FONTS = { 'DM Sans': true, 'Bricolage Grotesque': true, 'JetBrains Mono': true };
const measure = (text: string, font: MeasureFont) => text.length * font.size * (font.family.includes('Mono') ? 0.6 : 0.54);
const input = masterInputFromStoryboard({
  scenes: fixtureScenes, timeline: fixtureTimeline(), title: FIXTURE_TITLE, format: 'rapid-30s', includeBrandMark: true,
  picture: null, hasAudio: false, assets: {},
});
const film: MasterInput = {
  ...input, picture: { key: 'picture', durationSec: 28, playbackRate: 1 }, assets: { picture: '/api/media/download/016/film.mp4' },
};
const withScript = (text: string): MasterInput => ({ ...input, timeline: { ...input.timeline, words: estimatedWords(text, 27.7) } });
const firstScene = (over: Partial<MasterInput['scenes'][number]>, base = input): MasterInput => ({
  ...base, scenes: [{ ...base.scenes[0]!, ...over }, ...base.scenes.slice(1)],
});

function assertInside(box: Box, zone: { x0: number; x1: number; y0: number; y1: number }, name: string) {
  assert.ok(box.w > 0 && box.h > 0, `${name}: empty box`);
  assert.ok(box.x >= zone.x0 && box.x + box.w <= zone.x1, `${name}: x ${box.x}-${box.x + box.w}`);
  assert.ok(box.y >= zone.y0 && box.y + box.h <= zone.y1, `${name}: y ${box.y}-${box.y + box.h}`);
}

function assertRules(layout: ResolvedLayout, name: string) {
  for (const page of layout.captions) {
    assert.ok(page.lines.length === 1 || page.lines.length === 2, `${name}: ${page.lines.length} lines`);
    for (const line of page.lines) {
      assertInside(line.box, CAPTION_BOX, `${name}: "${line.text}"`);
      assert.ok(line.fontSize >= 40 && line.fontSize <= 60, `${name}: ${line.fontSize} px`);
      assert.ok(measure(line.text, { family: 'DM Sans', weight: 700, size: line.fontSize }) <= 840, `${name}: "${line.text}" too wide`);
    }
    if (page.lines[1]) assert.ok(page.lines[0]!.box.y + page.lines[0]!.box.h <= page.lines[1].box.y);
  }
  const above = { ...SAFE_ZONE, y1: CAPTION_BOX.y0 };
  for (const item of [...layout.stats, ...layout.texts, ...layout.panels]) assertInside(item.box, above, name);
  if (layout.brandMark) assertInside(layout.brandMark, above, 'brand mark');
}

/** Texts shown at the same time must not cover each other. */
function assertNoOverlap(layout: ResolvedLayout, sceneNumber: number) {
  const items = [...layout.stats, ...layout.texts].filter((item) => item.sceneNumber === sceneNumber);
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
    const apart = a.box.x + a.box.w <= b.box.x || b.box.x + b.box.w <= a.box.x
      || a.box.y + a.box.h <= b.box.y + 0.01 || b.box.y + b.box.h <= a.box.y + 0.01;
    assert.ok(apart, `scene ${sceneNumber}: "${a.text}" covers "${b.text}"`);
  }));
}

for (const fixture of PAGER_FIXTURES) {
  test(`every box is in its zone: ${fixture.name}`, () => {
    const layout = resolveLayout(withScript(fixture.text), measure, FONTS);
    assert.ok(layout.captions.length > 3);
    assertRules(layout, fixture.name);
  });
}

test('drawn and filmed layouts keep every scene in bounds without overlaps', () => {
  for (const base of [input, film]) {
    const layout = resolveLayout(base, measure, FONTS);
    assertRules(layout, 'fixture');
    for (const scene of base.scenes) assertNoOverlap(layout, scene.sceneNumber);
    assert.deepEqual(resolvedLayoutSchema.parse(JSON.parse(JSON.stringify(layout))), layout);
  }
});

test('the longest allowed text still stays inside', () => {
  const long = Array.from({ length: 40 }, () => 'LONG').join(' ').slice(0, 160);
  const labels = Object.fromEntries(['label', 'value', 'note', 'compareLabel', 'compareValue', 'compareNote'].map((slot) => [slot, 'W'.repeat(32)]));
  for (const [title, kineticText] of [[`${long} ${long}`.slice(0, 200), long], ['W'.repeat(200), 'W'.repeat(160)]]) {
    const layout = resolveLayout(
      firstScene({ kineticText: kineticText!, visualTemplate: 'stacked-comparison', graphicLabels: labels }, { ...input, title: title! }), measure, FONTS,
    );
    assertRules(layout, 'long');
    assertNoOverlap(layout, 1);
    assert.ok(layout.stats.every((stat) => stat.fontSize >= 28));
  }
});

test('stats come from the labels of the template that is drawn, over the scene window', () => {
  const { stats } = resolveLayout(input, measure, FONTS);
  assert.equal(stats[0]!.text, '1/12 TEASPOON');
  assert.ok(stats[0]!.showFromSec < 5);
  assert.ok(stats[0]!.fontSize >= 64);
  assert.equal(stats[0]!.hideAtSec, input.timeline.scenes[0]!.endSec);
  assert.deepEqual([...new Set(stats.map((stat) => stat.sceneNumber))], [1, 2, 6]);
  // Retired names are resolved, and a template with an empty required slot draws no figure, as on the canvas.
  const retired = firstScene({ visualTemplate: 'checkout-vault' as never });
  assert.equal(resolveLayout(retired, measure, FONTS).stats[0]!.text, '1/12 TEASPOON');
  assert.notEqual(resolveLayout(firstScene({ graphicLabels: { value: '7' } }), measure, FONTS).stats[0]!.sceneNumber, 1);
});

test('over a film a scene keeps its words only when they state a figure no card shows; the title is always over the first scene', () => {
  const drawn = resolveLayout(input, measure, FONTS).texts;
  const filmed = resolveLayout(film, measure, FONTS).texts;
  assert.equal(new Set(drawn.filter((text) => text.kind === 'kinetic').map((text) => text.sceneNumber)).size, 6);
  const over = filmed.filter((text) => text.kind === 'kinetic');
  const cards = new Set(resolveLayout(film, measure, FONTS).stats.map((stat) => stat.sceneNumber));
  for (const line of over) {
    assert.match(film.scenes.find((scene) => scene.sceneNumber === line.sceneNumber)!.kineticText, /\d/);
    assert.ok(!cards.has(line.sceneNumber));
  }
  const fact = firstScene({ kineticText: '76 OF 77 EXPERTS: ZERO EVIDENCE', visualTemplate: 'metric-callout' }, film);
  const written = resolveLayout(fact, measure, FONTS);
  assert.equal(written.texts.filter((text) => text.kind === 'kinetic' && text.sceneNumber === 1).map((text) => text.text).join(' '), '76 OF 77 EXPERTS: ZERO EVIDENCE');
  assert.ok(written.texts.every((text) => text.kind !== 'kinetic' || text.hideAtSec - text.showFromSec <= 5));
  assertRules(written, 'fact');
  assertNoOverlap(written, 1);
  for (const texts of [drawn, filmed]) {
    const title = texts.filter((text) => text.kind === 'title');
    assert.equal(title.map((line) => line.text).join(' '), FIXTURE_TITLE);
    assert.ok(title.every((line) => line.showFromSec === 0 && line.sceneNumber === 1));
  }
});

test('a lone word too wide for the band shrinks below 40 px instead of leaving it', () => {
  const { captions } = resolveLayout(withScript(`Say ${'x'.repeat(80)} once`), measure, FONTS);
  const line = captions.flatMap((page) => page.lines).find((candidate) => candidate.text.length === 80)!;
  assert.ok(line.fontSize < 40);
  assertInside(line.box, CAPTION_BOX, 'long word');
});

test('refining only shrinks, down to 40 px, and keeps the boxes in the band', () => {
  const layout = resolveLayout(withScript(PAGER_FIXTURES[0]!.text), measure, FONTS);
  assert.deepEqual(refineCaptionSizes(layout, () => 60), layout);
  const refined = refineCaptionSizes(layout, () => 45.67);
  assertRules(refined, 'refined');
  assert.ok(refined.captions.every((page) => page.lines.every((line) => line.fontSize === 45)));
  assert.ok(refineCaptionSizes(layout, () => 10).captions.every((page) => page.lines.every((line) => line.fontSize === 40)));
});

test('the layout is deterministic and leaves its input alone', () => {
  const before = structuredClone(input);
  assert.deepEqual(resolveLayout(input, measure, FONTS), resolveLayout(input, measure, FONTS));
  assert.deepEqual(input, before);
});

test('film comparison cards stay above the speaker and clear the brand mark', () => {
  const layout = resolveLayout(firstScene({
    visualTemplate: 'stacked-comparison',
    graphicLabels: { label: 'Water', value: '100 mL', note: 'Before', compareNote: 'After', compareLabel: 'Ice', compareValue: '109 mL' },
  }, film), measure, FONTS);
  const cards = layout.panels.filter(item => item.sceneNumber === 1);
  assert.equal(cards.length, 2);
  assert.ok(cards[0]!.box.x + cards[0]!.box.w < cards[1]!.box.x);
  for (const card of cards) {
    assert.ok(card.box.y + card.box.h <= 450);
    assert.ok(card.box.x > layout.brandMark!.x + layout.brandMark!.w);
  }
  assertRules(layout, 'presenter');
  assertNoOverlap(layout, 1);
});
