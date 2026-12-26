import type { CaptionWord } from '../../src/types/media';
import type { StoryboardScene } from '../../src/types/pipeline';
import { NARRATION_TAIL_SEC, scriptTokens } from '../../src/utils/narrationTimeline';
import type { Sql } from '../db/pool';
import { activateVersion, completeVersion, reserveVersion } from '../provenance/artifacts';
import { sceneNarrationHashes } from '../provenance/revisions';

export interface TakeTiming {
  /** When each scene's first word is spoken. */
  starts: readonly number[];
  /** Length of the timeline the take gives. */
  totalSec: number;
}

/** Evenly spoken words, so the take's timeline has exactly these scene starts and this length. */
export function takeWords(scenes: readonly StoryboardScene[], { starts, totalSec }: TakeTiming): CaptionWord[] {
  return scenes.flatMap((scene, i) => {
    const tokens = scriptTokens(scene.voiceover);
    const step = ((starts[i + 1] ?? totalSec - NARRATION_TAIL_SEC) - starts[i]) / tokens.length;
    return tokens.map((text, k) => ({ text, start: starts[i] + k * step, end: starts[i] + (k + 1) * step }));
  });
}

/** Stores a take as the current voiceover, with the details a finished voiceover job leaves. No audio file is written. */
export async function saveVoiceoverTake(sql: Sql, topicCode: string, scenes: readonly StoryboardScene[], timing: TakeTiming): Promise<number> {
  const version = await reserveVersion(sql, {
    topicCode, kind: 'voiceover', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null, provider: 'studio', model: null,
    createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(sql, version.id, {
    details: { words: takeWords(scenes, timing), timingSource: 'flite', leadTrimSec: 0, sceneNarration: sceneNarrationHashes(scenes) },
  });
  await activateVersion(sql, version.id);
  return version.id;
}
