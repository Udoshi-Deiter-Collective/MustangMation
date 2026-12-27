import { convertStoryboard } from '../utils/convertStoryboard';
import { ClaimsCheck } from './ClaimsCheck';
import { STAGE_PAGE, StageActionBar, StageActionButton } from './StageActionBar';
import { StageMenu } from './StageMenu';
import { currentTemplateId } from '../data/visualTemplates';
import { stage3Action } from '../utils/stageActions';
import { StoryboardGrid } from './StoryboardGrid';
import { useEffect, useRef, useState } from 'react';
import {
  Loader2,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  AlertTriangle,
  Trash2,
} from 'lucide-react';
import type {
  LearnedVisualTemplate,
  ProductionRun,
  SceneVisualTemplate,
  Stage3StoryboardOutput,
  StoryboardScene,
  TopicItem,
  PictureKind,
} from '../types/pipeline';
import { renderVideoFrame } from '../utils/canvasRenderer';
import { ensureBrandFonts } from '../utils/fonts';
import { SceneLabelFields } from './SceneLabelFields';
import type { ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { StoryboardApprovalSummary } from './StoryboardApproval';
import {
  CriticDiffReview,
  type AppliedCriticReceipt,
  type PendingCriticProposal,
} from './CriticDiffReview';
import type { ClaimsDecision, TopicProvenance } from '../types/provenance';
import { NO_VIDEO_PROVIDERS, type VideoProviderReadiness, type VideoProviderId } from '../utils/wholeVideo';
import { CHARACTERS_MAX, type VisualStyleSnapshot } from '../types/visualStyle';
import { EarlierSceneClips } from './EarlierSceneClips';
import { VideoPreviewPanel } from './VideoPreviewPanel';
import { WholeVideoPanel } from './WholeVideoPanel';
import type { VisualStyles } from '../hooks/useVisualStyles';
import { defaultStyleOf } from '../data/visualStyles';
import { runVideoStyle } from '../utils/productionRun';

interface Stage3AnimatorProps {
  /** Which providers can make a whole video; undefined until the settings load. */
  videoProviders?: VideoProviderReadiness;
  preferredVideoProvider?: VideoProviderId | null;
  topic: TopicItem;
  run?: ProductionRun;
  learnedTemplates: LearnedVisualTemplate[];
  isGeneratingStoryboard: boolean;
  isRunningCritic: boolean;
  error: ErrorNotice | null;
  onGenerateStoryboard: (panelCount?: number) => void;
  styleLibrary: VisualStyles;
  /** Sets the style the video is generated in; the storyboard itself is not affected. */
  onVideoStyleChange: (style: VisualStyleSnapshot) => void;
  /** Opens Stage 2D scrolled to the Video Style selector. */
  onOpenStage2Style: () => void;
  /** Saves pending edits; rejects when the server does not have them. */
  onFlushWorkspace: () => Promise<void>;
  onRefreshWorkspace: () => void;
  onRefreshProvenance: () => void;
  onRunCriticGate: () => void;
  /** `thenContinue` opens Stage 4 once the server has recorded the approval. */
  onApproveStoryboard: (opts?: { thenContinue?: boolean }) => void;
  provenance?: TopicProvenance | null;
  onDecideClaims: (decision: ClaimsDecision, revision: string) => Promise<void>;
  approving?: boolean;
  onUpdateStoryboard: (storyboard: Stage3StoryboardOutput) => void;
  onProceedToStage4: () => void;
  onBack: () => void;
  pendingCriticProposal?: PendingCriticProposal | null;
  criticReceipt?: AppliedCriticReceipt | null;
  onApplyCriticProposal?: (keptSceneNumbers: number[]) => void;
  onDiscardCriticProposal?: () => void;
  onUndoCriticReceipt?: () => void;
  onDismissCriticReceipt?: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

const TEMPLATE_OPTIONS: { value: SceneVisualTemplate; label: string }[] = [
  { value: 'reveal-card', label: 'Reveal Card' },
  { value: 'stacked-comparison', label: 'Stacked Comparison' },
  { value: 'four-parts', label: 'Four Equal Parts' },
  { value: 'calendar-highlight', label: 'Calendar Highlight' },
  { value: 'replay-loop', label: 'End Button' },
  { value: 'growth-curve', label: 'Growth Curve' },
  { value: 'split-comparison', label: 'Two-Row Split Compare' },
  { value: 'metric-callout', label: 'Bold Metric Spotlight' },
];

/* Isolated 9:16 Video Output Brand Visual Bible reference swatches (separate from Studio UI tokens) */
const VIDEO_BIBLE_SWATCHES = [
  { hex: '#0E1117', label: 'Deep Charcoal', role: 'Video canvas' },
  { hex: '#00F5A0', label: 'Mint Green', role: 'Progress & highlights' },
  { hex: '#FF4D6D', label: 'Electric Coral', role: 'Alerts & contrast' },
  { hex: '#FFFFFF', label: 'Pure White', role: 'Kinetic type' },
];

function SceneThumbnailCanvas({ scene, topicTitle }: { scene: StoryboardScene; topicTitle: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const midTime = scene.startSec + (scene.endSec - scene.startSec) * 0.65;
    let active = true;
    // Wait for the bundled brand fonts so the thumbnail matches the render; draws with the fallback if they fail.
    void ensureBrandFonts().then(() => {
      if (!active) return;
      renderVideoFrame(ctx, {
        scenes: [scene],
        timeSec: midTime,
        topicTitle,
        overlay: 'none',
        includeBrandMark: false,
      });
    });
    return () => { active = false; };
  }, [scene, topicTitle]);

  return (
    <canvas
      ref={canvasRef}
      width={270}
      height={480}
      className="w-[152px] h-[270px] rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-2)] shrink-0"
    />
  );
}

export function Stage3Animator({
  videoProviders,
  preferredVideoProvider = null,
  topic,
  run,
  learnedTemplates,
  isGeneratingStoryboard,
  isRunningCritic,
  error,
  onGenerateStoryboard,
  styleLibrary,
  onVideoStyleChange,
  onOpenStage2Style,
  onFlushWorkspace,
  onRefreshProvenance,
  onRunCriticGate,
  onRefreshWorkspace,
  onApproveStoryboard,
  provenance = null,
  onDecideClaims,
  approving = false,
  onUpdateStoryboard,
  onProceedToStage4,
  onBack,
  pendingCriticProposal = null,
  criticReceipt = null,
  onApplyCriticProposal,
  onDiscardCriticProposal,
  onUndoCriticReceipt,
  onDismissCriticReceipt,
  onDeleteTopic,
}: Stage3AnimatorProps) {
  const storyboard = run?.stage3;
  const [count,setCount] = useState<number>();
  const [illustrating,setIllustrating] = useState(false);
  const conversion = storyboard && convertStoryboard(storyboard.scenes, count ?? (run?.format === 'crosspost-65s' ? 8 : 6));
  const incomplete = storyboard?.scenes.some(s=>s.panel || s.pictorial) && storyboard.scenes.some(s=>!s.panel);
  const runProvenance = provenance && run && provenance.topicId === run.topicId ? provenance : null;
  const topicVisuals = runProvenance?.visuals;
  const videoTakes = runProvenance ? topicVisuals?.videoTakes ?? [] : null;
  // From the stored versions, not the clips of the current scenes, so none is lost when a scene was removed.
  const earlierClips = provenance?.topicId === topic.id
    ? provenance.versions.filter((v) => v.kind === 'clip' && (v.status === 'active' || v.status === 'superseded'))
    : [];
  const videoStyle = runVideoStyle(run);
  // Fixes the default style on the video when it is first generated, so changing the default later leaves it alone.
  const prepareVideo = async () => {
    if (!videoStyle && styleLibrary.styles) {
      const { id, name, prompt } = defaultStyleOf(styleLibrary.styles);
      onVideoStyleChange({ id, name, prompt });
    }
    await onFlushWorkspace();
  };
  const videoReady = videoTakes?.some((t) => t.selected && t.state === 'current') === true;
  const hasScript = Boolean(run?.stage2?.beats?.length);
  // Shown as approved only when the workspace status (written only by the server's approval route) AND, once loaded,
  // this topic's approval ledger agree (P3 CR-01). Either one saying otherwise offers the approve action again.
  const storyboardNode = runProvenance?.chain.find((n) => n.stage === 'storyboard');
  const isApproved = storyboard?.verificationStatus === 'approved' && (!storyboardNode || storyboardNode.state === 'approved');

  const next = stage3Action({
    hasScript,
    sceneCount: storyboard?.scenes.length ?? 0,
    busy: isGeneratingStoryboard || isRunningCritic || illustrating,
    approving,
    approved: isApproved,
    openFlags: storyboard?.criticFlags.filter((f) => !f.resolved).length ?? 0,
    // After approval both production styles use the same confirmation in Video Studio.
    generatesVideo: false,
    videoReady,
  });
  const runNext = () => {
    switch (next.kind) {
      case 'write-script': return onBack();
      case 'create': return onGenerateStoryboard(count);
      case 'approve': return onApproveStoryboard();
      case 'approve-continue': return onApproveStoryboard({ thenContinue: true });
      case 'continue': return onProceedToStage4();
      case 'busy': return undefined;
    }
  };

  const handleSceneChange = (
    sceneNumber: number,
    field: keyof StoryboardScene,
    value: string | boolean,
  ) => {
    if (!storyboard) return;
    const nextScenes = storyboard.scenes.map((s) =>
      s.sceneNumber === sceneNumber ? { ...s, [field]: value } : s,
    );
    onUpdateStoryboard({ ...storyboard, scenes: nextScenes });
  };

  const handleToggleFlag = (flagId: string) => {
    if (!storyboard) return;
    const nextFlags = storyboard.criticFlags.map((f) =>
      f.id === flagId ? { ...f, resolved: !f.resolved } : f,
    );
    const allResolved = nextFlags.every((f) => f.resolved);
    // Resolving flags never approves by itself; approval is an explicit, recorded action.
    const verificationStatus = !allResolved
      ? 'revision_requested'
      : storyboard.verificationStatus === 'approved'
        ? 'approved'
        : 'draft';
    onUpdateStoryboard({
      ...storyboard,
      criticFlags: nextFlags,
      verificationStatus,
    });
  };

  return (
    <div className={STAGE_PAGE}>
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 3 · Visual direction
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Storyboard
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Review the story as a whole. Select a panel to change its image, narration or camera movement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="flex gap-2 items-center text-sm">Panels
            <select className="field-select" value={count ?? ''} onChange={e=>setCount(Number(e.target.value)||undefined)} disabled={illustrating || isGeneratingStoryboard}>
              <option value="">Auto</option>
              {[6,7,8].map(n=><option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {storyboard && (
            <>
              <button
                type="button"
                onClick={()=>onGenerateStoryboard(count)}
                disabled={!hasScript || isGeneratingStoryboard || illustrating || storyboard.scenes.some(s=>s.locked)}
                aria-busy={isGeneratingStoryboard}
                className="btn btn-outline"
              >
                {isGeneratingStoryboard ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                Rewrite storyboard
              </button>

              <button
                type="button"
                onClick={onRunCriticGate}
                disabled={isRunningCritic || illustrating}
                aria-busy={isRunningCritic}
                className="btn btn-secondary"
              >
                {isRunningCritic ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <ShieldCheck className="size-4" />
                )}
                Run AI Critic & refine
              </button>
            </>
          )}

          <StageMenu
            items={onDeleteTopic ? [{ label: 'Delete topic', icon: Trash2, onSelect: () => onDeleteTopic(topic), disabled: isGeneratingStoryboard || isRunningCritic, destructive: true }] : []}
          />
        </div>
      </div>

      <details className="ember-card p-5">
        <summary className="cursor-pointer text-sm font-semibold text-[var(--color-on-surface)]">3A. Video colors and safe zones</summary>
        <p className="text-xs text-[var(--color-on-surface-variant)] mt-3">
          Safe zone x 90–990 px, y 270–1250 px · Captions y 950–1250 px
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
          {VIDEO_BIBLE_SWATCHES.map((swatch) => (
            <div key={swatch.hex} className="flex items-center gap-2">
              <span
                style={{ backgroundColor: swatch.hex }}
                className="w-4 h-4 rounded-[var(--radius-sm)] border border-[var(--color-outline)] shrink-0"
              />
              <span className="text-[var(--color-on-surface)] font-medium">{swatch.label}</span>
              <code className="font-mono text-[11px] text-[var(--color-on-surface-variant)]">{swatch.hex}</code>
            </div>
          ))}
        </div>
      </details>

      {error && (
        <div role="alert" data-testid="stage-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Animator request failed</p>
            <p className="text-xs mt-0.5">{error.message}</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
          </div>
        </div>
      )}

      {!hasScript && (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Stage 2 script required first
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
            Generate or edit the voiceover script in Stage 2 before compiling a storyboard for Topic{' '}
            <span className="ember-data">#{topic.topicCode}</span>.
          </p>
        </div>
      )}

      {hasScript && !storyboard && !isGeneratingStoryboard && (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Ready to compile the storyboard
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            Create a six to eight panel board, then upload or generate the illustrations. You approve the complete board once.
          </p>
        </div>
      )}

      {(isGeneratingStoryboard || isRunningCritic) && (
        <div className="ember-card p-12 text-center space-y-3" role="status">
          <Loader2 className="size-6 text-[var(--color-primary-strong)] animate-spin mx-auto" />
          <p className="text-base font-semibold text-[var(--color-on-surface)]">
            {isRunningCritic
              ? 'Critic Agent auditing mobile legibility, trademarks, and safe zones…'
              : 'Compiling scenes and on-screen text…'}
          </p>
        </div>
      )}

      {storyboard && !isGeneratingStoryboard && !isRunningCritic && (
        <>
          {(pendingCriticProposal || criticReceipt) && onApplyCriticProposal && onDiscardCriticProposal && onUndoCriticReceipt && onDismissCriticReceipt && (
            <CriticDiffReview
              proposal={pendingCriticProposal}
              receipt={criticReceipt}
              onApply={onApplyCriticProposal}
              onDiscardAll={onDiscardCriticProposal}
              onUndoApplied={onUndoCriticReceipt}
              onDismissReceipt={onDismissCriticReceipt}
            />
          )}

          <section className="space-y-4">
            <h2 className="text-xl font-semibold">Storyboard · {storyboard.scenes.length} panels</h2>
            {storyboard.scenes.length >= 6 && storyboard.scenes.length <= 8 ?
              <StoryboardGrid key={topic.id} scenes={storyboard.scenes} topicCode={topic.topicCode}
                direction={[topic.title, storyboard.characters, videoStyle?.prompt].filter(Boolean).join(' • ')}
                onBusy={setIllustrating}
                onChange={scenes=>onUpdateStoryboard({...storyboard,scenes,verificationStatus:'draft'})}
                fallback={scene=><SceneThumbnailCanvas scene={scene} topicTitle={topic.title}/>} />
              : <div className="space-y-2">
                  <p>This saved board uses the earlier format. You can keep editing below or rewrite it.</p>
                  {conversion && <button type="button" className="btn btn-outline" disabled={isGeneratingStoryboard}
                    onClick={() => {
                      if (!window.confirm('Replace this board with a new draft? This keeps the narration, resets approval and clears old review flags.')) return;
                      onUpdateStoryboard({...storyboard, generatedAt:new Date().toISOString(), verificationStatus:'draft',
                        scenes:conversion, criticFlags:[]});
                    }}>
                    Convert to {conversion.length} panels for free
                  </button>}
                </div>}
            <details className="space-y-4" open={storyboard.scenes.length < 6 || storyboard.scenes.length > 8}>
              <summary className="cursor-pointer font-semibold">Advanced storyboard controls</summary>
              <fieldset className="space-y-4" disabled={illustrating}>
            <div className="ember-card p-6">
              <label htmlFor="storyboard-characters" className="field-label text-xs mb-1">Characters</label>
              <textarea
                id="storyboard-characters"
                rows={3}
                maxLength={CHARACTERS_MAX}
                value={storyboard.characters ?? ''}
                onChange={(e) => onUpdateStoryboard({ ...storyboard, characters: e.target.value })}
                placeholder="Nobody appears in more than one scene."
                className="field-textarea text-sm"
              />
              <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                New for each video. Describes who appears, so they look the same throughout; changing it puts the generated video out of date.
              </p>
            </div>

            <div className="space-y-4">
              {storyboard.scenes.map((scene) => (
                <article
                  key={scene.sceneNumber}
                  className="ember-card p-6 flex flex-col md:flex-row gap-6"
                >
                  <div className="flex flex-col items-center gap-2 shrink-0">
                    <SceneThumbnailCanvas scene={scene} topicTitle={topic.title} />
                    <span className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                      Scene {scene.sceneNumber} · 0:{String(Math.floor(scene.startSec)).padStart(2, '0')}–0:
                      {String(Math.floor(scene.endSec)).padStart(2, '0')}
                    </span>
                  </div>

                  <div className="flex-1 min-w-0 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-sm">
                        <span className="ember-data font-semibold text-[var(--color-on-surface)]">
                          Scene {String(scene.sceneNumber).padStart(2, '0')}
                        </span>
                        <span className="text-[var(--color-outline)]" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs text-[var(--color-on-surface-variant)]">
                          {scene.hasFace ? 'Talking head' : 'Non-face 2.5D graphic'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`scene-tpl-${scene.sceneNumber}`}
                          className="text-xs font-semibold text-[var(--color-on-surface-variant)]"
                        >
                          Visual template
                        </label>
                        <select
                          id={`scene-tpl-${scene.sceneNumber}`}
                          value={currentTemplateId(scene.visualTemplate) ?? scene.visualTemplate}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'visualTemplate', e.target.value)
                          }
                          className="field-select w-auto min-h-[36px] py-1.5 text-xs"
                        >
                          {TEMPLATE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor={`scene-vo-${scene.sceneNumber}`}
                          className="field-label text-xs mb-1"
                        >
                          Voiceover
                        </label>
                        <textarea
                          id={`scene-vo-${scene.sceneNumber}`}
                          rows={2}
                          value={scene.voiceover}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'voiceover', e.target.value)
                          }
                          className="field-textarea text-sm"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`scene-action-${scene.sceneNumber}`}
                          className="field-label text-xs mb-1"
                        >
                          Visual action
                        </label>
                        <textarea
                          id={`scene-action-${scene.sceneNumber}`}
                          rows={2}
                          value={scene.visualAction}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'visualAction', e.target.value)
                          }
                          className="field-textarea text-sm"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor={`scene-kinetic-${scene.sceneNumber}`}
                          className="field-label text-xs mb-1"
                        >
                          Kinetic text overlay
                        </label>
                        <input
                          id={`scene-kinetic-${scene.sceneNumber}`}
                          type="text"
                          value={scene.kineticText}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'kineticText', e.target.value)
                          }
                          className="field-input font-semibold"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`scene-sfx-${scene.sceneNumber}`}
                          className="field-label text-xs mb-1"
                        >
                          Audio / SFX
                        </label>
                        <input
                          id={`scene-sfx-${scene.sceneNumber}`}
                          type="text"
                          value={scene.audioSfx}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'audioSfx', e.target.value)
                          }
                          className="field-input"
                        />
                      </div>
                    </div>

                    <SceneLabelFields
                      scene={scene}
                      onChange={(graphicLabels) => {
                        if (!storyboard) return;
                        onUpdateStoryboard({
                          ...storyboard,
                          scenes: storyboard.scenes.map((s) =>
                            s.sceneNumber === scene.sceneNumber ? { ...s, graphicLabels } : s,
                          ),
                        });
                      }}
                    />

                    {scene.revisionNote && (
                      <p className="text-xs text-[var(--color-primary-strong)] font-medium">
                        {scene.revisionNote}
                      </p>
                    )}
                  </div>
                </article>
              ))}
            </div>
              </fieldset>
            </details>
          </section>

          {run && storyboard.scenes.length > 0 && (
            <VideoPreviewPanel key={topic.id} topicCode={topic.topicCode} run={run} title={topic.title} refreshKey={provenance} />
          )}

          {/* 3C. Verification and Refinement Gate */}
          <section className="ember-card p-6 space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                3C. Critic notes and approval
              </h2>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--color-on-surface-variant)]">Status:</span>
                <span
                  className={`ember-badge ${
                    isApproved
                      ? 'ember-badge-success'
                      : storyboard.verificationStatus === 'revision_requested'
                        ? 'ember-badge-error'
                        : 'ember-badge-warning'
                  }`}
                >
                  {isApproved
                    ? 'Approved for Stage 4 production'
                    : storyboard.verificationStatus === 'revision_requested'
                      ? 'Revision requested'
                      : 'Draft — awaiting approval'}
                </span>
              </div>
              {isApproved && provenance && <StoryboardApprovalSummary provenance={provenance} />}
            </div>

            {storyboard.criticFlags.length > 0 && (
              <div className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
                {storyboard.criticFlags.map((flag) => (
                  <div
                    key={flag.id}
                    className="py-4 first:pt-4 last:pb-0 flex flex-col md:flex-row md:items-start justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`ember-badge ${
                            flag.resolved ? 'ember-badge-success' : 'ember-badge-error'
                          }`}
                        >
                          {flag.resolved ? 'Resolved' : 'Flag'}
                        </span>
                        <span className="font-semibold text-[var(--color-on-surface)]">
                          {flag.category}
                        </span>
                        <span className="text-[var(--color-outline)]" aria-hidden="true">
                          ·
                        </span>
                        <span className="ember-data text-[var(--color-on-surface-variant)]">
                          Scene {flag.sceneNumber}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--color-on-surface)]">{flag.issue}</p>
                      <p className="text-xs text-[var(--color-on-surface-variant)]">
                        <strong className="text-[var(--color-on-surface)] font-semibold">
                          Refinement:
                        </strong>{' '}
                        {flag.refinement}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleFlag(flag.id)}
                      className="btn btn-outline btn-sm shrink-0"
                    >
                      {flag.resolved ? 'Re-open flag' : 'Mark resolved'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <ClaimsCheck claims={provenance?.claims} onDecide={onDecideClaims} />

          {/* Learned Visual Templates from Stage 5 */}
          {learnedTemplates.length > 0 && (
            <section className="ember-card p-6">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                High-Performing Visual Templates (Routed from Stage 5)
              </h2>
              <div className="mt-4 divide-y divide-[var(--color-outline-variant)]">
                {learnedTemplates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                  >
                    <span className="font-semibold text-[var(--color-primary-strong)]">
                      {tpl.name}
                    </span>
                    <span className="text-[var(--color-on-surface-variant)]">
                      {tpl.description}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <details className="space-y-4"><summary className="cursor-pointer">Advanced film settings and earlier takes</summary>
            {videoProviders && (
              <WholeVideoPanel key={topic.id} topicId={topic.id} preferred={preferredVideoProvider} providers={videoProviders} scenes={storyboard.scenes} characters={storyboard.characters ?? ''} takes={videoTakes} inUse={topicVisuals?.mode === 'video'} approved={isApproved}
                styles={styleLibrary} style={videoStyle} onChangeStyleInStage2={onOpenStage2Style} onFlush={prepareVideo} onChanged={onRefreshProvenance} />
            )}
          </details>
        </>
      )}

      <EarlierSceneClips topicCode={topic.topicCode} clips={earlierClips} />

      <StageActionBar
        testId="stage3-next-bar"
        back={{ label: 'Script', onClick: onBack }}
        tone={next.tone}
        status={incomplete ? 'Finish the missing illustrations before approval.' : next.status}
      >
        <StageActionButton
          onClick={runNext}
          disabled={next.disabled || incomplete}
          aria-busy={next.kind === 'busy' || approving}
          className={next.quiet ? 'btn btn-outline' : 'btn btn-primary'}
        >
          {next.label}
          {['write-script', 'create', 'approve-continue', 'continue'].includes(next.kind) && <ArrowRight className="size-4" aria-hidden="true" />}
        </StageActionButton>
      </StageActionBar>
    </div>
  );
}
