/** The compositor must put the same words at the same size in the same place as Remotion does. Goes away with Remotion. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { difference, drawBoth, PARITY_CASES } from './compositorParity';

/** Edge smoothing and the comic lettering differ slightly; a line of text out of place costs far more than this. */
const MOST_CHANGED = 0.012;

for (const parity of PARITY_CASES) {
  test(`same picture as Remotion: ${parity.name}`, { timeout: 280_000 }, async () => {
    const { remotion, compositor, stills } = await drawBoth(parity);
    const lines = (layout: typeof remotion) => [...layout.captions.flatMap((page) => page.lines), ...layout.stats, ...layout.texts];
    assert.deepEqual(lines(compositor).map(({ text, fontSize }) => [text, fontSize]), lines(remotion).map(({ text, fontSize }) => [text, fontSize]));
    const boxes = (layout: typeof remotion) => [...lines(layout), ...layout.panels].map(({ box }) => box);
    const theirs = boxes(remotion);
    boxes(compositor).forEach((box, i) => {
      for (const side of ['x', 'y', 'w', 'h'] as const) assert.ok(Math.abs(box[side] - theirs[i]![side]) < 0.5, `${side} of box ${i}: ${box[side]} and ${theirs[i]![side]}`);
    });
    for (const still of stills) {
      const { changed } = difference(still.remotion, still.compositor);
      assert.ok(changed < MOST_CHANGED, `frame ${still.frame}: ${(changed * 100).toFixed(2)}% of the picture differs`);
    }
  });
}
