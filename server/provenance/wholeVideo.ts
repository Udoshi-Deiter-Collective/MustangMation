/**
 * The one generated film a master can use as its picture, and whether it still shows what the storyboard says.
 *
 * Judged on the storyboard content it was made from, not on the prompt wording or the model, like scene clips. The
 * narration is not part of it: the voiceover is added in Stage 4, so rewording a line never costs a new video.
 */
import fs from 'node:fs';
import type { ProductionRun } from '../../src/types/pipeline';
import type { VideoTakeView } from '../../src/types/provenance';
import { videoShots, type VideoContent } from '../../src/utils/wholeVideo';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import { resolveArtifactFilePath } from '../storage';
import { activateVersion, getVersion, listVersions, toVersionView, type ArtifactVersionRecord } from './artifacts';
import { videoStylePrompt } from './clips';
import { sha256Canonical } from './revisions';

export async function videoContent(sql: Sql, run: ProductionRun): Promise<VideoContent> {
  return {
    style: (await videoStylePrompt(sql, run)).trim(),
    characters: (run.stage3?.characters ?? '').trim(),
    ...videoShots(run.stage3?.scenes ?? []),
  };
}

export function videoContentRevision(content: VideoContent): string {
  return sha256Canonical({ v: 'whole-video-1', ...content });
}

export interface WholeVideo {
  /** The selected take; null when no video has been generated. */
  selected: ArtifactVersionRecord | null;
  current: boolean;
  takes: VideoTakeView[];
}

export const NO_VIDEO: WholeVideo = { selected: null, current: false, takes: [] };

export async function wholeVideo(sql: Sql, topicCode: string, run: ProductionRun): Promise<WholeVideo> {
  const versions = (await listVersions(sql, topicCode, { kind: 'video' })).filter((v) => v.status === 'active' || v.status === 'superseded');
  if (versions.length === 0) return NO_VIDEO;
  const revision = videoContentRevision(await videoContent(sql, run));
  const selected = versions.find((v) => v.status === 'active') ?? null;
  return {
    selected,
    current: selected?.inputRevision === revision,
    takes: versions.map((v) => {
      const { downloadUrl, createdAt } = toVersionView(v);
      return {
        versionId: v.id, version: v.version, downloadUrl, model: v.model, createdAt,
        selected: v.id === selected?.id, state: v.inputRevision === revision ? 'current' : 'stale',
      };
    }),
  };
}

/** Makes an earlier take the one the finished video uses. Nothing is generated, so it is free. */
export async function selectVideoTake(sql: Sql, topicId: number, versionId: number, dataDir?: string): Promise<void> {
  const missing = Object.assign(new Error('That video does not exist.'), { statusCode: 404 });
  const topic = await readItem(sql, 'topic', topicId);
  const version = await getVersion(sql, versionId);
  if (!topic?.value || topic.deleted || !version || version.kind !== 'video') throw missing;
  if (version.topicCode !== (topic.value as { topicCode?: string }).topicCode) throw missing;
  if (version.status !== 'active' && version.status !== 'superseded') throw missing;
  if (!fs.existsSync(resolveArtifactFilePath(version.topicCode, version.filename, dataDir))) throw missing;
  await activateVersion(sql, version.id);
}
