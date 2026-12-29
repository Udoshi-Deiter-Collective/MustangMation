/**
 * Master render job handler (JOB-01/02/05/06, PROV-01/02; D-10, D-11, D-15, D-16).
 *
 * The engine lives in server/headlessRenderer.ts; this wraps it with a reserved artifact version (a render never
 * overwrites an earlier file), the revisions the master was built from, the stale-narration refusal, and cleanup.
 * Registered in server/jobs/handlers/index.ts by 04-15.
 */
import fs from 'node:fs';
import { draftPosts } from '../../../src/utils/platformCopy';
import { advertisingBrief } from '../../../src/campaign/direction';
import type { ProductionRouting } from '../../../src/types/admin';
import { JOB_STEPS } from '../../../src/types/jobs';
import type { MasterRenderResult } from '../../../src/types/media';
import type { ProductionRun } from '../../../src/types/pipeline';
import type { NarrationTimeline } from '../../../src/utils/narrationTimeline';
import { diffItem, fieldsOf } from '../../../src/utils/itemFields';
import { buildStage4FromStoryboard, recordMasterRender, showStudioEmblem } from '../../../src/utils/productionRun';
import { narrationStaleMessage } from '../../../src/utils/provenanceCopy';
import { getProductionSettings } from '../../adminSettings';
import { toStorageError } from '../../db/errors';
import type { Sql } from '../../db/pool';
import { applyWriteBatch, readItem, recordRenderArtifact } from '../../db/workspaceRepository';
import {
  carriedCaptionTimings, MAX_STORED_CAPTION_WORDS, providerBaselineReusable, renderCaptionBasis, takeReproducible,
} from '../../captionTimings';
import {
  approvedScenes, RENDER_INPUT_FIELDS, RUN_CHANGED_MESSAGE, renderHeadlessMaster, validateStoryboard, type HeadlessRenderResult,
} from '../../headlessRenderer';
import { findUndrawableText } from '../../../src/video/compositor';
import { assertEncoderReady, isNarrationEngine, type RenderEngine } from '../../masterEncoder';
import { timelineForTake } from '../../narrationClock';
import { adoptTopicIfNeeded } from '../../provenance/adoption';
import {
  activateVersion, activeVersion, cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, versionFilename,
  type ArtifactVersionRecord,
} from '../../provenance/artifacts';
import { currentMasterInputs, isStoryboardApproved, narrationCheck, usableVoiceover } from '../../provenance/chain';
import { visualsBlockedReason, visualsFor, type Visuals } from '../../provenance/visuals';
import { videoBlockedReason } from '../../provenance/wholeVideo';
import { jobFingerprint, masterBuild, masterInputRevision, runRevisions } from '../../provenance/revisions';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath, resolveConfinedPath } from '../../storage';
import type { JobConfig } from '../config';
import { jobError } from '../errors';
import type { JobRecord } from '../repository';
import type { JobContext, JobHandler, JobHandlerResult, JobPrincipal, JobSubmitInput, PreparedJob, RecoveryDecision } from '../types';
import { ttsJobFingerprint } from '../ttsFingerprint';

const APPROVE_MESSAGE = 'Approve a storyboard before rendering a master.';
/** Resolved caption pages of a one-minute video are far below this; anything larger is not kept on the version row. */
const MAX_CAPTION_LAYOUT_BYTES = 200 * 1024;
const WORK_DIR_PREFIX = '.render-';
const INPUTS_CHANGED = 'The storyboard, voiceover or render settings changed after this render was queued, so it was not rendered. Render again.';
const VOICE_ROUTES: ReadonlySet<string> = new Set(['studio', 'gemini', 'elevenlabs']);
const CAPTION_ROUTES: ReadonlySet<string> = new Set(['studio', 'deepgram', 'elevenlabs']);

type RenderRouting = Pick<ProductionRouting, 'voiceover' | 'captions'>;

export interface RenderPrepareOptions {
  /** A voiceover job queued ahead of this render: the master will use whatever that job produces. */
  afterVoiceover?: { fingerprint: string };
}

export type RenderHandler = Omit<JobHandler, 'prepare'> & {
  prepare(input: JobSubmitInput, principal: JobPrincipal, opts?: RenderPrepareOptions): Promise<PreparedJob>;
};

interface Loaded { topicCode: string; title: string; brief: string; run: ProductionRun; version: number }

async function loadRun(sql: Sql, topicId: number): Promise<Loaded> {
  const [topic, run] = await Promise.all([readItem(sql, 'topic', topicId), readItem(sql, 'run', topicId)]).catch((err: unknown) => {
    throw toStorageError(err);
  });
  if (!topic?.value || topic.deleted || !run?.value || run.deleted) {
    throw jobError(404, 'VALIDATION', 'No production run found for this topic.');
  }
  const t = topic.value as { topicCode: string; title: string; learningPearl?:string };
  return { topicCode: t.topicCode, title: t.title, brief: advertisingBrief(t), run: run.value as ProductionRun, version: run.version };
}

/** Removes `.render-*` directories a crashed render left behind. The serial key allows one render per topic, so none can be live. */
function removeStaleWorkDirs(topicCode: string, dataDir: string | undefined): void {
  const topicDir = getTopicRenderDir(assertSafeTopicCode(topicCode), dataDir);
  for (const entry of fs.readdirSync(topicDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(WORK_DIR_PREFIX)) continue;
    fs.rmSync(resolveConfinedPath(topicDir, entry.name), { force: true, recursive: true });
  }
}

/** The routing a render froze at submit; null for a job queued before routing was frozen (it uses today's routing). */
function frozenRouting(params: Record<string, unknown>): RenderRouting | null {
  const r = params.routing as { voiceover?: unknown; captions?: unknown } | null | undefined;
  if (!r || typeof r.voiceover !== 'string' || typeof r.captions !== 'string') return null;
  if (!VOICE_ROUTES.has(r.voiceover) || !CAPTION_ROUTES.has(r.captions)) return null;
  return { voiceover: r.voiceover, captions: r.captions } as RenderRouting;
}

/** What a render's fingerprint is built from. `pending` is the job fingerprint of a voiceover job queued ahead of it. */
function fingerprintInputsFor(loaded: Loaded, voiceover: ArtifactVersionRecord | null, routing: RenderRouting, pending: string | null, picture: Visuals, engine: RenderEngine) {
  const usesClips = picture.mode === 'clips';
  const voiceoverInput = usesClips
    ? { clips: true }
    : pending
    ? { pending }
    : voiceover
      ? { versionId: voiceover.id, fingerprint: voiceover.fingerprint ?? '' }
      : { local: { provider: routing.voiceover } };
  const inputRevision = masterInputRevision(currentMasterInputs(loaded.run, loaded.title, pending ? null : voiceover, routing.captions, routing.voiceover, picture, null, engine));
  const includeBrandMark = showStudioEmblem(loaded.run.stage4);
  return { inputRevision, voiceover: voiceoverInput, format: loaded.run.format, includeBrandMark };
}

function isAbort(err: unknown, ctx: JobContext): boolean {
  return ctx.signal.aborted || (err as { name?: unknown } | null)?.name === 'AbortError';
}

/** Where the master's picture comes from, refusing generated video that does not match the storyboard. */
async function pictureForRender(sql: Sql, code: string, run: ProductionRun): Promise<Visuals> {
  const picture = await visualsFor(sql, code, run);
  // The film's own reason tells an edited storyboard apart from a film that no longer fits the voiceover's timing.
  const blocked = (picture.mode === 'video' ? videoBlockedReason(picture.video) : null) ?? visualsBlockedReason(picture);
  if (blocked) throw jobError(409, 'VALIDATION', blocked);
  return picture;
}

/** The encoder's caption pages and figure boxes, for the version's details. */
function captionLayoutDetails(captionLayout: unknown): Record<string, unknown> {
  if (captionLayout === undefined) return {};
  return Buffer.byteLength(JSON.stringify(captionLayout)) > MAX_CAPTION_LAYOUT_BYTES ? { captionLayoutOmitted: true } : { captionLayout };
}

const clipIds = ({ mode, clips }: Visuals): number[] | null => (mode === 'clips' ? clips.usable.map((c) => c.version.id) : null);

/**
 * Checks the inputs and returns the take's timeline, or null when the storyboard's planned times are the clock: no
 * take, a take without word timings, or a take still being made (`checkNarration` false).
 */
async function validateAndCheck(
  sql: Sql, topicId: number, loaded: Loaded, voiceover: ArtifactVersionRecord | null, checkNarration: boolean,
): Promise<NarrationTimeline | null> {
  const { stage3, format } = loaded.run;
  const clock = checkNarration && voiceover ? timelineForTake(approvedScenes(stage3), format, voiceover.details) : null;
  const problem = clock && 'problem' in clock ? clock.problem : null;
  const timeline = clock && 'problem' in clock ? null : clock;
  if (problem === null) validateStoryboard(stage3, format, timeline ?? undefined);
  if (!(await isStoryboardApproved(sql, topicId, loaded.run))) throw jobError(400, 'VALIDATION', APPROVE_MESSAGE);
  if (!checkNarration) return null;
  const narration = narrationCheck(loaded.run, voiceover);
  if (!narration.current) {
    throw jobError(409, 'NARRATION_STALE', narrationStaleMessage(narration.changedScenes), { changedScenes: narration.changedScenes });
  }
  // After the stale check: a take of older narration would otherwise only be reported as not matching the script.
  if (problem !== null) throw jobError(409, 'VALIDATION', problem);
  return timeline;
}

export function createRenderHandler(deps: { sql: Sql; dataDir?: string; config: JobConfig }): RenderHandler {
  const { sql, dataDir, config } = deps;

  return {
    kind: 'render',

    async prepare(input, _principal, opts = {}): Promise<PreparedJob> {
      const loaded = await loadRun(sql, input.topicId);
      const code = assertSafeTopicCode(loaded.topicCode);
      // Legacy voiceovers must be versions before the staleness check can judge them.
      await adoptTopicIfNeeded(sql, input.topicId, { dataDir });
      const picture = await pictureForRender(sql, code, loaded.run);
      const usesClips = picture.mode === 'clips';
      const voiceover = usesClips ? null : usableVoiceover(loaded.run, await activeVersion(sql, code, 'voiceover'));
      if (config.renderEngine === 'canvas' && picture.mode === 'studio' && loaded.run.stage3?.scenes.some(s=>s.panel)) {
        throw jobError(400, 'VALIDATION', 'Enable Remotion to render storyboard illustrations.');
      }
      const timeline = await validateAndCheck(sql, input.topicId, loaded, voiceover, !opts.afterVoiceover);
      const undrawable = config.renderEngine === 'compositor' ? findUndrawableText({ title: loaded.title, scenes: loaded.run.stage3?.scenes ?? [] }) : null;
      if (undrawable) throw jobError(422, 'VALIDATION', undrawable.message);
      // Also for a render behind a voiceover job: that voiceover may be paid, so find out now.
      await assertEncoderReady(config.renderEngine, opts.afterVoiceover ? 'pending' : timeline);

      const { routing: current } = getProductionSettings();
      const routing: RenderRouting = { voiceover: current.voiceover, captions: current.captions };
      const durationSec = timeline?.durationSec ?? Math.max(...(loaded.run.stage3?.scenes ?? []).map((s) => s.endSec));
      const pending = usesClips ? null : opts.afterVoiceover?.fingerprint ?? null;
      const fingerprintInputs = fingerprintInputsFor(loaded, voiceover, routing, pending, picture, config.renderEngine);
      const providerBaselineCurrent = providerBaselineReusable({
        stored: loaded.run.stage4?.captionTimings,
        basis: renderCaptionBasis({
          scenes: loaded.run.stage3?.scenes ?? [],
          voiceover: voiceover && !pending ? { id: voiceover.id, fingerprint: voiceover.fingerprint, provider: voiceover.provider ?? '' } : null,
          routing, clipVersionIds: clipIds(picture),
        }),
        captionsRoute: routing.captions, hasSavedVoiceover: usesClips || (Boolean(voiceover) && !pending), voiceRoute: routing.voiceover,
      });
      const paidCaptions = !timeline && routing.captions !== 'studio' && !providerBaselineCurrent;
      const paidVoice = !usesClips && !voiceover && !pending && routing.voiceover !== 'studio';
      const paid = paidCaptions || paidVoice;
      return {
        topicId: input.topicId,
        topicCode: code,
        sceneNumber: null,
        fingerprintInputs,
        serialKey: `render:${code}`,
        paid,
        provider: paid ? (paidCaptions ? routing.captions : routing.voiceover) : null,
        // routing and afterVoiceover are frozen so run() renders exactly what was fingerprinted (WR-02).
        params: {
          durationSec, format: loaded.run.format, includeBrandMark: fingerprintInputs.includeBrandMark, voiceoverVersionId: voiceover?.id ?? null,
          routing, afterVoiceover: pending, paidVoice,
        },
        steps: [...JOB_STEPS.render],
      };
    },

    async reuseSucceeded(job: JobRecord): Promise<boolean> {
      const id = (job.result as { artifactVersionId?: unknown } | null)?.artifactVersionId;
      if (typeof id !== 'number') return false;
      const version = await getVersion(sql, id);
      if (!version || (version.status !== 'active' && version.status !== 'superseded')) return false;
      return fs.existsSync(resolveArtifactFilePath(version.topicCode, version.filename, dataDir));
    },

    /**
     * A paid render reruns only when nothing paid can have started: still queued, or in the narration step of a render
     * whose voice is free (narration is then local FFmpeg work and the paid caption call comes later). A paid voiceover
     * is synthesized inside `narration`, so a crash there may have been charged and is interrupted (WR-03, D-03).
     */
    recover(job: JobRecord): RecoveryDecision {
      if (!job.paid) return 'rerun';
      if (job.spentAt !== null) return 'interrupt';
      if (job.step === 'queued' || job.step === 'waiting_dependency') return 'rerun';
      return job.step === 'narration' && job.params.paidVoice === false ? 'rerun' : 'interrupt';
    },

    async run(ctx: JobContext): Promise<JobHandlerResult> {
      const code = assertSafeTopicCode(ctx.job.topicCode);
      removeStaleWorkDirs(code, dataDir);

      const loaded = await loadRun(sql, ctx.job.topicId);
      const picture = await pictureForRender(sql, code, loaded.run);
      const usesClips = picture.mode === 'clips';
      const voiceover = usesClips ? null : usableVoiceover(loaded.run, await activeVersion(sql, code, 'voiceover'));
      // Enforced again here: a chained render sees the voiceover its predecessor made, and every submit path is covered (D-15).
      const timeline = await validateAndCheck(sql, ctx.job.topicId, loaded, voiceover, true);

      const { run, title } = loaded;
      const frozen = frozenRouting(ctx.job.params);
      const routing: RenderRouting = frozen ?? getProductionSettings().routing;
      if (frozen) {
        // WR-02: the master must be built from the inputs that were fingerprinted (dedup, provenance and the `paid`
        // flag all describe them), so a storyboard, voiceover or format change while the job waited is refused here.
        const pending = typeof ctx.job.params.afterVoiceover === 'string' ? ctx.job.params.afterVoiceover : null;
        const sameInputs = jobFingerprint('render', code, fingerprintInputsFor(loaded, voiceover, frozen, pending, picture, config.renderEngine)) === ctx.job.fingerprint;
        const takeRoute = typeof voiceover?.details.captionsRoute === 'string' ? voiceover.details.captionsRoute : undefined;
        const awaitedVoiceover = !pending
          || (voiceover !== null && ttsJobFingerprint(code, voiceover.fingerprint ?? '', voiceover.provider ?? '', takeRoute) === pending);
        if (!sameInputs || !awaitedVoiceover) throw jobError(409, 'RUN_CHANGED', INPUTS_CHANGED);
      }
      const revs = runRevisions(run, title);
      if (!revs) throw jobError(400, 'VALIDATION', APPROVE_MESSAGE);
      const inputRevision = masterInputRevision(currentMasterInputs(run, title, voiceover, routing.captions, routing.voiceover, picture, null, config.renderEngine));
      const film = picture.mode === 'video' ? picture.video.selected : null;

      const version = await reserveVersion(sql, {
        topicCode: code, kind: 'master', sceneNumber: null, fingerprint: ctx.job.fingerprint,
        revisions: { storyboard: revs.storyboard, voiceover: voiceover?.fingerprint ?? null, captions: revs.captions, visuals: revs.visuals, input: inputRevision },
        jobId: ctx.job.id, provider: ctx.job.provider, model: null,
        createdBy: ctx.job.createdBy, createdByLabel: ctx.job.createdByLabel,
      });

      let settled = false;
      const markFailed = async (details: Record<string, unknown>, filename?: string): Promise<void> => {
        settled = true;
        await failVersion(sql, version.id, { filename, details }).catch((err: unknown) => ctx.log.warn({ err }, 'marking the master version failed did not apply'));
      };

      try {
        const { captionTimings: renderedTimings, captionWordsUsed, fontStatus, captionLayout, ...result }: MasterRenderResult & HeadlessRenderResult = await renderHeadlessMaster({
          topicCode: code, title, format: run.format, storyboard: run.stage3,
          includeBrandMark: showStudioEmblem(run.stage4),
          voiceoverProvider: voiceover ? (voiceover.provider as MasterRenderResult['voiceoverProvider']) : undefined,
          voiceoverPath: voiceover ? resolveArtifactFilePath(code, voiceover.filename, dataDir) : null,
          routing,
          clips: usesClips
            ? picture.clips.usable.map((c) => ({ sceneNumber: c.sceneNumber, versionId: c.version.id, path: resolveArtifactFilePath(code, c.version.filename, dataDir) }))
            : null,
          videoPath: film ? resolveArtifactFilePath(code, film.filename, dataDir) : null,
          captionTimings: run.stage4?.captionTimings,
          voiceoverVersion: voiceover ? { id: voiceover.id, fingerprint: voiceover.fingerprint } : null,
          timeline: timeline ?? undefined,
          markSpent: () => ctx.markSpent(),
          signal: ctx.signal,
          onStep: (step) => ctx.setStep(step),
          onProgress: (pct) => ctx.setProgress(pct),
          timeoutMs: config.renderTimeoutMs,
          engine: config.renderEngine,
          outputFilename: version.filename,
          failedFilename: versionFilename('master', code, version.version, { failed: true }),
          dataDir,
        });
        await recordRenderArtifact(sql, { topicCode: code, source: 'studio-render', result });
        const passed = result.report.passedAllHardChecks;
        await completeVersion(sql, version.id, {
          details: {
            passedAllHardChecks: passed, qaSchema: result.report.qaSchema ?? null, narration: result.narration, captionProvider: result.captionProvider,
            voiceoverProvider: result.voiceoverProvider ?? null, durationSec: result.report.durationSec, sizeBytes: result.report.sizeBytes,
            ...(fontStatus ? { fontStatus } : {}),
            ...(film ? { videoVersionId: film.id } : {}),
            ...(!film && isNarrationEngine(config.renderEngine) && run.stage3?.scenes.every(s=>s.panel)
              ? { panelIds: run.stage3.scenes.map(s=>s.panel!.id) } : {}),
            ...masterBuild({ voiceoverDetails: voiceover?.details ?? null, masterDetails: null, engine: config.renderEngine }),
            ...captionLayoutDetails(captionLayout),
            ...(timeline ? { timingSource: timeline.source, narrationFirst: true } : {}),
            // The words actually burned in, so Re-run QA redraws this master's layout rather than a recomputed one.
            ...(!captionWordsUsed ? { captionWordsUsed: null }
              : captionWordsUsed.length <= MAX_STORED_CAPTION_WORDS ? { captionWordsUsed } : {}),
          },
        });

        await ctx.assertOwned();
        const latest = await readItem(sql, 'run', ctx.job.topicId).catch((err: unknown) => { throw toStorageError(err); });
        if (!latest?.value || latest.deleted) {
          await markFailed({ reason: 'run_changed' }, passed ? undefined : result.filename);
          throw jobError(409, 'RUN_CHANGED', RUN_CHANGED_MESSAGE);
        }
        const latestRun = latest.value as ProductionRun;
        const stage4 = latestRun.stage4 ?? (latestRun.stage3 ? buildStage4FromStoryboard(code, latestRun.stage3) : null);
        if (!stage4) {
          await markFailed({ reason: 'run_changed' }, passed ? undefined : result.filename);
          throw jobError(409, 'RUN_CHANGED', RUN_CHANGED_MESSAGE);
        }
        // Only a transcript this render paid for is worth keeping; flite and estimated timings are recomputed for free,
        // and a timed take carries its own words.
        const recorded = recordMasterRender(stage4, result);
        // Edits describe one take: a paid voice generated fresh by this render is a new take, so they are not carried.
        const reproducible = takeReproducible({ hasSavedVoiceover: usesClips || Boolean(voiceover), voiceRoute: routing.voiceover });
        const withTimings = renderedTimings?.baselineSource === 'provider' && !timeline
          ? { ...recorded, captionTimings: carriedCaptionTimings(renderedTimings, stage4.captionTimings, reproducible) }
          : recorded;
        const next: ProductionRun = { ...latestRun, stage4: withTimings, updatedAt: new Date().toISOString() };
        // A local draft costs nothing and preserves any copy the editor already wrote.
        if (passed && ctx.job.chainId && !latestRun.stage5) {
          const caption = latestRun.stage2?.payoffStatement || title;
          next.stage5 = draftPosts(title, caption, loaded.brief);
        }
        const base = fieldsOf('run', run.topicId, run);
        const response = await applyWriteBatch(sql, [{
          op: 'update', kind: 'run', id: run.topicId, baseVersion: latest.version,
          changes: diffItem('run', run.topicId, latestRun, next),
          expect: RENDER_INPUT_FIELDS.map((field) => ({ field, base: base.get(field) })),
        }], { atomic: true });
        if (response.results.some((r) => r.status === 'conflict' || r.status === 'rejected')) {
          await markFailed({ reason: 'run_changed' }, passed ? undefined : result.filename);
          throw jobError(409, 'RUN_CHANGED', RUN_CHANGED_MESSAGE);
        }

        if (passed) await activateVersion(sql, version.id);
        else await markFailed({ reason: 'qa_failed' }, result.filename);
        settled = true;
        return { result: { kind: 'render', master: result, artifactVersionId: version.id }, artifactVersionId: version.id };
      } catch (err) {
        if (!settled) {
          if (isAbort(err, ctx)) await cancelVersion(sql, version.id, dataDir).catch((e: unknown) => ctx.log.warn({ err: e }, 'cancelling the master version failed'));
          else await markFailed({ reason: 'render_failed' });
        }
        throw err;
      }
    },
  };
}
