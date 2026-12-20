import type { CriticFlag, StoryboardScene } from '../types/pipeline';

export interface CriticFieldDiff {
  field: 'voiceover' | 'kineticText' | 'visualAction' | 'visualTemplate' | 'assetPrompt' | 'audioSfx';
  label: string;
  before: string;
  after: string;
}

export interface CriticSceneDiff {
  sceneNumber: number;
  startSec: number;
  endSec: number;
  changes: CriticFieldDiff[];
  flags: CriticFlag[];
}

const DIFF_FIELDS: Array<{ field: CriticFieldDiff['field']; label: string }> = [
  { field: 'voiceover', label: 'Voiceover' },
  { field: 'kineticText', label: 'Kinetic text' },
  { field: 'visualAction', label: 'Visual action' },
  { field: 'visualTemplate', label: 'Visual template' },
  { field: 'assetPrompt', label: 'Asset prompt' },
  { field: 'audioSfx', label: 'Audio / SFX' },
];

export function computeCriticSceneDiffs(
  originalScenes: StoryboardScene[],
  refinedScenes: StoryboardScene[],
  criticFlags: CriticFlag[],
): CriticSceneDiff[] {
  const originalByNum = new Map(originalScenes.map((s) => [s.sceneNumber, s]));
  const diffs: CriticSceneDiff[] = [];

  for (const refined of refinedScenes) {
    const orig = originalByNum.get(refined.sceneNumber);
    if (!orig) continue;
    const changes: CriticFieldDiff[] = [];
    for (const { field, label } of DIFF_FIELDS) {
      const before = String(orig[field] ?? '').trim();
      const after = String(refined[field] ?? '').trim();
      if (before !== after) {
        changes.push({ field, label, before, after });
      }
    }
    if (changes.length > 0) {
      diffs.push({
        sceneNumber: refined.sceneNumber,
        startSec: refined.startSec,
        endSec: refined.endSec,
        changes,
        flags: criticFlags.filter((f) => f.sceneNumber === refined.sceneNumber),
      });
    }
  }

  return diffs;
}
