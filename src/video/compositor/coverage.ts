/** Finds on-screen text the renderer's fonts cannot draw, before anything is paid for. Works in a browser and in Node. */
import type { StoryboardScene } from '../../types/pipeline';

/** Scripts in the bundled faces or in DejaVu Sans, which every host has. Digits, punctuation and symbols are not judged. */
const DRAWABLE = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Common}\p{Script=Inherited}]/u;

const SCRIPTS: readonly [name: string, letters: RegExp][] = [
  ['Japanese', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['Korean', /\p{Script=Hangul}/u],
  ['Chinese or Japanese', /[\p{Script=Han}\p{Script=Bopomofo}]/u],
  ['Thai', /\p{Script=Thai}/u],
  ['Hindi or another Devanagari language', /\p{Script=Devanagari}/u],
];

export interface UndrawableText { sceneNumber: number | null; script: string; message: string }

/** The first text that cannot be drawn, or null. `sceneNumber` is null for the title. */
export function findUndrawableText(input: {
  title: string;
  scenes: readonly Pick<StoryboardScene, 'sceneNumber' | 'voiceover' | 'kineticText' | 'comicEffect' | 'graphicLabels'>[];
}): UndrawableText | null {
  const texts: { sceneNumber: number | null; text: string }[] = [
    { sceneNumber: null, text: input.title },
    ...input.scenes.map((scene) => ({
      sceneNumber: scene.sceneNumber,
      // The narration is burned in as captions.
      text: [scene.voiceover, scene.kineticText, scene.comicEffect, ...Object.values(scene.graphicLabels ?? {})].filter(Boolean).join(' '),
    })),
  ];
  for (const { sceneNumber, text } of texts) {
    if (![...text].some((char) => /\p{L}/u.test(char) && !DRAWABLE.test(char))) continue;
    const script = SCRIPTS.find(([, letters]) => letters.test(text))?.[0] ?? 'this script';
    const where = sceneNumber === null ? 'The title' : `Scene ${sceneNumber}`;
    return {
      sceneNumber, script,
      message: `${where} has text in ${script}, which topic videos cannot show yet. Rewrite it in another script, or make a campaign video instead.`,
    };
  }
  return null;
}
