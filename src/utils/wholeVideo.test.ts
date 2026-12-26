import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryboardScene } from '../types/pipeline';
import { videoRouteProvider,
  MAX_SHOT_DRIFT_SEC, MAX_VIDEO_STRETCH, NO_ONE_PASS_MODEL, NO_VIDEO_PROVIDERS, PRESENTER_MODEL_IDS, PRESENTER_UPLOAD_NOTICE, VIDEO_MODELS, VIDEO_MODEL_IDS, VIDEO_PROVIDER_IDS, buildVideoPrompt, defaultVideoModel, estimateVideoCostUsd,
  filmSync,  isPresenterModelId, isVideoModelId, presenterModels, presenterProblem, promptOverrun, videoModelName, videoProblem as problemWith, videoSeconds, videoShots, type VideoContent, type VideoModelId, type VideoProviderId,
} from './wholeVideo';

const scene = (sceneNumber: number, startSec: number, endSec: number, visualAction = `Action ${sceneNumber}`): StoryboardScene => ({
  sceneNumber, startSec, endSec, visualAction, voiceover: `Line ${sceneNumber}`, kineticText: '', highlightWords: [],
  visualTemplate: 'metric-callout', hasFace: false, assetPrompt: '', audioSfx: '',
} as unknown as StoryboardScene);
const only = (...ids: VideoProviderId[]) => ({ ...NO_VIDEO_PROVIDERS, ...Object.fromEntries(ids.map((id) => [id, true])) });
const videoProblem = (model: VideoModelId, c: VideoContent, ready = only('runway')) => problemWith(model, c, ready);
const film = (total: number, action = 'A ball rolls.') => [scene(1, 0, total / 2, action), scene(2, total / 2, total, action)];
const content = (scenes: StoryboardScene[], over: Partial<{ style: string; characters: string }> = {}) => ({ style: 'Ink wash.', characters: '', ...videoShots(scenes), ...over });

test('a video is requested in whole seconds, and stretched only within the limit', () => {
  assert.equal(videoSeconds('muse_video_2', 30), 30);
  assert.equal(videoSeconds('muse_video_2', 27.4), 28);
  assert.equal(videoSeconds('muse_video_2', 32), 30, 'slowed 7% to fill 32 s');
  assert.equal(videoSeconds('muse_video_2', 65), null);
  assert.equal(videoSeconds('happywan', 65), null);
  assert.equal(videoSeconds('pixverse_v7', 31.8), 32);
  assert.equal(videoSeconds('pixverse_v7', 65), 60);
  assert.equal(videoSeconds('pixverse_v7', 68), 60);
  assert.ok(68 / 60 <= MAX_VIDEO_STRETCH);
  assert.equal(videoSeconds('pixverse_v7', 0), null);
  assert.equal(videoSeconds('pixverse_v7', Number.NaN), null);
});

test('both formats have a model that makes them in one pass', () => {
  for (const total of [27, 30, 32]) assert.equal(defaultVideoModel(content(film(total)), only('runway')), 'muse_video_2');
  for (const total of [62, 65, 68]) assert.equal(defaultVideoModel(content(film(total)), only('runway')), 'pixverse_v7');
});

test('the default is a model of a connected provider, and one whose prompt limit fits', () => {
  const pick = (total: number, ...ids: VideoProviderId[]) => defaultVideoModel(content(film(total)), only(...ids));
  assert.equal(pick(30, 'omni'), 'google_omni');
  assert.equal(pick(30, 'higgsfield', 'openart'), 'higgsfield_muse_video_2');
  assert.equal(pick(65, 'fal', 'higgsfield'), 'fal_pixverse_v7');
  assert.equal(pick(65, 'openart'), 'openart_pixverse_v7');
  assert.equal(pick(30), 'muse_video_2', 'nothing connected: still shows a choice');
  const long = content(film(65, 'x'.repeat(1200)));
  assert.equal(defaultVideoModel(long, only('runway', 'fal')), 'fal_pixverse_v7', 'Runway takes only short prompts for PixVerse');
  assert.equal(defaultVideoModel(long, only('runway')), 'pixverse_v7');
});

test('every provider can film the short format, and is named when it is not connected', () => {
  for (const provider of VIDEO_PROVIDER_IDS) {
    const model = defaultVideoModel(content(film(30)), only(provider));
    assert.equal(VIDEO_MODELS[model].provider, provider);
    assert.equal(videoProblem(model, content(film(30)), only(provider)), null, model);
  }
  assert.match(videoProblem('fal_kling_4_5', content(film(30)))!, /^fal\.ai is not connected\./);
  assert.match(videoProblem('muse_video_2', content(film(30)), only())!, /^No video provider is connected yet\./);
  assert.match(videoProblem('google_omni', content(film(65)), only('omni'))!, /at most 30 seconds.*Use Presenter, or the drawn graphics\.$/);
  assert.equal(videoModelName('fal_pixverse_v7'), 'PixVerse V7 on fal.ai');
  assert.equal(videoModelName('google_omni'), 'Google Omni 1.2');
});

test('cost follows the published per-second price, rounded up to a whole cent', () => {
  assert.equal(estimateVideoCostUsd('muse_video_2', 30), 2.4);
  assert.equal(estimateVideoCostUsd('happywan', 30), 6);
  assert.equal(estimateVideoCostUsd('pixverse_v7', 60), 8.53);
  assert.equal(estimateVideoCostUsd('google_omni', 30), 2.09);
  assert.equal(estimateVideoCostUsd('fal_seedance_2_6', 30), 15.17);
  assert.equal(estimateVideoCostUsd('openart_muse_video_2', 30), null, 'OpenArt charges plan credits');
});

test('shots cover the whole film, including gaps between scenes', () => {
  const { shots, totalSec } = videoShots([scene(2, 6, 10), scene(1, 0.5, 4)]);
  assert.equal(totalSec, 10);
  assert.deepEqual(shots.map((s) => [s.sceneNumber, s.fromSec, s.toSec]), [[1, 0, 6], [2, 6, 10]]);
});

test('the prompt is one film with a timed shot list, on the clock of the video that is made', () => {
  const scenes = [scene(1, 0, 13, 'Marcus lifts a brass gyroscope.'), scene(2, 13, 65, 'The same gyroscope spins on a "desk".')];
  const prompt = buildVideoPrompt(content(scenes, { characters: 'Marcus, 24, green hoodie.' }), 60);
  assert.match(prompt, /60-second vertical 9:16 film in 2 shots/);
  assert.ok(prompt.includes('Ink wash.'));
  assert.ok(prompt.includes('Marcus, 24, green hoodie.'));
  assert.match(prompt, /Anyone else looks clearly different/);
  assert.ok(prompt.includes('[0-12s] Marcus lifts a brass gyroscope.'), prompt);
  assert.ok(prompt.includes('[12-60s] The same gyroscope'), prompt);
  assert.match(prompt, /identical every time/);
  assert.match(prompt, /No text/);
  assert.ok(!prompt.includes('Line 1'), 'narration is added in Stage 4, so it is not sent');
});

test('colour codes and reference tags never reach the model', () => {
  const prompt = buildVideoPrompt(content([scene(1, 0, 30, 'A Mint Green (#00F5A0) arrow @hero rises.')]), 30);
  assert.ok(prompt.includes('A mint green arrow hero rises.'), prompt);
  assert.ok(!/[#@]/.test(prompt));
});

test('a prompt over the model limit is measured the way the model counts it', () => {
  const long = content(film(65, 'x'.repeat(1200)));
  assert.ok(promptOverrun('pixverse_v7', buildVideoPrompt(long, 60)) > 0);
  assert.equal(promptOverrun('muse_video_2', buildVideoPrompt(long, 30)), 0);
  assert.equal(promptOverrun('pixverse_v7', 'é'.repeat(1025)), 2, 'PixVerse counts UTF-8 bytes');
  assert.equal(promptOverrun('pixverse_v7', 'é'.repeat(1024)), 0);
});

test('problems are named before anything is paid for', () => {
  assert.equal(videoProblem('muse_video_2', content(film(30))), null);
  assert.equal(videoProblem('pixverse_v7', content(film(65))), null);
  assert.match(videoProblem('muse_video_2', content(film(65)))!, /Muse Video 2 makes at most 30 seconds.*65/);
  assert.match(videoProblem('pixverse_v7', content(film(65, 'x'.repeat(1200))))!, /about \d+ characters too long for PixVerse V7 on Runway\. Shorten the visual actions\.$/);
  assert.match(videoProblem('pixverse_v7', content(film(30, 'x'.repeat(1200))))!, /or choose Muse Video 2 on Runway\.$/);
  assert.match(videoProblem('muse_video_2', content([scene(1, 0, 15), scene(2, 15, 30, '  ')]))!, /Describe the visual action for scene 2/);
  assert.match(videoProblem('muse_video_2', content([]))!, /no scenes/);
});

test('model ids are checked against the list', () => {
  assert.deepEqual([...VIDEO_MODEL_IDS, ...PRESENTER_MODEL_IDS].sort(), Object.keys(VIDEO_MODELS).sort());
  assert.equal(isVideoModelId('muse_video_2'), true);
  for (const bad of ['toString', 'gen4.5', '', null, 5]) assert.equal(isVideoModelId(bad), false);
});

test('with a narration timeline the shots and the length come from the take, not the storyboard', () => {
  const scenes = [scene(1, 0, 10), scene(2, 10, 20), scene(3, 20, 30)];
  const timeline = {
    durationSec: 64.5,
    scenes: [{ sceneNumber: 1, startSec: 0.2, endSec: 21 }, { sceneNumber: 2, startSec: 21, endSec: 40.25 }, { sceneNumber: 3, startSec: 40.25, endSec: 64.5 }],
  };
  const timed = videoShots(scenes, timeline);
  assert.equal(timed.totalSec, 64.5);
  assert.deepEqual(timed.shots, [
    { sceneNumber: 1, fromSec: 0, toSec: 21, action: 'Action 1' },
    { sceneNumber: 2, fromSec: 21, toSec: 40.25, action: 'Action 2' },
    { sceneNumber: 3, fromSec: 40.25, toSec: 64.5, action: 'Action 3' },
  ]);
  assert.deepEqual(scenes.map((s) => [s.startSec, s.endSec]), [[0, 10], [10, 20], [20, 30]], 'the storyboard is not rewritten');
  assert.equal(videoShots(scenes).totalSec, 30);
});

const timing = (total: number, cut: number, numbers = [1, 2]) => ({
  totalSec: total,
  shots: [{ sceneNumber: numbers[0], fromSec: 0, toSec: cut, action: 'a' }, { sceneNumber: numbers[1], fromSec: cut, toSec: total, action: 'b' }],
});

test('a film stays in sync up to 1.5 s of drift at every shot boundary, in either direction', () => {
  assert.equal(MAX_SHOT_DRIFT_SEC, 1.5);
  const made = timing(65, 30);
  for (const drift of [0, 0.8, 1.4, 1.5, -1.4, -1.5]) assert.deepEqual(filmSync(made, timing(65, 30 + drift), 60), { inSync: true }, String(drift));
  for (const drift of [1.6, 2.5, -1.6]) {
    const sync = filmSync(made, timing(65, 30 + drift), 60);
    assert.equal(sync.inSync, false, String(drift));
    assert.ok(!sync.inSync && sync.reason.includes(`${Math.abs(drift)} seconds`), JSON.stringify(sync));
  }
  assert.equal(filmSync(made, timing(66.6, 30), 60).inSync, true, 'the end always lands right, because the film is stretched to it');
});

test('drift is measured where the shots land once the film is stretched to the new length', () => {
  const at = (totalSec: number, ...cuts: number[]) => ({
    totalSec,
    shots: [0, ...cuts].map((fromSec, i) => ({ sceneNumber: i + 1, fromSec, toSec: cuts[i] ?? totalSec, action: '' })),
  });
  // The same reading, 8% slower throughout: every cut moves by up to 4 s, but stretching moves the film's cuts with it.
  assert.deepEqual(filmSync(at(60, 25, 50), at(64.8, 27, 54), 60), { inSync: true });
  // The cut kept its time while the video grew by 6 s, so the stretched film cuts 5 s late.
  const late = filmSync(at(60, 50), at(66, 50), 60);
  assert.ok(!late.inSync && late.reason.includes('5 seconds'), JSON.stringify(late));
});

test('a film stays in sync while it needs at most the 1.15x stretch, longer or shorter', () => {
  const now = timing(57, 30);
  assert.equal(filmSync(now, now, 57 / 1.14).inSync, true);
  assert.equal(filmSync(now, now, 57 * 1.14).inSync, true);
  for (const filmSec of [57 / 1.16, 57 * 1.16]) {
    const sync = filmSync(now, now, filmSec);
    assert.ok(!sync.inSync && /57(\.0)? seconds/.test(sync.reason), JSON.stringify(sync));
  }
  for (const filmSec of [0, Number.NaN]) assert.equal(filmSync(now, now, filmSec).inSync, false);
});

test('other scenes, or another order, are never in sync', () => {
  const made = timing(65, 30);
  assert.equal(filmSync(made, timing(65, 30, [2, 1]), 60).inSync, false);
  assert.equal(filmSync(made, { ...made, shots: made.shots.slice(0, 1) }, 60).inSync, false);
});

test('Google Omni is chosen only when nothing else connected can film the storyboard', () => {
  const pick = (total: number, ...ids: VideoProviderId[]) => defaultVideoModel(content(film(total)), only(...ids));
  assert.equal(pick(30, 'omni', 'openart'), 'openart_muse_video_2');
  assert.equal(pick(30, 'omni', 'higgsfield'), 'higgsfield_muse_video_2');
  assert.equal(pick(65, 'omni', 'fal'), 'fal_pixverse_v7');
  assert.equal(pick(65, 'omni', 'higgsfield'), 'higgsfield_muse_video_2', 'nothing fits, and Omni is still not the default');
  assert.equal(pick(30, 'omni'), 'google_omni');
  // The suggestion in a refusal follows the same rule.
  assert.match(videoProblem('happywan', content(film(30, 'x'.repeat(13_000))), only('runway', 'omni', 'openart'))!, /or choose Muse Video 2 on Runway\.$/);
  assert.match(VIDEO_MODELS.google_omni.note, /^Continues its own film in steps:/);
});

test('PixVerse V7 on fal films a 65 s master in one pass; 45 s models refuse and name the alternatives', () => {
  const long: VideoContent = { style: 'Ink wash.', characters: '', ...videoShots(film(30), {
    durationSec: 65, scenes: [{ sceneNumber: 1, startSec: 0, endSec: 33 }, { sceneNumber: 2, startSec: 33, endSec: 65 }],
  }) };
  assert.equal(defaultVideoModel(long, only('fal')), 'fal_pixverse_v7');
  const seconds = videoSeconds('fal_pixverse_v7', 65)!;
  assert.ok(Number.isInteger(seconds) && seconds <= 60 && 65 / seconds <= MAX_VIDEO_STRETCH);
  assert.equal(videoProblem('fal_pixverse_v7', long, only('fal')), null);
  assert.match(VIDEO_MODELS.fal_pixverse_v7.note, /62 to 68 second masters in one pass/);

  assert.equal(NO_ONE_PASS_MODEL, 'No connected model films this length in one pass, and clips are never joined. Use Presenter, or the drawn graphics.');
  for (const model of ['higgsfield_muse_video_2', 'higgsfield_happywan', 'higgsfield_kling_4_5'] as const) {
    assert.ok(videoProblem(model, long, only('higgsfield'))!.endsWith(NO_ONE_PASS_MODEL), model);
  }
});

test('a model that covers the length is named even when its prompt limit still has to be met', () => {
  const problem = videoProblem('muse_video_2', content(film(65, 'x'.repeat(1200))))!;
  assert.match(problem, /Choose PixVerse V7 on Runway instead\.$/);
});

test('presenter models are listed apart and never offered for an illustrated video', () => {
  assert.deepEqual(PRESENTER_MODEL_IDS, ['fal_heygen_avatar_6_turbo', 'fal_omnihuman_v2']);
  assert.ok(VIDEO_MODEL_IDS.every((id) => VIDEO_MODELS[id].kind === 'illustrated'));
  assert.deepEqual(presenterModels(only('fal')), PRESENTER_MODEL_IDS);
  assert.deepEqual(presenterModels(only('runway', 'omni')), []);
  assert.equal(isPresenterModelId('fal_omnihuman_v2'), true);
  assert.equal(isPresenterModelId('fal_pixverse_v7'), false);
  assert.equal(isPresenterModelId('toString'), false);
  for (const total of [4, 30, 65, 68, 100, 200]) {
    const c = content(film(total));
    assert.equal(VIDEO_MODELS[defaultVideoModel(c, only('fal'))].kind, 'illustrated', `${total} s`);
    assert.doesNotMatch(videoProblem('fal_muse_video_2', c, only('fal')) ?? '', /HeyGen|OmniHuman/);
  }
  assert.equal(estimateVideoCostUsd('fal_heygen_avatar_6_turbo', 68), 3.4);
  assert.equal(estimateVideoCostUsd('fal_omnihuman_v2', 68), 7.14);
  assert.match(VIDEO_MODELS.fal_heygen_avatar_6_turbo.note, /unconfirmed/);
  assert.match(VIDEO_MODELS.fal_omnihuman_v2.note, /does not publish the size/);
  assert.match(PRESENTER_UPLOAD_NOTICE, /uploaded to fal\.ai.*expire within 24 hours.*anyone with the link/);
});

test('a presenter problem names what is missing', () => {
  const inputs = { narrationSec: 65, timingSource: 'provider', hasImage: true } as const;
  const ready = only('fal');
  assert.equal(presenterProblem('fal_heygen_avatar_6_turbo', inputs, ready), null);
  assert.match(presenterProblem('fal_heygen_avatar_6_turbo', inputs, only('runway'))!, /^fal\.ai is not connected/);
  assert.equal(presenterProblem('fal_heygen_avatar_6_turbo', { narrationSec: null, timingSource: null, hasImage: true }, ready), 'Generate the voiceover first: the presenter is lip-synced to it.');
  assert.equal(presenterProblem('fal_heygen_avatar_6_turbo', { ...inputs, hasImage: false }, ready), 'Upload a presenter image.');
  assert.match(presenterProblem('fal_heygen_avatar_6_turbo', { ...inputs, narrationSec: 3.5 }, ready)!, /4 to 120 seconds, and this narration is 3\.5 seconds\.$/);
  assert.match(presenterProblem('fal_heygen_avatar_6_turbo', { ...inputs, narrationSec: 121 }, ready)!, /Choose OmniHuman v2 on fal\.ai instead\.$/);
  assert.match(presenterProblem('fal_omnihuman_v2', { ...inputs, narrationSec: 301 }, ready)!, /301 seconds\.$/);
  for (const narrationSec of [4, 120]) assert.equal(presenterProblem('fal_heygen_avatar_6_turbo', { ...inputs, narrationSec }, ready), null);
});

test('the Admin provider comes first, and is ignored while it is not connected', () => {
  const content = { style: 'flat', characters: '', totalSec: 30, shots: [] };
  const both = { ...NO_VIDEO_PROVIDERS, runway: true, fal: true };
  assert.equal(defaultVideoModel(content, both), 'muse_video_2');
  assert.equal(defaultVideoModel(content, both, videoRouteProvider('one-pass-fal')), 'fal_muse_video_2');
  assert.equal(defaultVideoModel(content, { ...NO_VIDEO_PROVIDERS, runway: true }, 'fal'), 'muse_video_2');
  assert.equal(videoRouteProvider('one-pass'), null);
});
