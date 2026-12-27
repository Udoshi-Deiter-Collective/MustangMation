import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { StoryboardScene } from '../src/types/pipeline';
import { resolveArtifactFilePath } from './storage';

/** Check the actual pictures before approval and before buying any voice or film. */
export async function panelProblem(
  topicCode: string,
  scenes: StoryboardScene[],
  dataDir?: string,
): Promise<string | null> {
  if (!scenes.some((scene) => scene.pictorial || scene.panel)) return null;
  if (scenes.length < 6 || scenes.length > 8) return 'A storyboard needs six to eight panels.';
  for (const [index, scene] of scenes.entries()) {
    if (scene.sceneNumber !== index + 1) return 'Renumber the panels in story order.';
    const id = scene.panel?.id;
    if (!id || !/^[0-9a-f]{64}$/.test(id)) return 'Illustrate panel ' + (index + 1) + ' before approval.';
    const file = resolveArtifactFilePath(topicCode, 'panel-' + id + '.jpg', dataDir);
    const bytes = await readFile(file).catch(() => null);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== id) {
      return 'Panel ' + (index + 1) + ' is missing or changed. Replace its image and approve the board again.';
    }
  }
  return null;
}
