import { SceneClipControls } from './SceneClipControls';
import type { ProductionRouting } from '../types/admin';
import { useEffect, useRef } from 'react';
import {
  Loader2,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Trash2,
} from 'lucide-react';
import type {
  LearnedVisualTemplate,
  ProductionRun,
  SceneVisualTemplate,
  Stage3StoryboardOutput,
  StoryboardScene,
  TopicItem,
} from '../types/pipeline';
import { renderVideoFrame } from '../utils/canvasRenderer';
import { ensureBrandFonts } from '../utils/fonts';
import { externalMasterStillUrl } from '../utils/productionRun';
import { SceneLabelFields } from './SceneLabelFields';
import type { ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { ApprovalChainSummary } from './ApprovalChain';
import {
  CriticDiffReview,
  type AppliedCriticReceipt,
  type PendingCriticProposal,
} from './CriticDiffReview';
import type { SceneClipView, TopicProvenance } from '../types/provenance';
import { CHARACTERS_MAX, type VisualStyleSnapshot } from '../types/visualStyle';
import { VideoGenerationPanel } from './VideoGenerationPanel';
import { useVisualStyles } from '../hooks/useVisualStyles';
import { defaultStyleOf } from '../data/visualStyles';

interface Stage3AnimatorProps {
  sceneClipProvider?: ProductionRouting['sceneClips'];
  topic: TopicItem;
  run?: ProductionRun;
  learnedTemplates: LearnedVisualTemplate[];
  isGeneratingStoryboard: boolean;
  isRunningCritic: boolean;
  error: ErrorNotice | null;
  onGenerateStoryboard: () => void;
  /** Sets the style the video is generated in; the storyboard itself is not affected. */
  onVideoStyleChange: (style: VisualStyleSnapshot) => void;
  /** Saves pending edits; rejects when the server does not have them. */
  onFlushWorkspace: () => Promise<void>;
  onRefreshProvenance: () => void;
  onRunCriticGate: () => void;
  onApproveStoryboard: () => void;
  provenance?: TopicProvenance | null;
  approving?: boolean;
  onUpdateStoryboard: (storyboard: Stage3StoryboardOutput) => void;
  onProceedToStage4: () => void;
  pendingCriticProposal?: PendingCriticProposal | null;
  criticReceipt?: AppliedCriticReceipt | null;
  onApplyCriticProposal?: (keptSceneNumbers: number[]) => void;
  onDiscardCriticProposal?: () => void;
  onUndoCriticReceipt?: () => void;
  onDismissCriticReceipt?: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

const TEMPLATE_OPTIONS: { value: SceneVisualTemplate; label: string }[] = [
  { value: 'checkout-vault', label: 'Checkout Vault Morph' },
  { value: 'stacked-fee-comparison', label: 'Stacked Fee Comparison' },
  { value: 'price-tag-slice', label: 'Price Tag Slice + Cart' },
  { value: 'calendar-late-fee', label: 'Calendar Late Fee Stamp' },
  { value: 'checkout-loop', label: 'Checkout Loop CTA' },
  { value: 'compound-curve', label: 'Compound Growth Curve' },
  { value: 'split-comparison', label: 'Two-Row Split Compare' },
  { value: 'metric-callout', label: 'Bold Metric Spotlight' },
];

/* Isolated 9:16 Video Output Brand Visual Bible reference swatches (separate from Studio UI tokens) */
const VIDEO_BIBLE_SWATCHES = [
  { hex: '#0E1117', label: 'Deep Charcoal', role: 'Video canvas' },
  { hex: '#00F5A0', label: 'Mint Green', role: 'Money & growth' },
  { hex: '#FF4D6D', label: 'Electric Coral', role: 'Traps & fees' },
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

function SceneThumbnail({
  scene,
  topicTitle,
  stillUrl,
  clip,
}: {
  scene: StoryboardScene;
  topicTitle: string;
  stillUrl: string | null;
  clip?: SceneClipView;
}) {
  // Only a clip made from this scene as it is now replaces its drawing; otherwise a new storyboard would show old video.
  if (clip?.downloadUrl && clip.state === 'current') {
    return (
      <video
        key={clip.versionId}
        src={`${clip.downloadUrl}#t=0.5`}
        controls
        playsInline
        preload="metadata"
        data-testid={`scene-video-${scene.sceneNumber}`}
        aria-label={`Video for scene ${scene.sceneNumber}`}
        className={`w-[152px] h-[270px] rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover shadow-[var(--shadow-2)] shrink-0`}
      />
    );
  }
  if (!stillUrl) return <SceneThumbnailCanvas scene={scene} topicTitle={topicTitle} />;
  return (
    <video
      key={stillUrl}
      src={stillUrl}
      muted
      playsInline
      preload="metadata"
      aria-label={`Scene ${scene.sceneNumber} from the uploaded video`}
      className="w-[152px] h-[270px] rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover shadow-[var(--shadow-2)] shrink-0"
    />
  );
}

export function Stage3Animator({
  sceneClipProvider,
  topic,
  run,
  learnedTemplates,
  isGeneratingStoryboard,
  isRunningCritic,
  error,
  onGenerateStoryboard,
  onVideoStyleChange,
  onFlushWorkspace,
  onRefreshProvenance,
  onRunCriticGate,
  onApproveStoryboard,
  provenance = null,
  approving = false,
  onUpdateStoryboard,
  onProceedToStage4,
  pendingCriticProposal = null,
  criticReceipt = null,
  onApplyCriticProposal,
  onDiscardCriticProposal,
  onUndoCriticReceipt,
  onDismissCriticReceipt,
  onDeleteTopic,
}: Stage3AnimatorProps) {
  const storyboard = run?.stage3;
  const clips = provenance && run && provenance.topicId === run.topicId ? provenance.visuals?.clips ?? [] : null;
  const generatesVideo = sceneClipProvider === 'omni';
  const styleLibrary = useVisualStyles();
  const videoStyle = run?.stage4?.videoStyle ?? null;
  // Fixes the default style on the video when it is first generated, so changing the default later leaves it alone.
  const prepareVideo = async () => {
    if (!videoStyle && styleLibrary.styles) {
      const { id, name, prompt } = defaultStyleOf(styleLibrary.styles);
      onVideoStyleChange({ id, name, prompt });
    }
    await onFlushWorkspace();
  };
  const allClipsReady = storyboard !== undefined && storyboard.scenes.every((s) => clips?.some((c) => c.sceneNumber === s.sceneNumber && c.state === 'current'));
  const hasScript = Boolean(run?.stage2?.beats?.length);
  // Shown as approved only when the workspace status (written only by the server's approval route) AND, once loaded,
  // this topic's approval ledger agree (P3 CR-01). Either one saying otherwise offers the approve action again.
  const storyboardNode = provenance && run && provenance.topicId === run.topicId
    ? provenance.chain.find((n) => n.stage === 'storyboard')
    : undefined;
  const isApproved = storyboard?.verificationStatus === 'approved' && (!storyboardNode || storyboardNode.state === 'approved');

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
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 3 · AI Animator & Verification Gate
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Storyboard & Critic Gate
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Turns the Stage 2 script into a 2.5D storyboard, checks it with an automated critic, then generates the video in the style you choose.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {storyboard && (
            <>
              <button
                type="button"
                onClick={onGenerateStoryboard}
                disabled={!hasScript || isGeneratingStoryboard}
                aria-busy={isGeneratingStoryboard}
                className="btn btn-outline"
              >
                {isGeneratingStoryboard ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                Regenerate storyboard
              </button>

              <button
                type="button"
                onClick={onRunCriticGate}
                disabled={isRunningCritic}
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

          {onDeleteTopic && (
            <button
              type="button"
              onClick={() => onDeleteTopic(topic)}
              disabled={isGeneratingStoryboard || isRunningCritic}
              className="btn btn-outline text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 hover:border-[var(--color-error)]/40"
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Delete topic
            </button>
          )}
        </div>
      </div>

      {/* 3A. Isolated 9:16 Video Output Brand Visual Bible Strip */}
      <section className="ember-card p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
              3A. Video Output Brand Visual Bible
            </h2>
            <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
              Isolated 9:16 motion-graphics output palette · Safe zone x 90–990 px, y 270–1250 px · Captions y 950–1250 px
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {VIDEO_BIBLE_SWATCHES.map((swatch) => (
              <div key={swatch.hex} className="flex items-center gap-2">
                <span
                  style={{ backgroundColor: swatch.hex }}
                  className="w-4 h-4 rounded-[var(--radius-sm)] border border-[var(--color-outline)] shrink-0"
                />
                <div className="leading-tight">
                  <span className="text-[var(--color-on-surface)] font-medium">{swatch.label}</span>
                  <code className="font-mono text-[11px] text-[var(--color-on-surface-variant)] ml-1.5">
                    {swatch.hex}
                  </code>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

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
            AI Animator will map each script beat to Brand Visual Bible vector templates, kinetic overlays, SFX cues, and asset prompts.
          </p>
          <button
            type="button"
            onClick={onGenerateStoryboard}
            className="btn btn-primary mt-6"
          >
            Compile storyboard from Stage 2 script
          </button>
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

          {/* 3B. Scene-by-Scene Storyboard */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                3B. Scene-by-Scene Storyboard ({storyboard.scenes.length} scenes)
              </h2>
              <span className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                Avg{' '}
                {(
                  storyboard.scenes.reduce((a, s) => a + (s.endSec - s.startSec), 0) /
                  Math.max(storyboard.scenes.length, 1)
                ).toFixed(1)}
                s / scene
              </span>
            </div>

            {generatesVideo && (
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
                  New for each video. Sent with every scene so people look the same throughout; changing it puts all of this video&apos;s clips out of date.
                </p>
              </div>
            )}

            <div className="space-y-4">
              {storyboard.scenes.map((scene) => (
                <article
                  key={scene.sceneNumber}
                  className="ember-card p-6 flex flex-col md:flex-row gap-6"
                >
                  <div className="flex flex-col items-center gap-2 shrink-0">
                    <SceneThumbnail
                      scene={scene}
                      topicTitle={topic.title}
                      stillUrl={externalMasterStillUrl(
                        run,
                        scene.startSec + (scene.endSec - scene.startSec) * 0.65,
                        storyboard.scenes,
                        provenance,
                      )}
                      clip={clips?.find((c) => c.sceneNumber === scene.sceneNumber)}
                    />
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
                          value={scene.visualTemplate}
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

                    {sceneClipProvider && sceneClipProvider !== 'studio' && (
                      <SceneClipControls
                        key={`${topic.topicCode}-${scene.sceneNumber}`}
                        topicId={topic.id}
                        topicCode={topic.topicCode}
                        scene={scene}
                        provider={sceneClipProvider}
                        approved={isApproved}
                        staleClip={clips?.find((c) => c.sceneNumber === scene.sceneNumber && c.state === 'stale')}
                        hasVideo={clips?.some((c) => c.sceneNumber === scene.sceneNumber && c.state !== 'preview')}
                        onFlush={generatesVideo ? prepareVideo : onFlushWorkspace}
                        onReused={onRefreshProvenance}
                      />
                    )}

                    {scene.revisionNote && (
                      <p className="text-xs text-[var(--color-primary-strong)] font-medium">
                        {scene.revisionNote}
                      </p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* 3C. Verification and Refinement Gate */}
          <section className="ember-card p-6 space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                3C. Verification &amp; Refinement Gate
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
                      : 'Draft — pending critic audit'}
                </span>
              </div>
              {provenance && <ApprovalChainSummary provenance={provenance} />}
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

          {generatesVideo && (
            <VideoGenerationPanel key={topic.id} topicId={topic.id} scenes={storyboard.scenes} clips={clips} approved={isApproved}
              styles={styleLibrary} style={videoStyle} onStyleChange={onVideoStyleChange} onFlush={prepareVideo} onReused={onRefreshProvenance} />
          )}

          {/* Stage 3 Bottom Next-Action Footer */}
          <footer
            data-testid="stage3-next-bar"
            className="pt-6 border-t border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <p className="ember-overline text-[var(--color-on-surface-variant)]">Next step · Stage 4</p>
              <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-on-surface)]">
                <span className="ember-data font-medium">{storyboard.scenes.length} scenes ready</span>
                <span className="text-[var(--color-outline)]" aria-hidden="true">·</span>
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
                      : 'Draft — pending approval'}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!isApproved && (
                <button
                  type="button"
                  onClick={onApproveStoryboard}
                  disabled={approving}
                  aria-busy={approving}
                  className="btn btn-primary"
                >
                  <CheckCircle2 className="size-4" />
                  Approve storyboard
                </button>
              )}
              <button
                type="button"
                onClick={onProceedToStage4}
                className={isApproved && (!generatesVideo || allClipsReady) ? 'btn btn-primary' : 'btn btn-secondary'}
              >
                Open Stage 4 Producer
                <ArrowRight className="size-4" />
              </button>
            </div>
          </footer>
        </>
      )}
    </div>
  );
}
