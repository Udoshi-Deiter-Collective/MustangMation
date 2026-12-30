/**
 * What "Generate video" will do for a topic and the most it can cost. Reading only: nothing is queued, stored or bought.
 */
import { z } from 'zod';
import type { ProductionRun } from '../../src/types/pipeline';
import { FORMAT_WINDOWS } from '../../src/utils/narrationTimeline';
import type { GenerateVideoPlan, GenerateVideoRequest, GenerateVideoSubmit } from '../../src/utils/generateVideo';
import {
  PRESENTER_MODEL_IDS, defaultVideoModel, videoRouteProvider, estimateVideoCostUsd, isPresenterModelId, isVideoModelId, presenterModels, presenterProblem,
  videoProblem, videoSeconds, type VideoModelId, type VideoProviderReadiness,
} from '../../src/utils/wholeVideo';
import { formatTopicCode } from '../../src/utils/taxonomy';
import type { ProductionRouting } from '../../src/types/admin';
import { getProductionSettings, videoProviderReadiness } from '../adminSettings';
import type { Sql } from '../db/pool';
import { readItem } from '../db/workspaceRepository';
import { isStoryboardApproved } from '../provenance/chain';
import { takeClock, videoContent, wholeVideo } from '../provenance/wholeVideo';
import { assertSafeTopicCode } from '../storage';
import { PANEL_MODEL, motionPlan, missingSeconds } from '../panelMotion';
import { panelProblem } from '../panelAssets';
import type { RenderEngine } from '../masterEncoder';
import { jobError } from './errors';
import { textProblem } from './textGuard';

const requestSchema = z.object({
  topicId: z.number().int().min(0),
  picture: z.enum(['illustrated', 'presenter', 'drawn']),
  model: z.custom<VideoModelId>(isVideoModelId).optional(),
  newPicture: z.boolean().optional(),
});
const submitSchema = requestSchema.extend({ maxUsd: z.number().min(0).max(1000).nullable() });

function parsed<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw jobError(400, 'VALIDATION', 'Choose a topic, a picture and a video model.');
  return result.data;
}
export const parseGenerateRequest = (raw: unknown): GenerateVideoRequest => parsed(requestSchema, raw);
export const parseGenerateSubmit = (raw: unknown): GenerateVideoSubmit => parsed(submitSchema, raw);

export interface PlanDeps {
  sql: Sql;
  dataDir?: string;
  renderEngine: RenderEngine;
  /** Test seams; production reads the Admin settings and the saved keys. */
  routing?: () => Pick<ProductionRouting, 'voiceover' | 'sceneClips'>;
  ready?: () => VideoProviderReadiness;
}

export interface PreparedPlan { plan: GenerateVideoPlan; topicCode: string; run: ProductionRun }

export async function planGenerateVideo(deps: PlanDeps, request: GenerateVideoRequest): Promise<PreparedPlan> {
  const { sql } = deps;
  const { topicId, picture } = request;
  const run = (await readItem(sql, 'run', topicId))?.value as ProductionRun | null | undefined;
  if (!run?.stage3?.scenes?.length) throw jobError(400, 'VALIDATION', 'Generate a storyboard first.');
  const topicCode = assertSafeTopicCode(formatTopicCode(topicId));
  const routing = (deps.routing ?? (() => getProductionSettings().routing))();
  const ready = (deps.ready ?? videoProviderReadiness)();

  const clock = await takeClock(sql, topicCode, run);
  const reuseTake = clock.timeline !== null;
  // A take that is current but cannot time this video (too long, for example) would only be made the same way again.
  const takeProblem = clock.problem && clock.changedScenes.length === 0 ? clock.problem : null;
  const totalSec = clock.timeline?.durationSec ?? FORMAT_WINDOWS[run.format].maxSec;
  const voiceover = { action: reuseTake ? 'reuse' as const : 'new' as const, provider: routing.voiceover };
  const base = { picture, voiceover, exact: reuseTake };
  const approval = await textProblem(sql, deps.renderEngine, topicId, run)
    ?? ((await isStoryboardApproved(sql, topicId, run)) ? await panelProblem(topicCode, run.stage3.scenes, deps.dataDir) : 'Approve the storyboard to generate its video.');

  if (picture === 'drawn') {
    const plan: GenerateVideoPlan = { ...base, film: { action: 'none', model: null, seconds: null }, maxUsd: 0, problem: approval ?? takeProblem };
    return { plan, topicCode, run };
  }

  const film = await wholeVideo(sql, topicCode, run, clock);
  const filmKind = film.selected?.details.pictureKind === 'presenter' ? 'presenter' : 'illustrated';
  const animate = picture==='illustrated' && run.stage3.scenes.some(s=>s.panel);
  const usable = (!animate || film.selected?.details.panelAnimation===true) && !request.newPicture && film.selected !== null && film.current && filmKind === picture;
  const content = { ...(await videoContent(sql, run, clock.timeline)), totalSec };

  let model: VideoModelId;
  let problem: string | null;
  let seconds: number | null;
  if (picture === 'presenter') {
    const presenter = isPresenterModelId(request.model) ? request.model : presenterModels(ready)[0] ?? PRESENTER_MODEL_IDS[0];
    model = presenter;
    seconds = totalSec;
    problem = presenterProblem(presenter, { narrationSec: totalSec, timingSource: clock.timeline?.source ?? 'estimated', hasImage: run.stage4?.presenterImage !== undefined }, ready);
  } else if(animate){
    model=PANEL_MODEL;
    const panels=motionPlan(run,content)!;
    seconds = reuseTake ? await missingSeconds(topicCode,panels,deps.dataDir) : Math.ceil(totalSec)+4*panels.length;
    problem = request.newPicture ? 'Edit the motion direction on the panel you want to regenerate.' : ready.fal ? null : 'Connect fal.ai for panel animation or choose Slideshow.';
  } else {
    model = request.model && !isPresenterModelId(request.model) ? request.model : defaultVideoModel(content, ready, videoRouteProvider(routing.sceneClips));
    seconds = videoSeconds(model, totalSec);
    problem = videoProblem(model, content, ready);
  }
  if (!routing.sceneClips.startsWith('one-pass')) problem ??= 'Choose "Full video in one pass" for video generation in Admin first.';

  // A new voiceover always needs a new lip sync; an illustrated film may still fit it.
  const action = !usable || (!reuseTake && picture === 'presenter') ? 'new' : reuseTake ? 'reuse' : 'reuse-if-fits';
  const plan: GenerateVideoPlan = {
    ...base,
    film: { action, model, seconds },
    maxUsd: action === 'reuse' ? 0 : seconds === null ? null : estimateVideoCostUsd(model, seconds),
    problem: approval ?? takeProblem ?? (action === 'reuse' ? null : problem),
  };
  return { plan, topicCode, run };
}
