import assert from 'node:assert/strict';
import test from 'node:test';
import { masterInputFromStoryboard, masterInputSchema, masterPropsSchema, type MasterInput } from '../../src/video/props';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './compositionFixture';

const HEX = 'a1b2c3d4'.repeat(6);
const SERVER_AUDIO = `http://127.0.0.1:41234/a/${HEX}/audio.wav`;
const SERVER_PICTURE = `http://127.0.0.1:41234/a/${HEX}/picture.mp4`;
const APP_AUDIO = '/api/media/download/016/voiceover_1.wav';

const build = (over: Partial<Parameters<typeof masterInputFromStoryboard>[0]> = {}) => masterInputFromStoryboard({
  scenes: fixtureScenes, timeline: fixtureTimeline(), title: FIXTURE_TITLE, format: 'rapid-30s', includeBrandMark: true,
  picture: null, hasAudio: false, assets: {}, ...over,
});
const input: MasterInput = build();
const accepts = (value: unknown) => masterInputSchema.safeParse(value).success;
const firstScene = (over: Record<string, unknown>) => ({
  ...input, scenes: [{ ...input.scenes[0], ...over }, ...input.scenes.slice(1)],
});
const withTimeline = (over: Record<string, unknown>) => ({ ...input, timeline: { ...input.timeline, ...over } });
const picture = { key: 'picture', durationSec: 28, playbackRate: 1 };

test('a storyboard becomes props holding only the listed fields', () => {
  assert.ok(accepts(input));
  assert.deepEqual(Object.keys(input.scenes[0]!).sort(), ['graphicLabels', 'highlightWords', 'kineticText', 'sceneNumber', 'visualTemplate']);
  const json = JSON.stringify(input);
  for (const hidden of ['assetPrompt', 'visualAction', 'voiceover', 'A bee crosses the frame.']) assert.ok(!json.includes(hidden), hidden);
  assert.equal('layout' in masterInputSchema.parse({ ...input, extra: 1, layout: {} }), false);
  assert.equal(masterPropsSchema.parse(input).layout, undefined);
});

test('a retired template name is translated and an unknown one becomes the plain callout', () => {
  const template = (visualTemplate: string) => masterInputSchema.parse(firstScene({ visualTemplate })).scenes[0]!.visualTemplate;
  assert.equal(template('checkout-vault'), 'reveal-card');
  assert.equal(template('constructor'), 'metric-callout');
});

test('assets match the media the props declare', () => {
  assert.ok(accepts({ ...input, assets: {} }));
  assert.ok(accepts({ ...input, audio: { key: 'audio' }, assets: { audio: SERVER_AUDIO } }));
  assert.ok(accepts({ ...input, audio: { key: 'audio' }, assets: { audio: APP_AUDIO } }));
  assert.ok(accepts({ ...input, picture, audio: { key: 'audio' }, assets: { audio: SERVER_AUDIO, picture: SERVER_PICTURE } }));
  assert.ok(!accepts({ ...input, picture, assets: {} }));
  assert.ok(!accepts({ ...input, audio: { key: 'audio' }, assets: {} }));
  assert.ok(!accepts({ ...input, assets: { audio: SERVER_AUDIO } }), 'an asset nothing declares');
  assert.ok(!accepts({ ...input, assets: { logo: SERVER_AUDIO } }), 'an unknown asset key');
  assert.throws(() => build({ picture: { durationSec: 28, playbackRate: 1 } }));
  assert.equal(build({ hasAudio: true, assets: { audio: APP_AUDIO } }).assets.audio, APP_AUDIO);
});

for (const url of [
  'https://example.invalid/a.wav', `http://localhost:4000/a/${HEX}/audio.wav`, `https://127.0.0.1:4000/a/${HEX}/audio.wav`,
  'http://127.0.0.1:4000/a/abc/audio.wav', `http://127.0.0.1:4000/a/${HEX}/../secret`, `http://127.0.0.1:4000/a/${HEX}/..`,
  `http://127.0.0.1:4000@evil.example/a/${HEX}/audio.wav`, '//evil.example/api/media/download/016/a.wav',
  '/api/media/download/../admin', '/api/media/download/016/..', '/api/media/download/016/%2e%2e', '/api/media/download/016/a.wav?x=1',
  '/api/admin/settings', 'file:///etc/passwd', `${SERVER_AUDIO}\n`,
]) {
  test(`asset address refused: ${JSON.stringify(url)}`, () => {
    assert.ok(!accepts({ ...input, audio: { key: 'audio' }, assets: { audio: url } }));
  });
}

for (const url of [
  'javascript://alert(1)', 'file:///etc/passwd', 'http://169.254.169.254/', '//evil.example/x', 'data:text/html,<b>x</b>',
  '  https://example.invalid/x', 'HTTPS://EXAMPLE.INVALID',
]) {
  test(`address refused in every text field: ${url}`, () => {
    assert.ok(!accepts({ ...input, title: url }), 'title');
    assert.ok(!accepts(firstScene({ kineticText: url })), 'kineticText');
    assert.ok(!accepts(firstScene({ highlightWords: ['BEE', url] })), 'highlightWords');
    assert.ok(!accepts(firstScene({ graphicLabels: { value: url } })), 'graphicLabels');
    assert.ok(!accepts(withTimeline({ words: [{ text: url, start: 0, end: 1 }] })), 'word');
  });
}

test('ordinary text that only resembles an address is accepted', () => {
  for (const text of ['Data: 76 of 77', 'BEFORE / AFTER', 'Ratio 3:1', '100 mL → 109 mL']) {
    assert.ok(accepts(firstScene({ kineticText: text })), text);
  }
  assert.ok(accepts(withTimeline({ words: [{ text: 'data:', start: 0, end: 1 }] })));
});

const word = { text: 'bee', start: 0, end: 1 };
const REJECTED: [string, unknown][] = [
  ['33 scenes', { ...input, scenes: Array.from({ length: 33 }, () => input.scenes[0]) }],
  ['33 scene windows', withTimeline({ scenes: Array.from({ length: 33 }, () => input.timeline.scenes[0]) })],
  ['2,001 words', withTimeline({ words: Array.from({ length: 2_001 }, () => word) })],
  ['a long word', withTimeline({ words: [{ ...word, text: 'x'.repeat(161) }] })],
  ['a long title', { ...input, title: 'x'.repeat(201) }],
  ['a long kineticText', firstScene({ kineticText: 'x'.repeat(161) })],
  ['a long label', firstScene({ graphicLabels: { value: 'x'.repeat(33) } })],
  ['a negative time', withTimeline({ words: [{ ...word, start: -0.1 }] })],
  ['a time that is not a number', withTimeline({ words: [{ ...word, end: Number.NaN }] })],
  ['an infinite time', withTimeline({ scenes: [{ sceneNumber: 1, startSec: 0, endSec: Infinity }] })],
  ['a word that ends before it starts', withTimeline({ words: [{ text: 'bee', start: 2, end: 1 }] })],
  ['26.9 seconds', withTimeline({ durationSec: 26.9 })],
  ['68.1 seconds', withTimeline({ durationSec: 68.1 })],
  ['another picture key', { ...input, picture: { ...picture, key: SERVER_PICTURE }, assets: { picture: SERVER_PICTURE } }],
  ['another audio key', { ...input, audio: { key: 'music' }, assets: { audio: SERVER_AUDIO } }],
  ['a zero playback rate', { ...input, picture: { ...picture, playbackRate: 0 }, assets: { picture: SERVER_PICTURE } }],
  ['an unknown format', { ...input, format: 'square' }],
];
for (const [name, value] of REJECTED) test(`refused: ${name}`, () => assert.ok(!accepts(value)));
