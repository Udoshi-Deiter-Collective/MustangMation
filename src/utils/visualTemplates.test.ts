import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import { cleanGraphicLabels, parseGraphicLabels, resolveSceneTemplate } from '../data/visualTemplates';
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

const SAMPLE_ONLY_TEXT = ['CARD NETWORK', 'PAY-IN-FOUR', 'BNPL', '4× PAY', 'LATE', '$BILLIONS', 'ORDERS +20%', '0% APR', 'CHECKOUT'];

test('figure templates without topic labels fall back to a callout instead of drawing sample figures', () => {
  for (const sampleScene of SAMPLE_RUN_TOPIC_13.stage3!.scenes) {
    const scene = { ...sampleScene, kineticText: '72 ÷ 8% = 9 YEARS', graphicLabels: undefined };
    assert.equal(resolveSceneTemplate(scene), 'metric-callout', scene.visualTemplate);
    const text = drawnText(scene);
    for (const forbidden of SAMPLE_ONLY_TEXT) assert.ok(!text.includes(forbidden), `${scene.visualTemplate} drew "${forbidden}": ${text}`);
    assert.ok(text.includes('72 ÷ 8% = 9 YEARS'), `${scene.visualTemplate} should show the scene's own text`);
  }
});

test('figure templates draw the topic labels they are given', () => {
  const scene: StoryboardScene = {
    ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[1],
    kineticText: '0.1% VS 8%',
    graphicLabels: {
      label: 'SAVINGS 0.1%', value: '$1,000', note: '720 YEARS TO 2X',
      compareLabel: 'INDEX FUND 8%', compareValue: '$1,000', compareNote: '9 YEARS TO 2X',
    },
  };
  assert.equal(resolveSceneTemplate(scene), 'stacked-fee-comparison');
  const text = drawnText(scene);
  for (const expected of ['SAVINGS 0.1%', '720 YEARS TO 2X', 'INDEX FUND 8%', '9 YEARS TO 2X']) assert.ok(text.includes(expected), expected);
  assert.ok(!text.includes('BNPL') && !text.includes('CARD NETWORK'));
});

test('the Topic 013 sample keeps its original on-screen figures through labels', () => {
  const text = SAMPLE_RUN_TOPIC_13.stage3!.scenes.map((scene) => {
    assert.notEqual(resolveSceneTemplate(scene), 'metric-callout', `sample scene ${scene.sceneNumber} lost its template`);
    return drawnText(scene);
  }).join(' | ');
  for (const expected of ['0% APR', 'CARD NETWORK', 'BNPL: UP TO 6%', '$25', 'LATE', '4× PAY']) assert.ok(text.includes(expected), expected);
});

test('graphic labels accept short strings in known slots only', () => {
  assert.deepEqual(parseGraphicLabels({ value: ' $100 ', note: '' }), { value: '$100' });
  assert.deepEqual(parseGraphicLabels(undefined), {});
  assert.equal(parseGraphicLabels({ script: 'x' }), null);
  assert.equal(parseGraphicLabels({ value: 42 }), null);
  assert.equal(parseGraphicLabels({ value: 'x'.repeat(33) }), null);
  assert.equal(parseGraphicLabels(['value']), null);
});

test('model output keeps valid label slots when one slot is invalid', () => {
  assert.deepEqual(cleanGraphicLabels({ value: '$1K', note: 'x'.repeat(40), bogus: 'y', unit: 7 }), { value: '$1K' });
  assert.deepEqual(cleanGraphicLabels('labels'), {});
});

test('template IDs that name Object prototype members fall back instead of throwing', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    const scene = { ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[0], visualTemplate: id as StoryboardScene['visualTemplate'] };
    assert.equal(resolveSceneTemplate(scene), 'metric-callout');
    assert.doesNotThrow(() => drawnText(scene));
  }
});
