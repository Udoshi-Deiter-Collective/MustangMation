import type { StoryboardScene } from '../types/pipeline';

/** Repartition legacy narration without changing its words or the total duration. */
export function convertStoryboard(scenes: StoryboardScene[], count: number): StoryboardScene[] | null {
  if (![6, 7, 8].includes(count) || !scenes.length || scenes.some((s) => s.panel || s.locked || s.pictorial))
    return null;
  const draft = scenes.slice();
  while (draft.length > count) {
    // Merge the shortest adjacent pair. Keep the first shot's template.
    let index = 0;
    for (let i = 1; i < draft.length - 1; i++) {
      if (draft[i + 1]!.endSec - draft[i]!.startSec < draft[index + 1]!.endSec - draft[index]!.startSec) index = i;
    }
    const a = draft[index]!,
      b = draft[index + 1]!;
    draft.splice(index, 2, {
      ...a,
      endSec: b.endSec,
      voiceover: a.voiceover + ' ' + b.voiceover,
      visualAction: a.visualAction + ' ' + b.visualAction,
    });
  }
  while (draft.length < count) {
    const longest = draft
      .filter((s) => /\S\s+\S/.test(s.voiceover) && s.endSec - s.startSec >= 2)
      .sort((a, b) => b.endSec - b.startSec - (a.endSec - a.startSec))[0];
    if (!longest) return null;
    const middle = Math.round((longest.startSec + longest.endSec) / 2);
    const words = longest.voiceover.trim().split(/\s+/);
    const split = Math.ceil(words.length / 2);
    draft.splice(
      draft.indexOf(longest),
      1,
      { ...longest, endSec: middle, voiceover: words.slice(0, split).join(' ') },
      { ...longest, startSec: middle, voiceover: words.slice(split).join(' ') },
    );
  }
  return draft.map((scene, i) => ({
    ...scene,
    sceneNumber: i + 1,
    pictorial: true,
    camera: i % 2 ? 'pull' : 'push',
  }));
}
