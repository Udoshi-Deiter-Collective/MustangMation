import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StoryboardScene } from '../types/pipeline';
import { StudioApiError } from './apiError';
import { fetchTimeline, plannedWords, previewInput, type TimelineResponse } from './previewApi';

const scene = (sceneNumber: number, startSec: number, endSec: number, voiceover: string): StoryboardScene => ({
  sceneNumber, startSec, endSec, voiceover, visualAction: 'Ice floats in a glass.', kineticText: 'ICE FLOATS',
  visualTemplate: 'metric-callout', highlightWords: ['ICE'], audioSfx: '',
  // Fields a storyboard may carry that must never become a media address.
  assets: { audio: 'https://evil.example/a.wav' }, audio: 'https://evil.example/b.wav',
} as unknown as StoryboardScene);

const scenes = [scene(1, 0, 15, 'Why does ice float?'), scene(2, 15, 30, 'It takes up more space.')];

const planned: TimelineResponse = {
  timeline: null, problem: null, timingSource: null, voiceover: null, picture: null,
  planned: { durationSec: 30, scenes: [{ sceneNumber: 1, startSec: 0, endSec: 15 }, { sceneNumber: 2, startSec: 15, endSec: 30 }] },
};
const narrated: TimelineResponse = {
  ...planned,
  timeline: {
    durationSec: 27, speed: 0.9, source: 'flite',
    scenes: [{ sceneNumber: 1, startSec: 0, endSec: 12 }, { sceneNumber: 2, startSec: 12, endSec: 27 }],
    words: [{ text: 'Why', start: 0.1, end: 0.4 }],
  },
  timingSource: 'flite',
  voiceover: { versionId: 4, filename: 'VID_013_voiceover_v1.wav', leadTrimSec: 0.4 },
};
const film = { versionId: 9, filename: 'VID_013_video_v2.mp4', filmSec: 30 };

const build = (response: TimelineResponse, extra: Partial<Parameters<typeof previewInput>[0]> = {}) => previewInput({
  scenes, title: 'Why ice floats', format: 'rapid-30s', includeBrandMark: true, guides: false, topicCode: '013', useFilm: true, response, ...extra,
});

const reply = (body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), {
  status: 200, headers: { 'Content-Type': 'application/json' },
})) as unknown as typeof fetch;

test('fetchTimeline reads the topic and validates the answer', async () => {
  const urls: string[] = [];
  const spy = (async (url: string) => {
    urls.push(url);
    return reply(narrated)(url);
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchTimeline('013', undefined, spy), narrated);
  assert.deepEqual(urls, ['/api/media/timeline/013']);
  await assert.rejects(fetchTimeline('013', undefined, reply({ timeline: { durationSec: '27' } })), (err) => err instanceof StudioApiError && err.status === 502);
});

test('a voiceover take gives its own clock, sound and speed', () => {
  const preview = build(narrated);
  assert.ok(preview.mode === 'narration');
  assert.equal(preview.input.timeline.durationSec, 27);
  assert.equal(preview.narrationSpeed, 0.9);
  assert.equal(preview.narrationLeadSec, 0.4);
  assert.equal(preview.estimated, false);
  assert.deepEqual(preview.input.assets, { audio: '/api/media/download/013/VID_013_voiceover_v1.wav' });
  assert.equal(preview.input.picture, null);
});

test('estimated word timings are reported', () => {
  const preview = build({ ...narrated, timingSource: 'estimated' });
  assert.ok(preview.mode === 'narration' && preview.estimated);
});

test('a film in sync is the picture, stretched to the narration', () => {
  const preview = build({ ...narrated, picture: { ...film, sync: { inSync: true, reason: null } } });
  assert.ok(preview.mode === 'narration');
  assert.equal(preview.input.assets.picture, '/api/media/download/013/VID_013_video_v2.mp4');
  assert.deepEqual(preview.input.picture, { key: 'picture', durationSec: 30, playbackRate: 30 / 27 });
});

test('a film out of sync, unjudged or not chosen is left out', () => {
  const outOfSync = { ...film, sync: { inSync: false, reason: 'A shot moved.' } };
  const inSync = { ...film, sync: { inSync: true, reason: null } };
  for (const preview of [
    build({ ...narrated, picture: outOfSync }),
    build({ ...narrated, picture: { ...film, sync: null } }),
    build({ ...narrated, picture: inSync }, { useFilm: false }),
  ]) {
    assert.ok(preview.mode === 'narration');
    assert.equal(preview.input.picture, null);
    assert.equal(preview.input.assets.picture, undefined);
  }
});

test('without a take the storyboard sets the times, silently', () => {
  const preview = build(planned);
  assert.ok(preview.mode === 'planned');
  assert.equal(preview.narrationSpeed, 1);
  assert.equal(preview.input.audio, null);
  assert.deepEqual(preview.input.assets, {});
  assert.deepEqual(preview.input.timeline.words, plannedWords(scenes, planned.planned.scenes));
  assert.equal(preview.input.timeline.words.map((word) => word.text).join(' '), 'Why does ice float? It takes up more space.');
});

test('planned words stay inside their scene and follow each other', () => {
  const words = plannedWords(scenes, planned.planned.scenes);
  assert.ok(words.slice(0, 4).every((word) => word.start >= 0 && word.end <= 15));
  assert.ok(words.slice(4).every((word) => word.start >= 15 && word.end <= 30));
  words.slice(1).forEach((word, i) => assert.ok(word.start >= words[i]!.end - 1e-9));
});

test('what cannot be shown is explained, not thrown', () => {
  assert.deepEqual(build({ ...planned, problem: 'The voiceover runs 12.0 seconds.' }), {
    mode: 'problem', input: null, problem: 'The voiceover runs 12.0 seconds.',
  });
  const short = build({ ...planned, planned: { durationSec: 12, scenes: planned.planned.scenes } });
  assert.ok(short.mode === 'problem');
  assert.match(short.problem, /12\.0 seconds/);
  const address = build(planned, { title: 'https://evil.example/x.png' });
  assert.ok(address.mode === 'problem');
  assert.match(address.problem, /web address/);
});

test('a file name that could leave the topic folder is refused', () => {
  for (const filename of ['../secret.wav', 'a/b.wav', 'a\\b.wav', '..']) {
    assert.throws(() => build({ ...narrated, voiceover: { versionId: 1, filename, leadTrimSec: 0 } }), /file name/);
  }
});

test('names are encoded, so one cannot add a query', () => {
  const preview = build({ ...narrated, voiceover: { versionId: 1, filename: 'take?x=1.wav', leadTrimSec: 0 } });
  assert.equal(preview.mode, 'problem');
});

test('the Player receives only local board images in narration order and defers to a selected film', () => {
  const board = scenes.map((s, i) => ({
    ...s, camera: 'still' as const, panel: { id: String(i).repeat(64), model: 'upload', elapsedMs: 0 },
  }));
  for (const response of [planned, narrated]) {
    const preview = build(response, { scenes: board });
    assert.ok(preview.input, 'missing preview');
    assert.deepEqual(preview.input.scenes.map(s => s.panelUrl),
      board.map(s => '/api/media/download/013/panel-' + s.panel.id + '.jpg'));
    assert.equal(preview.input.scenes[0]?.camera, 'still');
  }
  const movie = build({ ...narrated, picture: { ...film, sync: { inSync: true, reason: null } } }, { scenes: board });
  assert.ok(movie.input?.picture);
  assert.ok(movie.input.scenes.every(s => !s.panelUrl));
});
