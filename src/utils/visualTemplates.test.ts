import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import { cleanGraphicLabels, currentTemplateId, parseGraphicLabels, resolveSceneTemplate, templateSpec, VISUAL_TEMPLATES } from '../data/visualTemplates';
import type { StoryboardScene } from '../types/pipeline';
import { renderVideoFrame } from './canvasRenderer';

/** A 2D context stand-in that ignores drawing and records every string passed to fillText. */
function recordingContext() {
  const texts: string[] = [];
  const handler: ProxyHandler<object> = {
    get(_target, property) {
      if (property === 'fillText') return (text: string) => { texts.push(String(text)); };
      if (property === 'measureText') return (text: string) => ({ width: String(text).length * 10 });
      if (property === 'canvas') return { width: 1080, height: 1920 };
      if (property === Symbol.toPrimitive) return () => 0;
      return new Proxy(() => undefined, handler);
    },
    set: () => true,
    apply: () => new Proxy(() => undefined, handler),
  };
  return { context: new Proxy(() => undefined, handler) as unknown as CanvasRenderingContext2D, texts };
}

function drawnText(scene: StoryboardScene) {
  const { context, texts } = recordingContext();
  renderVideoFrame(context, { scenes: [scene], topicTitle: 'Test', timeSec: (scene.startSec + scene.endSec) / 2, overlay: 'none', includeBrandMark: false });
  return texts.join(' | ');
}

const SAMPLE_ONLY_TEXT = ['ICE FLOATS', 'WATER', 'ICE', '9% MORE SPACE', 'LESS DENSE', 'FLOATS'];

test('figure templates without topic labels fall back to a callout instead of drawing sample figures', () => {
  for (const sampleScene of SAMPLE_RUN_TOPIC_13.stage3!.scenes) {
    const scene = { ...sampleScene, kineticText: '24 HOURS = 1 DAY', graphicLabels: undefined };
    assert.equal(resolveSceneTemplate(scene), 'metric-callout', scene.visualTemplate);
    const text = drawnText(scene);
    for (const forbidden of SAMPLE_ONLY_TEXT) assert.ok(!text.includes(forbidden), `${scene.visualTemplate} drew "${forbidden}": ${text}`);
    assert.ok(text.includes('24 HOURS = 1 DAY'), `${scene.visualTemplate} should show the scene's own text`);
  }
});

test('figure templates draw the topic labels they are given', () => {
  const scene: StoryboardScene = {
    ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[1],
    kineticText: 'MOON VS EARTH',
    graphicLabels: {
      label: 'MOON', value: '1 CYCLE', note: 'ONE ORBIT',
      compareLabel: 'EARTH', compareValue: '1 CYCLE', compareNote: 'ONE SPIN',
    },
  };
  assert.equal(resolveSceneTemplate(scene), 'stacked-comparison');
  const text = drawnText(scene);
  for (const expected of ['MOON', 'ONE ORBIT', 'EARTH', 'ONE SPIN']) assert.ok(text.includes(expected), expected);
  assert.ok(!text.includes('ICE') && !text.includes('WATER'));
});

test('the Topic 013 sample keeps its original on-screen figures through labels', () => {
  const text = SAMPLE_RUN_TOPIC_13.stage3!.scenes.map((scene) => {
    assert.notEqual(resolveSceneTemplate(scene), 'metric-callout', `sample scene ${scene.sceneNumber} lost its template`);
    return drawnText(scene);
  }).join(' | ');
  for (const expected of SAMPLE_ONLY_TEXT) assert.ok(text.includes(expected), expected);
});

test('graphic labels accept short strings in known slots only', () => {
  assert.deepEqual(parseGraphicLabels({ value: ' 100 mL ', note: '' }), { value: '100 mL' });
  assert.deepEqual(parseGraphicLabels(undefined), {});
  assert.equal(parseGraphicLabels({ script: 'x' }), null);
  assert.equal(parseGraphicLabels({ value: 42 }), null);
  assert.equal(parseGraphicLabels({ value: 'x'.repeat(33) }), null);
  assert.equal(parseGraphicLabels(['value']), null);
});

test('model output keeps valid label slots when one slot is invalid', () => {
  assert.deepEqual(cleanGraphicLabels({ value: '1 km', note: 'x'.repeat(40), bogus: 'y', unit: 7 }), { value: '1 km' });
  assert.deepEqual(cleanGraphicLabels('labels'), {});
});

test('template IDs that name Object prototype members fall back instead of throwing', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    const scene = { ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[0], visualTemplate: id as StoryboardScene['visualTemplate'] };
    assert.equal(resolveSceneTemplate(scene), 'metric-callout');
    assert.doesNotThrow(() => drawnText(scene));
  }
});

test('storyboards saved with a retired template name still draw their graphic', () => {
  const renamed = {
    'checkout-vault': 'reveal-card',
    'stacked-fee-comparison': 'stacked-comparison',
    'price-tag-slice': 'four-parts',
    'calendar-late-fee': 'calendar-highlight',
    'checkout-loop': 'replay-loop',
    'compound-curve': 'growth-curve',
  };
  const graphicLabels = {
    label: 'A', value: 'B', note: 'C', compareLabel: 'D', compareValue: 'E', compareNote: 'F', unit: 'G', footer: 'H',
  };
  for (const [retired, current] of Object.entries(renamed)) {
    const base = { ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[0], graphicLabels };
    const saved = { ...base, visualTemplate: retired as StoryboardScene['visualTemplate'] };
    assert.equal(currentTemplateId(retired), current);
    assert.equal(resolveSceneTemplate(saved), current);
    assert.equal(templateSpec(retired), VISUAL_TEMPLATES[current as StoryboardScene['visualTemplate']]);
    assert.equal(drawnText(saved), drawnText({ ...base, visualTemplate: current as StoryboardScene['visualTemplate'] }));
    assert.equal(saved.visualTemplate, retired, 'the saved scene is not rewritten');
  }
});
