/** Refuses on-screen text the renderer cannot draw. Called before every paid step of a topic video, whoever asked for it. */
import type { ProductionRun } from '../../src/types/pipeline';
import { findUndrawableText } from '../../src/video/compositor';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import type { RenderEngine } from '../masterEncoder';
import { jobError } from './errors';

/** What to tell the editor, or null. The older engines draw with the host's own fonts, so they are not judged. */
export async function textProblem(sql: Sql, engine: RenderEngine, topicId: number, run: ProductionRun): Promise<string | null> {
  if (engine !== 'compositor') return null;
  const topic = (await readItem(sql, 'topic', topicId))?.value as { title?: unknown } | null | undefined;
  return findUndrawableText({ title: String(topic?.title ?? ''), scenes: run.stage3?.scenes ?? [] })?.message ?? null;
}

export async function assertDrawableText(sql: Sql, engine: RenderEngine, topicId: number, run: ProductionRun): Promise<void> {
  const problem = await textProblem(sql, engine, topicId, run);
  if (problem) throw jobError(422, 'VALIDATION', problem);
}
