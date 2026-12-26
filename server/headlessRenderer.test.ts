import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import type { CaptionWord } from '../src/types/media';
import type { StoryboardScene } from '../src/types/pipeline';
import { narrationTimeline, scriptTokens, type NarrationTimeline } from '../src/utils/narrationTimeline';
import { renderHeadlessMaster, validateStoryboard } from './headlessRenderer';
import { canvasEncoder, encoderFor, setRemotionEncoderLoader, type PictureEncodeInput, type PictureEncodeResult } from './masterEncoder';

test('headless render rejects draft and wrong-duration storyboards before starting FFmpeg', async () => {
  const options = {
    topicCode: '013',
    title: 'Why Ice Floats',
    format: 'crosspost-65s' as const,
    voiceoverPath: null,
  };
  const approved = SAMPLE_RUN_TOPIC_13.stage3!;
  await assert.rejects(
    renderHeadlessMaster({ ...options, storyboard: { ...approved, verificationStatus: 'draft' } }),
    { statusCode: 400, message: /Approve a storyboard/ },
  );
  await assert.rejects(
    renderHeadlessMaster({ ...options, storyboard: approved }),
    { statusCode: 400, message: /requires 62–68s/ },
  );
});

const TAKE_SCENES: StoryboardScene[] = SAMPLE_RUN_TOPIC_13.stage3!.scenes;
/** Evenly spoken words ending at `lastEndSec`, as a take's lead-trimmed timings. */
function evenWords(scenes: readonly StoryboardScene[], lastEndSec: number): CaptionWord[] {
  const tokens = scenes.flatMap((scene) => scriptTokens(scene.voiceover));
  const step = lastEndSec / tokens.length;
  return tokens.map((text, i) => ({ text, start: i * step, end: (i + 1) * step }));
}
function timelineOf(lastEndSec: number): NarrationTimeline {
  const timeline = narrationTimeline(TAKE_SCENES, evenWords(TAKE_SCENES, lastEndSec), 'rapid-30s', 'flite');
  assert.ok(!('problem' in timeline), JSON.stringify(timeline));
  return timeline;
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

test('with a timeline the storyboard is judged by the narration length and gets its scene times', () => {
  const planned = SAMPLE_RUN_TOPIC_13.stage3!;
  const timeline = timelineOf(29.1);
  // Planned far outside the format window: only the narration has to fit it.
  const outside = deepFreeze({ ...planned, scenes: planned.scenes.map((s) => ({ ...s, startSec: s.startSec * 3, endSec: s.endSec * 3 })) });
  assert.throws(() => validateStoryboard(outside, 'rapid-30s'), { statusCode: 400, message: /requires 27–32s/ });

  const result = validateStoryboard(outside, 'rapid-30s', timeline);
  assert.equal(result.frameCount, Math.round(timeline.durationSec * 30));
  assert.equal(result.frameCount, 882);
  assert.deepEqual(result.scenes.map((s) => [s.startSec, s.endSec]), timeline.scenes.map((s) => [s.startSec, s.endSec]));
  assert.deepEqual(result.scenes.map((s) => s.voiceover), planned.scenes.map((s) => s.voiceover));

  // The same timeline does not fit the other format, and planned times still have to be well formed.
  assert.throws(() => validateStoryboard(planned, 'crosspost-65s', timeline), { statusCode: 400, message: /Narration duration is 29\.40s/ });
  const reversed = { ...planned, scenes: planned.scenes.map((s, i) => (i === 1 ? { ...s, endSec: s.startSec } : s)) };
  assert.throws(() => validateStoryboard(reversed, 'rapid-30s', timeline), { statusCode: 400, message: /invalid scene timing/ });
});

test('without a timeline the storyboard scenes are returned as they are', () => {
  const planned = SAMPLE_RUN_TOPIC_13.stage3!;
  const result = validateStoryboard(planned, 'rapid-30s');
  assert.equal(result.scenes, planned.scenes);
  assert.equal(result.frameCount, Math.round(Math.max(...planned.scenes.map((s) => s.endSec)) * 30));
});

test('a timeline without a saved take is refused before any work', async () => {
  await assert.rejects(renderHeadlessMaster({
    topicCode: '013', title: 'T', format: 'rapid-30s', storyboard: SAMPLE_RUN_TOPIC_13.stage3!, voiceoverPath: null, timeline: timelineOf(29.1),
  }), { statusCode: 400, message: /Generate a voiceover/ });
});

const NOT_AVAILABLE = { statusCode: 503, safeMessage: true, message: 'The Remotion renderer is not available in this build. Set RENDER_ENGINE=canvas.' };
const NEEDS_TAKE = {
  statusCode: 400, safeMessage: true,
  message: 'The Remotion renderer needs a voiceover take with word timings. Generate the voiceover, or set RENDER_ENGINE=canvas.',
};
const encodeInput = (timeline: NarrationTimeline | null): PictureEncodeInput => ({
  scenes: TAKE_SCENES, timeline, title: 'T', format: 'rapid-30s', frameCount: 882, captionWords: undefined, includeBrandMark: false,
  audioPath: '/none.wav', videoPath: null, workDir: '/none', timeoutMs: 1000,
});

test('the Remotion engine never falls back to canvas', async () => {
  assert.equal(encoderFor('canvas'), canvasEncoder);
  const timeline = timelineOf(29.1);
  const encoded: PictureEncodeResult = { masterPath: '/none/master.mp4', layout: [], fonts: { loaded: [], missing: [] }, captionLayout: { captions: [] } };
  setRemotionEncoderLoader(null);
  await assert.rejects(encoderFor('remotion')(encodeInput(timeline)), NOT_AVAILABLE);
  let loads = 0;
  setRemotionEncoderLoader(async () => { loads += 1; return async () => encoded; });
  try {
    await assert.rejects(encoderFor('remotion')(encodeInput(null)), NEEDS_TAKE);
    assert.equal(loads, 0);
    assert.equal(await encoderFor('remotion')(encodeInput(timeline)), encoded);
    setRemotionEncoderLoader(async () => { throw new Error('bundle missing'); });
    await assert.rejects(encoderFor('remotion')(encodeInput(timeline)), { message: 'bundle missing' });
  } finally {
    setRemotionEncoderLoader(null);
  }
});

test('a Remotion render that cannot be encoded is refused before narration is made or bought', async () => {
  const steps: string[] = [];
  const render = () => renderHeadlessMaster({
    topicCode: '013', title: 'T', format: 'rapid-30s', storyboard: SAMPLE_RUN_TOPIC_13.stage3!, voiceoverPath: null, engine: 'remotion',
    routing: { voiceover: 'gemini', captions: 'deepgram' }, onStep: (step) => { steps.push(step); },
  });
  await assert.rejects(render(), NOT_AVAILABLE);
  setRemotionEncoderLoader(async () => canvasEncoder);
  try {
    await assert.rejects(render(), NEEDS_TAKE);
  } finally {
    setRemotionEncoderLoader(null);
  }
  assert.deepEqual(steps, []);
});
