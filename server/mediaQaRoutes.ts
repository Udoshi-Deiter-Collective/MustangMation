import { BRAND_LOGO_FILE } from '../src/video/brand';
/**
 * Caption word-timing editor and no-cost Re-run QA routes (QA-04, D-14, D-15, D-18).
 *
 * Nothing here renders, synthesises speech or calls a provider: timings come from local alignment, an estimate or a
 * stored provider transcript, and Re-run QA measures the stored master file again.
 */
import { fileURLToPath } from 'node:url';
import type { Express, Response } from 'express';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { z } from 'zod';
import type { CaptionWord, MasterRenderResult } from '../src/types/media';
import type { RequalifyResult } from '../src/types/media';
import type { CaptionTimings, CaptionTimingsView, ProductionRun, StoryboardScene } from '../src/types/pipeline';
import { diffItem, fieldsOf } from '../src/utils/itemFields';
import { timedScenes, type NarrationTimeline } from '../src/utils/narrationTimeline';
import { buildStage4ForExternalUpload, buildStage4FromStoryboard, recordMasterRender, showStudioEmblem } from '../src/utils/productionRun';
import { renderVideoFrame } from '../src/utils/canvasRenderer';
import type { ResolvedLayout } from '../src/video/props';
import { isNarrationEngine } from './masterEncoder';
import { layoutSamplesFrom } from './remotion/layoutSamples';
import { getProductionSettings } from './adminSettings';
import { principalToActor, recordAudit } from './auth/audit';
import { getPrincipal } from './auth/context';
import type { Sql } from './db/pool';
import { applyWriteBatch, latestRenderArtifact, readItem } from './db/workspaceRepository';
import { workspaceId } from './db/workspaceScope';
import { registerBrandFonts } from './brandFonts';
import {
  baselineCacheKey, computeCaptionBaseline, effectiveCaptionWords, renderCaptionBasis, storedCaptionWords, takeReproducible,
  timelineBaseline, timelineCaptionBasis, type CaptionBaseline,
} from './captionTimings';
import { fliteAvailable, type AlignmentResult } from './captionAlign';
import { LAYOUT_SAMPLE_EVERY_N_FRAMES, type FontStatus, type MasterSource } from './fileQa';
import { recordTextBoxes, type LayoutSample } from './frameLayout';
import { validateStoryboard } from './headlessRenderer';
import { idempotent } from './idempotency';
import { getLogger } from './logger';
import { masterTarget } from './campaign/master';
import { probeMediaFile } from './mediaEngine';
import { timelineForTake } from './narrationClock';
import { activeVersion, completeVersion, type ArtifactVersionRecord } from './provenance/artifacts';
import { placeClipNarration } from './clipMedia';
import { visualsBlockedReason, visualsFor } from './provenance/visuals';
import { computeProvenance, usableVoiceover } from './provenance/chain';
import { masterBuild } from './provenance/revisions';
import { fail, httpError, topicIdOf } from './provenance/routes';
import { getCorrelationId } from './requestContext';
import { resolveArtifactFilePath } from './storage';

const NO_RUN = 'No production run found for this topic.';
const HEX64 = /^[a-f0-9]{64}$/;
const BASELINE_CACHE_SIZE = 50;
const MAX_CONCURRENT_REQUALIFY = 2;
/** Baseline computations (FFmpeg decodes plus flite runs) allowed at once across all topics, GET and Re-run QA alike. */
const MAX_CONCURRENT_BASELINES = 2;

/** A counting semaphore; a released slot is handed straight to the next waiter so the cap is never exceeded. */
function createLimiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (active < max) active += 1;
    else await new Promise<void>((resolve) => queue.push(resolve));
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

/** Aborts when the client goes away before the response is written. */
function clientGone(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  return controller.signal;
}

interface InFlight { promise: Promise<CaptionBaseline>; waiters: number; controller: AbortController }
const TIME_SLACK_SEC = 0.5;
const FRAME_W = 1080;
const FRAME_H = 1920;
const FPS = 30;

type Align = (text: string, opts?: { signal?: AbortSignal }) => Promise<AlignmentResult | null>;

export interface MediaQaDeps {
  sql: Sql;
  dataDir?: string;
  /** Test seam: replaces flite alignment. */
  align?: Align;
  now?: () => Date;
  /** Test seam: replaces the FFmpeg-backed measurement. */
  probe?: typeof probeMediaFile;
  /** Test seam: replaces the canvas frame drawer used for the layout redraw. */
  drawFrame?: typeof renderVideoFrame;
  /** Test seam: whether the flite binary is installed (a failed run on an installed flite is retried, not cached). */
  alignerAvailable?: () => Promise<boolean>;
}


const saveSchema = z.union([
  z.strictObject({
    basis: z.string().regex(HEX64),
    words: z.array(z.strictObject({ start: z.number().finite(), end: z.number().finite() })).max(2000),
  }),
  z.strictObject({ basis: z.string().regex(HEX64), reset: z.literal(true) }),
]);

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Edited times applied to the baseline's words. The first bad word is named by its 1-based position. */
export function validateTimingEdit(
  baseline: CaptionWord[], words: { start: number; end: number }[], durationSec: number,
): { ok: true; words: CaptionWord[] } | { ok: false; message: string } {
  if (words.length !== baseline.length) {
    return { ok: false, message: `Send a start and end for each of the ${baseline.length} words.` };
  }
  const out: CaptionWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const { start, end } = words[i];
    const label = `Word ${i + 1}`;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, message: `${label} needs a start and end time.` };
    if (start < 0 || end < 0) return { ok: false, message: `${label} cannot start before 0 s.` };
    if (start >= end) return { ok: false, message: `${label} must start before it ends.` };
    if (end > durationSec + TIME_SLACK_SEC) return { ok: false, message: `${label} must stay within the voiceover length (${durationSec.toFixed(2)} s).` };
    if (i > 0 && start < out[i - 1].start) return { ok: false, message: `${label} starts before the previous word.` };
    out.push({ text: baseline[i].text, start: r2(start), end: r2(end) });
  }
  // Rounding must not collapse a word to nothing.
  const flat = out.findIndex((w) => w.end <= w.start);
  if (flat >= 0) return { ok: false, message: `Word ${flat + 1} must start before it ends.` };
  return { ok: true, words: out };
}

interface Loaded { topicCode: string; title: string; run: ProductionRun; version: number }

async function loadTopic(sql: Sql, topicId: number): Promise<Loaded> {
  const topic = await readItem(sql, 'topic', topicId);
  const run = await readItem(sql, 'run', topicId);
  if (!topic?.value || topic.deleted || !run?.value || run.deleted) throw httpError(404, NO_RUN);
  const t = topic.value as { topicCode: string; title: string };
  return { topicCode: t.topicCode, title: t.title, run: run.value as ProductionRun, version: run.version };
}

const sortedScenes = (run: ProductionRun): StoryboardScene[] => [...(run.stage3?.scenes ?? [])].sort((a, b) => a.sceneNumber - b.sceneNumber);
const durationOf = (scenes: StoryboardScene[]): number => scenes.reduce((m, s) => Math.max(m, s.endSec), 0);

/**
 * The timeline of a take with stored words; null when the take has none, so the storyboard's planned times apply.
 * Throws the reason when the take cannot be used for this script and format, as a render would refuse it.
 */
function takeTimeline(run: ProductionRun, voiceover: ArtifactVersionRecord | null): NarrationTimeline | null {
  const scenes = run.stage3?.scenes ?? [];
  if (!voiceover || !scenes.some((s) => s.voiceover.trim())) return null;
  const clock = timelineForTake(scenes, run.format, voiceover.details);
  if (clock && 'problem' in clock) throw httpError(409, clock.problem, 'TIMINGS_UNAVAILABLE');
  return clock;
}

/** Who measured a take's words, for the editor's source label. */
function takeWordsProvider(timeline: NarrationTimeline, voiceover: ArtifactVersionRecord): { provider?: 'deepgram' | 'elevenlabs' } {
  const name = timeline.source === 'provider' ? voiceover.provider : timeline.source === 'transcript' ? voiceover.details.captionsRoute : null;
  return name === 'deepgram' || name === 'elevenlabs' ? { provider: name } : {};
}

function labelOf(res: Response): string {
  const p = getPrincipal(res);
  if (!p) return 'Unknown';
  if (p.kind === 'service') return 'Service';
  return (p.displayName || p.email || 'Editor').slice(0, 120);
}

/**
 * How the master was made, from the server-written version row only. The run document is client-writable, so
 * `run.origin` or its stored render record could relabel a studio master as an upload and switch off the layout gates.
 * A missing or unknown source is a studio render: the layout checks then apply (Not measured without a layout = fail).
 */
export function sourceOf(version: Pick<ArtifactVersionRecord, 'details' | 'provider'>): MasterSource {
  const raw = version.details.source ?? version.provider;
  if (raw === 'external-upload' || raw === 'browser-transcode') return raw;
  return 'studio-render';
}

/** Made from generated video, as recorded by the render. */
const isFootage = ({ details }: Pick<ArtifactVersionRecord, 'details'>): boolean => details.narration === 'generated-clips' || typeof details.videoVersionId === 'number' || Array.isArray(details.panelIds);

const isNameList = (value: unknown): value is string[] => Array.isArray(value) && value.every((name) => typeof name === 'string');

function isFontStatus(value: unknown): value is FontStatus {
  const status = value as Partial<FontStatus> | null;
  return typeof status === 'object' && status !== null && isNameList(status.loaded) && isNameList(status.missing);
}

/**
 * Which brand fonts the master was rendered with. Re-run QA re-measures the stored file, so the verdict comes from the
 * render (the version's recorded font status, else the fonts check in the run's stored report for this file), never from
 * the fonts registered on the host running the re-check. Masters with neither are 'not_recorded'.
 */
export function recordedFontStatus(version: ArtifactVersionRecord, run: ProductionRun): FontStatus | 'not_recorded' {
  if (isFontStatus(version.details.fontStatus)) return { loaded: [...version.details.fontStatus.loaded], missing: [...version.details.fontStatus.missing] };
  const render = run.stage4?.masterRender;
  const check = render?.filename === version.filename ? render.report?.qaChecks?.find((c) => c.id === 'bin-fonts') : undefined;
  const names = (text: string) => text.split(',').map((name) => name.trim()).filter(Boolean);
  if (check?.status === 'pass') return { loaded: names(check.measured), missing: [] };
  if (check?.status === 'fail' && check.measured.startsWith('Missing: ')) return { loaded: [], missing: names(check.measured.slice('Missing: '.length)) };
  return 'not_recorded';
}

export function registerMediaQaRoutes(app: Express, deps: MediaQaDeps): void {
  const { sql, dataDir } = deps;
  const now = deps.now ?? (() => new Date());
  const probe = deps.probe ?? probeMediaFile;
  const drawFrame = deps.drawFrame ?? renderVideoFrame;
  const alignerAvailable = deps.alignerAvailable ?? fliteAvailable;
  const cache = new Map<string, CaptionBaseline>();
  const inflight = new Map<string, InFlight>();
  const limit = createLimiter(MAX_CONCURRENT_BASELINES);
  const running = new Set<string>();

  const remember = (key: string, baseline: CaptionBaseline): void => {
    cache.delete(key);
    cache.set(key, baseline);
    while (cache.size > BASELINE_CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  };

  /**
   * Basis and baseline for the narration as it stands now, for the editor's word list. Only available baselines are
   * cached, and not an estimate left by a failed flite run on a host that has flite (it is retried). Per-scene timings
   * here use flite's word ends as the speech length; a render measures the synthesized audio, so where a scene's speech
   * overruns its slot the unedited words can differ slightly from the render's. Re-run QA does not depend on this: it
   * redraws the words the render recorded.
   */
  /**
   * One computation per key at a time, under the shared cap. Callers join an in-flight computation; it is cancelled
   * (killing its FFmpeg and flite children) only when every waiting caller has gone.
   */
  async function sharedBaseline(key: string, compute: (signal: AbortSignal) => Promise<CaptionBaseline>, signal?: AbortSignal): Promise<CaptionBaseline> {
    let entry = inflight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created: InFlight = {
        controller, waiters: 0,
        promise: limit(() => (controller.signal.aborted ? Promise.reject(controller.signal.reason) : compute(controller.signal)))
          .finally(() => { if (inflight.get(key) === created) inflight.delete(key); }),
      };
      inflight.set(key, created);
      entry = created;
    }
    const joined = entry;
    joined.waiters += 1;
    const leave = () => {
      joined.waiters -= 1;
      if (joined.waiters > 0) return;
      // Nobody is waiting: stop the work, and let a later request start afresh rather than join a cancelled run.
      if (inflight.get(key) === joined) inflight.delete(key);
      joined.controller.abort();
    };
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    try {
      return await joined.promise;
    } finally {
      signal?.removeEventListener('abort', leave);
    }
  }

  async function timingsFor(topicId: number, loaded: Loaded, captionsRoute?: string, signal?: AbortSignal) {
    const { topicCode, run } = loaded;
    const scenes = sortedScenes(run);
    const picture = await visualsFor(sql, topicCode, run);
    const { clips } = picture;
    const usesClips = picture.mode === 'clips' && visualsBlockedReason(picture) === null;
    const voiceover = usesClips ? null : usableVoiceover(run, await activeVersion(sql, topicCode, 'voiceover'));
    const routing = { ...getProductionSettings().routing, ...(captionsRoute ? { captions: captionsRoute } : {}) } as { voiceover: string; captions: string };
    // The same test the render makes: a take with stored words is the clock, so nothing is aligned or transcribed here.
    const timeline = takeTimeline(run, voiceover);
    if (timeline && voiceover) {
      return {
        basis: timelineCaptionBasis({ scenes, voiceover }), scenes: timedScenes(scenes, timeline), voiceover, routing, reproducible: true, timed: true,
        baseline: { ...timelineBaseline(timeline), ...takeWordsProvider(timeline, voiceover) } as CaptionBaseline,
      };
    }
    const basis = renderCaptionBasis({
      scenes,
      voiceover: voiceover ? { id: voiceover.id, fingerprint: voiceover.fingerprint, provider: voiceover.provider ?? '' } : null,
      routing: routing as Parameters<typeof renderCaptionBasis>[0]['routing'],
      clipVersionIds: usesClips ? clips.usable.map((c) => c.version.id) : null,
    });
    const key = baselineCacheKey(`${workspaceId()}|${topicId}|${basis}`, run.stage4?.captionTimings);
    let baseline = cache.get(key);
    if (baseline) remember(key, baseline);
    else {
      baseline = await sharedBaseline(key, async (computeSignal) => computeCaptionBaseline({
        scenes,
        placement: usesClips && routing.captions === 'studio'
          ? { kind: 'clips', scenes: (await placeClipNarration({
            scenes, frameCount: Math.round(durationOf(scenes) * FPS), signal: computeSignal,
            clips: clips.usable.map((c) => ({ sceneNumber: c.sceneNumber, path: resolveArtifactFilePath(topicCode, c.version.filename, dataDir) })),
          })).voiced }
          : null,
        voiceoverPath: voiceover ? resolveArtifactFilePath(topicCode, voiceover.filename, dataDir) : null,
        voiceoverIsStudio: voiceover?.provider === 'studio',
        captionsRoute: routing.captions, stored: run.stage4?.captionTimings, basis, align: deps.align, signal: computeSignal,
      }), signal);
      const retry = baseline.available && baseline.alignFailed === true && await alignerAvailable();
      if (baseline.available && !retry) remember(key, baseline);
    }
    const reproducible = takeReproducible({ hasSavedVoiceover: usesClips || voiceover !== null, voiceRoute: routing.voiceover });
    return { basis, baseline, scenes, voiceover, routing, reproducible, timed: false };
  }

  function viewOf(
    topicId: number, run: ProductionRun, basis: string, baseline: CaptionBaseline, scenes: StoryboardScene[], reproducible: boolean,
  ): CaptionTimingsView {
    const durationSec = durationOf(scenes);
    if (!baseline.available) {
      return {
        topicId, basis, available: false, unavailableReason: baseline.reason, source: 'estimated', baselineSource: 'estimated',
        provider: null, words: [], baseline: [], durationSec,
      };
    }
    const words = effectiveCaptionWords(run.stage4?.captionTimings, basis, baseline, { reproducible }) ?? baseline.words;
    const edited = words !== baseline.words;
    return {
      topicId, basis, available: true, unavailableReason: null, source: edited ? 'editor' : baseline.source,
      baselineSource: baseline.source, provider: baseline.source === 'provider' ? (baseline.provider ?? null) : null,
      words, baseline: baseline.words, durationSec,
    };
  }

  app.get('/api/topics/:topicId/caption-timings', async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const loaded = await loadTopic(sql, topicId);
      const { basis, baseline, scenes, reproducible } = await timingsFor(topicId, loaded, undefined, clientGone(res));
      res.json(viewOf(topicId, loaded.run, basis, baseline, scenes, reproducible));
    } catch (err) {
      fail(res, err);
    }
  });

  app.put('/api/topics/:topicId/caption-timings', idempotent('media.captionTimings'), async (req, res) => {
    try {
      const topicId = topicIdOf(req);
      const parsed = saveSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw httpError(400, 'Send the basis and a start and end time for each word.');
      const body = parsed.data;
      const loaded = await loadTopic(sql, topicId);
      const { run, version, topicCode } = loaded;
      const { basis, baseline, scenes, reproducible, timed } = await timingsFor(topicId, loaded);
      if (body.basis !== basis) {
        throw httpError(409, 'The narration changed since these timings were loaded. Reload and try again.', 'TIMINGS_STALE');
      }
      if (!baseline.available) throw httpError(409, 'Word timings are not available for this topic yet.', 'TIMINGS_UNAVAILABLE');
      if (!reproducible && !('reset' in body)) {
        throw httpError(409, 'This voice is generated fresh on every render, so timing edits would not match the next take. '
          + 'Save a voiceover first, then edit its word timings.', 'TIMINGS_NOT_REPRODUCIBLE');
      }

      const stored = run.stage4?.captionTimings;
      let next: CaptionTimings | undefined;
      if ('reset' in body) {
        const { edited: _dropped, ...rest } = stored ?? ({} as CaptionTimings);
        // Free (flite/estimated) timings are recomputed, so only a paid provider transcript is worth keeping. A timed
        // take's words live on the take, so there may be no transcript here at all.
        next = stored && stored.baselineSource === 'provider' && (!timed || stored.baseline?.length) ? rest as CaptionTimings : undefined;
      } else {
        const checked = validateTimingEdit(baseline.words, body.words, durationOf(scenes));
        if (!checked.ok) throw httpError(400, checked.message);
        const edited = { basis, words: checked.words, by: labelOf(res), at: now().toISOString() };
        next = baseline.source === 'provider' && stored && !timed
          ? { ...stored, edited }
          : { basis, baselineSource: baseline.source, edited };
      }

      const stage4 = run.stage4 ?? (run.stage3 ? buildStage4FromStoryboard(topicCode, run.stage3) : null);
      if (!stage4) throw httpError(409, 'Generate a storyboard first.', 'TIMINGS_UNAVAILABLE');
      const { captionTimings: _old, ...stage4Rest } = stage4;
      const updated: ProductionRun = {
        ...run, stage4: { ...stage4Rest, ...(next ? { captionTimings: next } : {}) }, updatedAt: now().toISOString(),
      };
      const base = fieldsOf('run', topicId, run);
      const result = await applyWriteBatch(sql, [{
        op: 'update', kind: 'run', id: topicId, baseVersion: version,
        changes: diffItem('run', topicId, run, updated),
        expect: [
          { field: 'stage4.captionTimings', base: base.get('stage4.captionTimings') },
          { field: 'stage3.scenes', base: base.get('stage3.scenes') },
        ],
      }], { atomic: true });
      const outcome = result.results[0];
      if (outcome.status === 'conflict' || outcome.status === 'rejected') {
        throw httpError(409, 'The run changed while you were saving. Reload and try again.', 'RUN_CHANGED');
      }
      res.json(viewOf(topicId, updated, basis, baseline, scenes, reproducible));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/topics/:topicId/master/requalify', idempotent('media.requalify'), async (req, res) => {
    const topicId = (() => { try { return topicIdOf(req); } catch (err) { fail(res, err); return null; } })();
    if (topicId === null) return;
    const flightKey = `${workspaceId()}|${topicId}`;
    let claimed = false;
    try {
      const loaded = await loadTopic(sql, topicId);
      const { topicCode, run } = loaded;
      const version = await activeVersion(sql, topicCode, 'master');
      if (!version) throw httpError(404, 'There is no master to check.');
      const source = sourceOf(version);
      if (source === 'studio-render') {
        const provenance = await computeProvenance(sql, topicId, { dataDir });
        if (provenance?.masterCurrent !== true) throw httpError(409, 'Render a current master first.', 'MASTER_NOT_CURRENT');
      }
      if (running.has(flightKey)) throw httpError(409, 'Re-run QA is already running for this topic.', 'REQUALIFY_IN_PROGRESS');
      if (running.size >= MAX_CONCURRENT_REQUALIFY) {
        throw httpError(429, 'Two QA re-runs are already in progress. Try again in a moment.', 'REQUALIFY_BUSY');
      }
      running.add(flightKey);
      claimed = true;

      let layout: LayoutSample[] | null = null;
      let fonts: FontStatus | 'not_recorded' | null = null;
      if (source === 'studio-render') {
        // Registered before any draw so the redrawn boxes have the real metrics; this host's result is not the verdict.
        registerBrandFonts();
        fonts = recordedFontStatus(version, run);
        layout = await redrawLayout(topicId, loaded, version);
      }

      const report = await probe({
        filePath: resolveArtifactFilePath(topicCode, version.filename, dataDir),
        filename: version.filename, format: run.format,
        // Use only the server-recorded artifact details, never editable run metadata.
        ...(source === 'external-upload' && version.details.campaign ?
          { campaign:masterTarget.parse(version.details.campaign) } : {}),
        measure: { source, layout, fonts, footage: isFootage(version) },
      });

      const at = now().toISOString();
      const by = labelOf(res);
      await completeVersion(sql, version.id, {
        details: {
          qaSchema: report.qaSchema ?? null, passedAllHardChecks: report.passedAllHardChecks, requalifiedAt: at, requalifiedBy: by,
          ...(fonts && fonts !== 'not_recorded' ? { fontStatus: fonts } : {}),
        },
      });
      const restored = source === 'external-upload' && await restoreUploadedMaster(topicId, topicCode, version, report);
      if (!restored) await writeRunReport(topicId, version.filename, report);
      const principal = getPrincipal(res);
      await recordAudit(sql, {
        action: 'master.requalified', outcome: 'success', actor: principalToActor(principal),
        target: { type: 'topic', id: String(topicId), label: topicCode }, method: principal && principal.kind === 'user' ? principal.method : 'service',
        correlationId: getCorrelationId() ?? null,
        details: { versionId: version.id, passed: report.passedAllHardChecks, ...(restored ? { restored: true } : {}) },
      });
      const body: RequalifyResult = { report, versionId: version.id };
      res.json(body);
    } catch (err) {
      fail(res, err);
    } finally {
      if (claimed) running.delete(flightKey);
    }
  });

  /**
   * Draws the current storyboard on an in-memory canvas (no encoding) to record where text lands. A current master was
   * rendered from exactly these inputs; the caption words are the ones the render recorded on its version. Masters from
   * before that was recorded fall back to the current baseline, which can differ slightly from what was burned in.
   */
  async function redrawLayout(topicId: number, loaded: Loaded, master: ArtifactVersionRecord): Promise<LayoutSample[] | null> {
    const { run, title, topicCode } = loaded;
    // A master made on the narration clock was drawn at its take's times; a current master still has that take.
    const { clock } = masterBuild({ voiceoverDetails: null, masterDetails: master.details });
    const timeline = clock ? takeTimeline(run, usableVoiceover(run, await activeVersion(sql, topicCode, 'voiceover'))) : null;
    const { scenes, frameCount } = validateStoryboard(run.stage3, run.format, timeline ?? undefined);
    // These engines record their layout, and a canvas-engine redraw would judge a different picture: use what the render recorded.
    // Without that record the layout is not measured, which fails the check rather than guessing.
    if (isNarrationEngine(master.details.engine)) {
      const stored = master.details.captionLayout as ResolvedLayout | undefined;
      return stored ? layoutSamplesFrom(stored, frameCount) : null;
    }
    const details = master.details.captionProvider;
    const captionsRoute = typeof details === 'string' ? details : run.stage4?.masterRender?.captionProvider ?? 'studio';
    let captionWords: CaptionWord[] | undefined;
    const recorded = storedCaptionWords(master.details);
    if (recorded !== 'not_recorded') {
      captionWords = recorded ?? undefined;
    } else {
      try {
        const { basis, baseline, reproducible } = await timingsFor(topicId, loaded, captionsRoute);
        captionWords = effectiveCaptionWords(run.stage4?.captionTimings, basis, baseline, { reproducible });
      } catch (err) {
        // Without words the renderer's own progress captions are drawn, as a render with no baseline does.
        getLogger().warn({ err, topicCode }, 'caption words unavailable for the QA layout redraw');
      }
    }
    const includeBrandMark = showStudioEmblem(run.stage4);
    const logo = includeBrandMark
      ? await loadImage(fileURLToPath(new URL('../public/' + BRAND_LOGO_FILE, import.meta.url)))
      : undefined;
    const canvas = createCanvas(FRAME_W, FRAME_H);
    const recorder = recordTextBoxes(canvas.getContext('2d') as unknown as CanvasRenderingContext2D);
    const layout: LayoutSample[] = [];
    let drawn = 0;
    for (let frame = 0; frame < frameCount; frame += LAYOUT_SAMPLE_EVERY_N_FRAMES) {
      recorder.boxes.length = 0;
      drawFrame(recorder.ctx, {
        scenes, topicTitle: title, timeSec: frame / FPS, overlay: 'none', includeBrandMark: Boolean(logo),
        captionWords, overlayOnly: isFootage(master), brandLogoImg: logo as unknown as HTMLImageElement | undefined,
      });
      layout.push({ timeSec: frame / FPS, boxes: recorder.boxes.slice(0, 200) });
      // Let other requests through during a long redraw.
      if (++drawn % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return layout;
  }

  /**
   * Puts the active upload back on a run that no longer records any master. The record comes from the server's own
   * artifact row, with the report just measured; nothing is taken from the client. Returns false when the run already
   * records a master, so an existing one is never replaced. The unlisted check stands: it is the same file.
   */
  async function restoreUploadedMaster(
    topicId: number, topicCode: string, version: ArtifactVersionRecord, report: RequalifyResult['report'],
  ): Promise<boolean> {
    const { filename } = version;
    const stored = await readItem(sql, 'run', topicId);
    const run = stored?.value as ProductionRun | undefined;
    if (!stored || !run || run.stage4?.masterRender) return false;
    const render: MasterRenderResult = {
      ...(await latestRenderArtifact(sql, topicCode, filename)),
      filename, downloadUrl: `/api/media/download/${topicCode}/${filename}`,
      narration: 'external-upload', source: 'external-upload', report,
    };
    const stage4 = run.stage4 ? recordMasterRender(run.stage4, render) : buildStage4ForExternalUpload(topicCode, render);
    const next: ProductionRun = { ...run, stage4, updatedAt: now().toISOString() };
    const result = await applyWriteBatch(sql, [{
      op: 'update', kind: 'run', id: topicId, baseVersion: stored.version, changes: diffItem('run', topicId, run, next),
    }], {
      atomic: true,
      // Measuring takes a while: the version may have been deleted or replaced since, and its file with it.
      onCommit: async (tx) => {
        const [row] = await tx<{ status: string }[]>`select status from studio.artifact_versions
          where id = ${version.id} and workspace_id = ${workspaceId()} for update`;
        if (row?.status !== 'active') throw httpError(409, 'This version was deleted or replaced while it was being checked.', 'RUN_CHANGED');
      },
    });
    const outcome = result.results[0];
    if (outcome.status === 'conflict' || outcome.status === 'rejected') {
      throw httpError(409, 'The topic changed while the uploaded master was being restored. Try again.', 'RUN_CHANGED');
    }
    return true;
  }

  async function writeRunReport(topicId: number, filename: string, report: RequalifyResult['report']): Promise<void> {
    const stored = await readItem(sql, 'run', topicId);
    const run = stored?.value as ProductionRun | undefined;
    const render = run?.stage4?.masterRender;
    if (!stored || !run || !run.stage4 || !render || render.filename !== filename) {
      getLogger().info({ topicId, filename }, 'requalified master is not the run\'s recorded render; run report not updated');
      return;
    }
    const nextRender: MasterRenderResult = { ...render, report };
    const next: ProductionRun = { ...run, stage4: recordMasterRender(run.stage4, nextRender), updatedAt: now().toISOString() };
    const base = fieldsOf('run', topicId, run);
    const result = await applyWriteBatch(sql, [{
      op: 'update', kind: 'run', id: topicId, baseVersion: stored.version,
      changes: diffItem('run', topicId, run, next),
      expect: [{ field: 'stage4.masterRender', base: base.get('stage4.masterRender') }],
    }], { atomic: true });
    const outcome = result.results[0];
    if (outcome.status === 'conflict' || outcome.status === 'rejected') {
      getLogger().warn({ topicId }, 'the run changed while QA was re-run; its stored report was not updated');
    }
  }
}
