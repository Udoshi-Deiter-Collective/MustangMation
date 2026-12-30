import { estimatedWords } from '../../src/utils/captionPagerFixtures';
import { narrationTimeline, type NarrationTimeline } from '../../src/utils/narrationTimeline';
import type { StoryboardScene } from '../../src/types/pipeline';

type SceneText = Pick<StoryboardScene, 'voiceover' | 'kineticText' | 'visualTemplate' | 'highlightWords' | 'graphicLabels'>;

const SCENE_TEXT: SceneText[] = [
  {
    voiceover: 'One honeybee makes about one twelfth of a teaspoon of honey in her whole life.',
    kineticText: 'ONE BEE, ONE TINY DROP', visualTemplate: 'reveal-card', highlightWords: ['TINY'],
    graphicLabels: { label: 'ONE BEE, ONE LIFE', value: '1/12 TEASPOON', footer: 'OF HONEY' },
  },
  {
    voiceover: 'So a single jar takes a whole colony, working through every warm day of the summer.',
    kineticText: 'A JAR TAKES A COLONY', visualTemplate: 'stacked-comparison', highlightWords: ['COLONY'],
    graphicLabels: {
      label: 'ONE BEE', value: '100 FLOWERS', note: 'PER TRIP',
      compareLabel: 'ONE JAR', compareValue: '2,000,000 FLOWERS', compareNote: 'PER POUND OF HONEY',
    },
  },
  {
    voiceover: 'Together they fly roughly 55,000 miles, more than twice around the planet.',
    kineticText: 'TWICE AROUND THE PLANET', visualTemplate: 'growth-curve', highlightWords: ['TWICE', 'PLANET'],
    graphicLabels: { label: 'MILES FLOWN' },
  },
  {
    voiceover: 'Back home, a dance tells the others which way to fly and how far.',
    kineticText: 'WHICH WAY / HOW FAR', visualTemplate: 'split-comparison', highlightWords: ['FAR'],
    graphicLabels: { label: 'ANGLE', compareLabel: 'LENGTH' },
  },
  {
    voiceover: 'The longer the wiggle lasts, the farther away the flowers are.',
    kineticText: 'A LONGER WIGGLE MEANS A LONGER FLIGHT', visualTemplate: 'metric-callout', highlightWords: ['WIGGLE'],
  },
  {
    voiceover: 'Next time you open a jar, count the trips inside it.',
    kineticText: 'COUNT THE TRIPS', visualTemplate: 'four-parts', highlightWords: ['TRIPS'],
    graphicLabels: { value: '1 JAR', unit: '500 TRIPS', footer: 'EVERY SPOONFUL COUNTS' },
  },
];

export const FIXTURE_TITLE = 'How many bees does one jar of honey take?';

export const fixtureScenes: StoryboardScene[] = SCENE_TEXT.map((scene, i) => ({
  ...scene, sceneNumber: i + 1, startSec: i * 5, endSec: (i + 1) * 5, visualAction: 'A bee crosses the frame.',
  audioSfx: 'A soft hum.', hasFace: false, assetPrompt: 'Vertical illustration of a bee.',
}));

/** Rapid-format timeline of exactly 28.0 s: 27.7 s of estimated words plus the narration tail. */
export function fixtureTimeline(scenes: readonly StoryboardScene[] = fixtureScenes): NarrationTimeline {
  const words = estimatedWords(scenes.map((scene) => scene.voiceover).join(' '), 27.7);
  const timeline = narrationTimeline(scenes, words, 'rapid-30s', 'estimated');
  if ('problem' in timeline) throw new Error(timeline.problem);
  return timeline;
}
