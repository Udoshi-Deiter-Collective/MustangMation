import { useEffect, useRef, useState } from 'react';
import type { ReferenceDraft } from '../utils/scriptReferences';
import { Loader2, RefreshCw, ArrowRight, AlertTriangle, SearchCheck, Trash2, FileText } from 'lucide-react';
import { CitationEditor } from './CitationEditor';
import { useOptionalSessionUser } from './SessionUserContext';
import { sourcedSummary, type CitationEdit } from '../utils/citations';
import type { FindCitationsMode } from '../utils/citationsApi';
import { pushToast } from '../utils/toast';
import { defaultStyleOf } from '../data/visualStyles';
import { useJobs } from '../hooks/useJobs';
import type { VisualStyles } from '../hooks/useVisualStyles';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import type {
  ContentPillar,
  LearnedHookFormula,
  ProductionRun,
  ResearchStat,
  ScriptBeat,
  Stage2ScriptOutput,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';
import { runVideoStyle } from '../utils/productionRun';
import { estimateScriptMetrics, findBannedTerms } from '../utils/qaValidator';
import type { ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { ScriptTuningPanel } from './ScriptTuningPanel';
import { Stage2CompileProgress } from './Stage2CompileProgress';
import { Stage2HookComparison } from './Stage2HookComparison';
import { Stage2ManifestModal } from './Stage2ManifestModal';
import { VisualStylePicker } from './VisualStylePicker';

interface Stage2ScriptWriterProps {
  topic: TopicItem;
  pillar: ContentPillar;
  run?: ProductionRun;
  format: VideoFormat;
  onChangeFormat: (format: VideoFormat) => void;
  learnedHooks: LearnedHookFormula[];
  banList: string[];
  isGenerating: boolean;
  error: ErrorNotice | null;
  draft: ReferenceDraft;
  onDraftChange: (draft: ReferenceDraft) => void;
  scriptProvider?: string;
  onGenerateScript: () => void;
  onUpdateScript: (script: Stage2ScriptOutput) => void;
  /**
   * Citation edits only; must not reset the storyboard approval (D-07). The owner applies the edit to the latest
   * stats at write time. Returns an error message when it could not be applied. Absent = read-only sources.
   */
  onEditResearchCitations?: (
    statIndex: number,
    expected: Pick<ResearchStat, 'value' | 'label'>,
    edit: CitationEdit,
  ) => string | null;
  styleLibrary: VisualStyles;
  onVideoStyleChange: (style: VisualStyleSnapshot) => void;
  scrollToVideoStyle?: boolean;
  onScrolledToVideoStyle?: () => void;
  isFindingCitations: boolean;
  onFindCitations: (mode: FindCitationsMode) => void;
  onProceedToStage3: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

const BEAT_TIMELINE_CLASSES = [
  'bg-[var(--color-primary)] text-[var(--color-on-primary)]',
  'bg-[var(--color-tertiary)] text-[var(--color-on-tertiary)]',
  'bg-[var(--color-secondary)] text-[var(--color-on-secondary)]',
  'bg-[var(--color-success)] text-[var(--color-on-success)]',
  'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]',
  'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]',
  'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]',
];

export function Stage2ScriptWriter({
  topic,
  pillar,
  run,
  format,
  onChangeFormat,
  learnedHooks,
  banList,
  isGenerating,
  error,
  draft, onDraftChange, scriptProvider, onGenerateScript,
  onUpdateScript,
  onEditResearchCitations,
  isFindingCitations,
  onFindCitations,
  styleLibrary,
  onVideoStyleChange,
  scrollToVideoStyle = false,
  onScrolledToVideoStyle,
  onProceedToStage3,
  onDeleteTopic,
}: Stage2ScriptWriterProps) {
  const script = run?.stage2;
  const [manifestModalOpen, setManifestModalOpen] = useState(false);
  const videoStyleRef = useRef<HTMLDivElement>(null);
  const jobs = useJobs();
  const hasRunningClips = jobs.active.some(
    (j) =>
      j.topicId === topic.id &&
      j.kind === 'scene_clip' &&
      (j.state === 'queued' || j.state === 'running'),
  );
  const savedVideoStyle = runVideoStyle(run);
  const effectiveVideoStyle = savedVideoStyle ?? defaultStyleOf(styleLibrary.styles ?? []);

  useEffect(() => {
    if (!scrollToVideoStyle || !script) return;
    const node = videoStyleRef.current;
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const select = node.querySelector<HTMLSelectElement>('#visual-style');
      select?.focus({ preventScroll: true });
    }
    onScrolledToVideoStyle?.();
  }, [scrollToVideoStyle, script, onScrolledToVideoStyle]);
  const sessionUser = useOptionalSessionUser();
  const summary = script ? sourcedSummary(script.researchStats) : null;
  const hasUnsourced = script?.researchStats.some((s) => (s.citations?.length ?? 0) === 0) ?? false;

  const metrics = script ? estimateScriptMetrics(script.beats, script.targetWpm) : null;
  const bannedHits = script
    ? findBannedTerms(
        [
          script.payoffStatement,
          script.sendTriggerLine,
          ...script.beats.map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
        ],
        banList,
      )
    : [];

  const handleSelectHook = (hookId: 'a' | 'b' | 'c') => {
    if (!script) return;
    const chosen = script.hookVariants.find((h) => h.id === hookId);
    if (!chosen) return;
    const updatedBeats: ScriptBeat[] = script.beats.map((beat, idx) =>
      idx === 0 ? { ...beat, voiceover: chosen.line } : beat,
    );
    onUpdateScript({
      ...script,
      selectedHookId: hookId,
      beats: updatedBeats,
    });
  };

  const handleEditBeat = (beatId: string, field: keyof ScriptBeat, value: string | number) => {
    if (!script) return;
    const updatedBeats = script.beats.map((b) =>
      b.id === beatId ? { ...b, [field]: value } : b,
    );
    onUpdateScript({ ...script, beats: updatedBeats });
  };

  return (
    <div className="space-y-8">
      {/* Header + Format Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 2 · AI Script Writer · Pillar {pillar.code}
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            {topic.title}
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            {topic.learningPearl}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {/* Format Switcher */}
          <div role="group" aria-label="Target video format" className="ember-segmented">
            <button
              type="button"
              aria-pressed={format === 'crosspost-65s'}
              onClick={() => onChangeFormat('crosspost-65s')}
              className={`ember-segmented-btn ${
                format === 'crosspost-65s' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              62–68s Cross-Post Master
            </button>
            <button
              type="button"
              aria-pressed={format === 'rapid-30s'}
              onClick={() => onChangeFormat('rapid-30s')}
              className={`ember-segmented-btn ${
                format === 'rapid-30s' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              30s Four-Beat Rapid
            </button>
          </div>

          {script && (
            <button
              type="button"
              onClick={onGenerateScript}
              disabled={isGenerating}
              aria-busy={isGenerating}
              className="btn btn-outline"
            >
              {isGenerating ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              Regenerate script
            </button>
          )}

          {onDeleteTopic && (
            <button
              type="button"
              onClick={() => onDeleteTopic(topic)}
              disabled={isGenerating}
              className="btn btn-outline text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 hover:border-[var(--color-error)]/40"
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Delete topic
            </button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" data-testid="stage-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Script generation failed</p>
            <p className="text-xs mt-0.5">{error.message}</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
          </div>
        </div>
      )}

      {!script && !isGenerating && (
        <section className="space-y-4">
          <div className="ember-card p-10 text-center">
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              No script compiled for Topic <span className="ember-data">#{topic.topicCode}</span>
            </h2>
            <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[60ch] mx-auto">
              Run Stage 2 to synthesize a fact-checked research brief, generate the payoff first, build three single-variable hook variants, and time the voiceover beats for{' '}
              {format === 'crosspost-65s'
                ? 'a 62–68s monetizable cross-post master (>1:00 TikTok CRP gate).'
                : 'a tight 30-second four-beat educational animation (~75–85 words).'}
            </p>
          </div>

          <ScriptTuningPanel
            draft={draft}
            onDraftChange={onDraftChange}
            scriptProvider={scriptProvider}
            disabled={isGenerating}
            hasScript={false}
          />

          <footer
            data-testid="stage2-next-bar"
            className="pt-6 border-t border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <p className="text-sm text-[var(--color-on-surface-variant)]">
              Configure optional references above, then generate the research brief and timed beats.
            </p>
            <button
              type="button"
              onClick={onGenerateScript}
              className="btn btn-primary shrink-0"
            >
              Generate research &amp; script
              <ArrowRight className="size-4" />
            </button>
          </footer>
        </section>
      )}

      {isGenerating && (
        <Stage2CompileProgress
          topicCode={topic.topicCode}
          format={format}
          learnedHookCount={learnedHooks.length}
        />
      )}

      {script && !isGenerating && (
        <>
          {/* 2A. Fact-Checked Research Synthesis */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                2A. Research Synthesis
              </h2>
              <span className="ember-badge ember-badge-brand">
                Keyword: {script.topicKeyword}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {summary && <span className={`ember-badge ember-badge-${summary.tone}`}>{summary.text}</span>}
              {script.researchStats.length > 0 && (
                <button
                  type="button"
                  data-testid="find-citations"
                  title="Searches the web with your AI provider. Uses a small amount of its credit"
                  disabled={isFindingCitations || isGenerating}
                  aria-busy={isFindingCitations}
                  onClick={() => onFindCitations(hasUnsourced ? 'unsourced' : 'all')}
                  className="btn btn-outline btn-sm"
                >
                  {isFindingCitations
                    ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    : <SearchCheck className="size-4" aria-hidden="true" />}
                  {isFindingCitations ? 'Finding sources…' : hasUnsourced ? 'Find sources' : 'Find more sources'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {script.researchStats.map((stat, idx) => (
                <div key={idx} className="ember-card p-6">
                  <p className="ember-data-display text-[var(--color-on-surface)]">
                    {stat.value}
                  </p>
                  <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] leading-5">
                    {stat.label}
                  </p>
                  <CitationEditor
                    stat={stat}
                    index={idx}
                    groundingStatus={script.grounding?.status ?? null}
                    byLabel={sessionUser?.displayName}
                    onEdit={
                      onEditResearchCitations
                        ? (edit, toast) => {
                            const error = onEditResearchCitations(idx, { value: stat.value, label: stat.label }, edit);
                            if (error) {
                              // Save errors show on the form; a refused remove has no form, so it needs a toast.
                              if (edit.kind === 'remove') pushToast(`Could not remove the source. ${error}`, 'error');
                              return error;
                            }
                            pushToast(toast, 'success');
                            return null;
                          }
                        : undefined
                    }
                  />
                </div>
              ))}
            </div>

            <div className="ember-card p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 space-y-3">
                <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                  Fact-Checked Brief
                </h3>
                <ul className="space-y-2 text-sm text-[var(--color-on-surface-variant)] leading-6 list-disc pl-5">
                  {script.researchBullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              </div>
              <div className="lg:col-span-5 space-y-4 border-t lg:border-t-0 lg:border-l border-[var(--color-outline-variant)] pt-4 lg:pt-0 lg:pl-6">
                <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                  2B. Key Learning Pearls
                </h3>
                {script.learningPearls.map((pearl, idx) => (
                  <div
                    key={idx}
                    className="pb-3 last:pb-0 border-b last:border-b-0 border-[var(--color-outline-variant)]"
                  >
                    <span className="ember-badge ember-badge-neutral">{pearl.kind}</span>
                    <p className="mt-2 text-sm text-[var(--color-on-surface)] leading-5">
                      {pearl.text}
                    </p>
                  </div>
                ))}
              </div>
            </div>
            <ScriptTuningPanel
              draft={draft}
              onDraftChange={onDraftChange}
              scriptProvider={scriptProvider}
              disabled={isGenerating}
              hasScript={true}
              onRegenerate={onGenerateScript}
            />
          </section>

          {/* 2C. Payoff-First & Send Trigger + 3 Hook Variants */}
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                2C. Payoff-First Architecture & 3 Hook Variants [TEST]
              </h2>
              <span className="text-xs text-[var(--color-on-surface-variant)]">
                Click any variant to swap Beat 1 voiceover
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="ember-card p-6">
                <p className="ember-overline text-[var(--color-on-surface-variant)]">
                  Payoff Promised & Delivered (Generate payoff first)
                </p>
                <p className="mt-2 text-base text-[var(--color-on-surface)] leading-6">
                  {script.payoffStatement}
                </p>
              </div>
              <div className="ember-card p-6">
                <p className="ember-overline text-[var(--color-primary-strong)]">
                  Spoken Send Trigger (Instagram Sends ÷ Reach lever)
                </p>
                <p className="mt-2 text-base font-semibold text-[var(--color-on-surface)] leading-6">
                  “{script.sendTriggerLine}”
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {script.hookVariants.map((variant) => {
                const selected = script.selectedHookId === variant.id;
                return (
                  <button
                    key={variant.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectHook(variant.id)}
                    className={`text-left p-6 cursor-pointer ${
                      selected ? 'ember-card-selected' : 'ember-card-interactive'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                        {variant.label}
                      </span>
                      {selected && (
                        <span className="ember-badge ember-badge-brand shrink-0">Active</span>
                      )}
                    </div>
                    <p className="mt-2 text-sm text-[var(--color-on-surface)] leading-5">
                      “{variant.line}”
                    </p>
                    <p className="mt-2 text-xs text-[var(--color-on-surface-variant)]">
                      {variant.visualCue}
                    </p>
                  </button>
                );
              })}
            </div>

            <Stage2HookComparison
              variants={script.hookVariants}
              selectedHookId={script.selectedHookId}
              targetWpm={script.targetWpm}
              banList={banList}
              onSelectHook={handleSelectHook}
            />
          </section>

          {/* 2D. Editable Timed Voiceover Script */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  2D. Timed Voiceover Script
                </h2>
                {metrics && (
                  <p className="text-xs ember-data text-[var(--color-on-surface-variant)] mt-1">
                    {metrics.totalWords} words · Target {script.targetWpm} WPM · Spoken ~
                    {metrics.spokenDurationSec}s · Timeline {metrics.timelineDurationSec}s
                  </p>
                )}
              </div>

              {bannedHits.length > 0 && (
                <span className="ember-badge ember-badge-error">
                  Ban-list hit: {bannedHits.join(', ')}
                </span>
              )}
            </div>

            {/* Proportional Timeline Bar */}
            <div className="ember-card p-4">
              <div className="flex h-7 rounded-[var(--radius-md)] overflow-hidden gap-0.5">
                {script.beats.map((beat, idx) => {
                  const total = Math.max(metrics?.timelineDurationSec ?? 30, 1);
                  const pct = Math.max(8, ((beat.endSec - beat.startSec) / total) * 100);
                  return (
                    <div
                      key={beat.id}
                      style={{ width: `${pct}%` }}
                      className={`${
                        BEAT_TIMELINE_CLASSES[idx % BEAT_TIMELINE_CLASSES.length]
                      } px-2 flex items-center justify-center text-xs font-semibold truncate`}
                      title={`${beat.startSec}s–${beat.endSec}s · ${beat.beatLabel}`}
                    >
                      {beat.beatLabel}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Editable Beat Rows */}
            <div className="ember-card divide-y divide-[var(--color-outline-variant)]">
              {script.beats.map((beat) => (
                <div
                  key={beat.id}
                  className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
                >
                  <div className="lg:col-span-3 space-y-1">
                    <div className="ember-data text-sm font-semibold text-[var(--color-primary-strong)]">
                      0:{String(Math.floor(beat.startSec)).padStart(2, '0')}–0:
                      {String(Math.floor(beat.endSec)).padStart(2, '0')}
                    </div>
                    <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                      {beat.beatLabel}
                    </p>
                    <p className="text-xs text-[var(--color-on-surface-variant)]">
                      {[
                        beat.isProofShot ? 'Proof <5s' : null,
                        beat.opensLoop ? 'Opens loop' : null,
                        beat.closesLoop ? 'Closes loop' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Body beat'}
                    </p>
                  </div>
                  <div className="lg:col-span-9">
                    <label htmlFor={`vo-${beat.id}`} className="sr-only">
                      Voiceover for {beat.beatLabel}
                    </label>
                    <textarea
                      id={`vo-${beat.id}`}
                      rows={2}
                      value={beat.voiceover}
                      onChange={(e) => handleEditBeat(beat.id, 'voiceover', e.target.value)}
                      className="field-textarea"
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Video Style Selector (bottom of Section 2D — feeds Export Manifest & Stage 3D) */}
            <div
              id="stage2-video-style"
              ref={videoStyleRef}
              data-testid="stage2-video-style"
              className="ember-card p-6 space-y-3"
            >
              <div>
                <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                  Video Style Direction
                </h3>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                  Sets the visual look compiled into the Export Manifest and used when Stage 3D generates video clips.
                </p>
              </div>
              <VisualStylePicker
                library={styleLibrary}
                value={savedVideoStyle}
                onChange={onVideoStyleChange}
                locked={hasRunningClips}
              />
            </div>
          </section>

          {/* Learned Hook Formulas fed back from Stage 5 */}
          {learnedHooks.length > 0 && (
            <section className="ember-card p-6">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                Winning Hook Formulas (Routed from Stage 5 Telemetry)
              </h2>
              <div className="mt-4 divide-y divide-[var(--color-outline-variant)]">
                {learnedHooks.map((h) => (
                  <div
                    key={h.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                  >
                    <span className="text-[var(--color-on-surface)] font-medium">“{h.formula}”</span>
                    <span className="ember-data text-xs text-[var(--color-on-surface-variant)] whitespace-nowrap">
                      {h.bestPillars} · {h.winMetric}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Stage 2 Bottom Next-Action Footer */}
          <footer
            data-testid="stage2-next-bar"
            className="pt-6 border-t border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <div>
                <p className="ember-overline text-[var(--color-on-surface-variant)]">Next step · Stage 3</p>
                {metrics && (
                  <p className="mt-0.5 text-sm text-[var(--color-on-surface)] ember-data">
                    {metrics.totalWords} words · ~{metrics.spokenDurationSec}s spoken · Timeline {metrics.timelineDurationSec}s
                  </p>
                )}
              </div>
              {bannedHits.length > 0 && (
                <span className="ember-badge ember-badge-error">
                  Ban-list hit: {bannedHits.join(', ')}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                data-testid="stage2-export-manifest"
                onClick={() => setManifestModalOpen(true)}
                className="btn btn-outline shrink-0"
              >
                <FileText className="size-4" aria-hidden="true" />
                Export Manifest
              </button>
              <button
                type="button"
                onClick={onProceedToStage3}
                className="btn btn-primary shrink-0"
              >
                Handoff to Stage 3 Animator
                <ArrowRight className="size-4" />
              </button>
            </div>
          </footer>

          <Stage2ManifestModal
            open={manifestModalOpen}
            topic={topic}
            pillar={pillar}
            format={format}
            script={script}
            videoStyle={effectiveVideoStyle}
            draft={draft}
            learnedHooks={learnedHooks}
            banList={banList}
            bannedHits={bannedHits}
            onClose={() => setManifestModalOpen(false)}
          />
        </>
      )}
    </div>
  );
}
