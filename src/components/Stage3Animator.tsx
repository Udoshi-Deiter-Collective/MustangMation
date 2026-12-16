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
import { SceneLabelFields } from './SceneLabelFields';

interface Stage3AnimatorProps {
  sceneClipProvider?: ProductionRouting['sceneClips'];
  topic: TopicItem;
  run?: ProductionRun;
  learnedTemplates: LearnedVisualTemplate[];
  isGeneratingStoryboard: boolean;
  isRunningCritic: boolean;
  error: string | null;
  onGenerateStoryboard: () => void;
  onRunCriticGate: () => void;
  onApproveStoryboard: () => void;
  onUpdateStoryboard: (storyboard: Stage3StoryboardOutput) => void;
  onProceedToStage4: () => void;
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

function SceneThumbnailCanvas({ scene, topicTitle }: { scene: StoryboardScene; topicTitle: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const midTime = scene.startSec + (scene.endSec - scene.startSec) * 0.65;
    renderVideoFrame(ctx, {
      scenes: [scene],
      timeSec: midTime,
      topicTitle,
      overlay: 'none',
      includeBrandMark: false,
    });
  }, [scene, topicTitle]);

  return (
    <canvas
      ref={canvasRef}
      width={270}
      height={480}
      className="w-[152px] h-[270px] rounded-xl border border-white/[0.1] bg-[#0E1117] shrink-0"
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
  onRunCriticGate,
  onApproveStoryboard,
  onUpdateStoryboard,
  onProceedToStage4,
}: Stage3AnimatorProps) {
  const storyboard = run?.stage3;
  const hasScript = Boolean(run?.stage2?.beats?.length);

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
    onUpdateStoryboard({
      ...storyboard,
      criticFlags: nextFlags,
      verificationStatus: allResolved ? 'approved' : 'revision_requested',
    });
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-white/[0.08]">
        <div>
          <p className="text-xs font-mono text-[#00F5A0]">
            Stage 3 · AI Animator & Verification Gate
          </p>
          <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
            #{topic.topicCode} Storyboard & Critic Gate
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Compiles Stage 2 beats into flat 2.5D motion-graphics frames locked inside the central 70% safe zone, then runs an automated Critic Gate before rendering.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onGenerateStoryboard}
            disabled={!hasScript || isGeneratingStoryboard}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] disabled:opacity-50 border border-white/[0.08] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {isGeneratingStoryboard ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {storyboard ? 'Regenerate Storyboard' : 'Build Storyboard'}
          </button>

          {storyboard && (
            <button
              type="button"
              onClick={onRunCriticGate}
              disabled={isRunningCritic}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {isRunningCritic ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              Run AI Critic & Refine
            </button>
          )}
        </div>
      </div>

      {/* 3A. Brand Visual Bible Strip */}
      <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-white">3A. Brand Visual Bible</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Crisp flat 2.5D fintech motion graphics · Safe zone x 90–990 px, y 270–1250 px · Captions y 950–1250 px
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-5 text-xs">
            {[
              { hex: '#0E1117', label: 'Deep Charcoal', role: 'Background', border: true },
              { hex: '#00F5A0', label: 'Mint Green', role: 'Money & growth' },
              { hex: '#FF4D6D', label: 'Electric Coral', role: 'Traps & fees' },
              { hex: '#FFFFFF', label: 'Pure White', role: 'Kinetic type' },
            ].map((swatch) => (
              <div key={swatch.hex} className="flex items-center gap-2">
                <span
                  style={{ backgroundColor: swatch.hex }}
                  className={`w-4 h-4 rounded-[4px] shrink-0 ${
                    swatch.border ? 'border border-white/25' : ''
                  }`}
                />
                <div className="leading-tight">
                  <span className="text-slate-200 font-medium">{swatch.label}</span>
                  <span className="font-mono text-[11px] text-slate-500 ml-1.5">{swatch.hex}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-[#FF4D6D]/10 border border-[#FF4D6D]/30 text-sm text-[#FF99AB] flex items-start gap-3"
        >
          <AlertTriangle className="w-4 h-4 text-[#FF4D6D] shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-white">Animator request failed</p>
            <p className="text-xs mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {!hasScript && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center">
          <h2 className="text-base font-semibold text-white">Stage 2 script required first</h2>
          <p className="mt-1.5 text-sm text-slate-400">
            Generate or edit the voiceover script in Stage 2 before compiling a storyboard for Topic #{topic.topicCode}.
          </p>
        </div>
      )}

      {hasScript && !storyboard && !isGeneratingStoryboard && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center">
          <h2 className="text-base font-semibold text-white">Ready to compile 2.5D storyboard</h2>
          <p className="mt-1.5 text-sm text-slate-400 max-w-lg mx-auto">
            AI Animator will map each script beat to Brand Visual Bible vector templates, kinetic overlays, SFX cues, and asset prompts.
          </p>
          <button
            type="button"
            onClick={onGenerateStoryboard}
            className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg cursor-pointer"
          >
            Compile Storyboard from Stage 2 Script
          </button>
        </div>
      )}

      {(isGeneratingStoryboard || isRunningCritic) && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center space-y-2.5">
          <Loader2 className="w-6 h-6 text-[#00F5A0] animate-spin mx-auto" />
          <p className="text-sm font-medium text-white">
            {isRunningCritic
              ? 'Critic Agent auditing mobile legibility, trademarks, and safe zones...'
              : 'Compiling flat 2.5D scenes and kinetic overlays...'}
          </p>
        </div>
      )}

      {storyboard && !isGeneratingStoryboard && !isRunningCritic && (
        <>
          {/* 3C. Verification and Refinement Gate */}
          <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  3C. Verification & Refinement Gate
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Status:{' '}
                  <span
                    className={`font-mono font-medium ${
                      storyboard.verificationStatus === 'approved'
                        ? 'text-[#00F5A0]'
                        : storyboard.verificationStatus === 'revision_requested'
                          ? 'text-[#FF4D6D]'
                          : 'text-amber-400'
                    }`}
                  >
                    {storyboard.verificationStatus === 'approved'
                      ? 'APPROVED FOR STAGE 4 PRODUCTION'
                      : storyboard.verificationStatus === 'revision_requested'
                        ? 'REVISION REQUESTED'
                        : 'DRAFT — PENDING CRITIC AUDIT'}
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                {storyboard.verificationStatus !== 'approved' && (
                  <button
                    type="button"
                    onClick={onApproveStoryboard}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#00F5A0] bg-[#00F5A0]/10 hover:bg-[#00F5A0]/15 border border-[#00F5A0]/30 rounded-lg transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve Gate
                  </button>
                )}
                <button
                  type="button"
                  onClick={onProceedToStage4}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg transition-colors cursor-pointer"
                >
                  Open Stage 4 Producer
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {storyboard.criticFlags.length > 0 && (
              <div className="divide-y divide-white/[0.06] border-t border-white/[0.08]">
                {storyboard.criticFlags.map((flag) => (
                  <div
                    key={flag.id}
                    className="py-3.5 flex flex-col md:flex-row md:items-start justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <p className="text-xs font-mono">
                        <span className={flag.resolved ? 'text-[#00F5A0]' : 'text-[#FF4D6D]'}>
                          {flag.resolved ? 'RESOLVED' : 'FLAG'}
                        </span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span className="text-slate-300">{flag.category}</span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span className="text-slate-400">Scene {flag.sceneNumber}</span>
                      </p>
                      <p className="text-[13px] text-slate-200">{flag.issue}</p>
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-200 font-medium">Refinement:</strong>{' '}
                        {flag.refinement}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleFlag(flag.id)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2231] hover:bg-[#242D40] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {flag.resolved ? 'Re-open Flag' : 'Mark Resolved'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3B. Scene-by-Scene Storyboard */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                3B. Scene-by-Scene Storyboard ({storyboard.scenes.length} scenes)
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Avg{' '}
                {(
                  storyboard.scenes.reduce((a, s) => a + (s.endSec - s.startSec), 0) /
                  Math.max(storyboard.scenes.length, 1)
                ).toFixed(1)}
                s / scene
              </span>
            </div>

            <div className="space-y-4">
              {storyboard.scenes.map((scene) => (
                <article
                  key={scene.sceneNumber}
                  className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 flex flex-col md:flex-row gap-6"
                >
                  <div className="flex flex-col items-center gap-2 shrink-0">
                    <SceneThumbnailCanvas scene={scene} topicTitle={topic.title} />
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      Scene {scene.sceneNumber} · 0:{String(Math.floor(scene.startSec)).padStart(2, '0')}–0:
                      {String(Math.floor(scene.endSec)).padStart(2, '0')}
                    </span>
                  </div>

                  <div className="flex-1 min-w-0 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
                        <span className="text-white font-semibold">
                          Scene {String(scene.sceneNumber).padStart(2, '0')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{scene.hasFace ? 'Talking head' : 'Non-face 2.5D graphic'}</span>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-400">
                        Visual template
                        <select
                          value={scene.visualTemplate}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'visualTemplate', e.target.value)
                          }
                          className="px-2.5 py-1 text-xs bg-[#0E1117] border border-white/[0.1] rounded-md text-slate-200 focus:outline-none focus:border-[#00F5A0]"
                        >
                          {TEMPLATE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor={`scene-vo-${scene.sceneNumber}`}
                          className="block text-[11px] font-mono text-slate-400 mb-1"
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
                          className="w-full px-3 py-2 text-xs bg-[#0E1117] border border-white/[0.08] rounded-lg text-slate-100 focus:outline-none focus:border-[#00F5A0]/60"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`scene-action-${scene.sceneNumber}`}
                          className="block text-[11px] font-mono text-slate-400 mb-1"
                        >
                          Visual Action
                        </label>
                        <textarea
                          id={`scene-action-${scene.sceneNumber}`}
                          rows={2}
                          value={scene.visualAction}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'visualAction', e.target.value)
                          }
                          className="w-full px-3 py-2 text-xs bg-[#0E1117] border border-white/[0.08] rounded-lg text-slate-200 focus:outline-none focus:border-[#00F5A0]/60"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor={`scene-kinetic-${scene.sceneNumber}`}
                          className="block text-[11px] font-mono text-slate-400 mb-1"
                        >
                          Kinetic Text Overlay
                        </label>
                        <input
                          id={`scene-kinetic-${scene.sceneNumber}`}
                          type="text"
                          value={scene.kineticText}
                          onChange={(e) =>
                            handleSceneChange(scene.sceneNumber, 'kineticText', e.target.value)
                          }
                          className="w-full px-3 py-1.5 text-xs font-mono bg-[#0E1117] border border-white/[0.08] rounded-lg text-[#00F5A0] focus:outline-none focus:border-[#00F5A0]/60"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`scene-sfx-${scene.sceneNumber}`}
                          className="block text-[11px] font-mono text-slate-400 mb-1"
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
                          className="w-full px-3 py-1.5 text-xs bg-[#0E1117] border border-white/[0.08] rounded-lg text-slate-200 focus:outline-none focus:border-[#00F5A0]/60"
                        />
                      </div>
                    </div>
                    <SceneLabelFields
                      scene={scene}
                      onChange={(graphicLabels) => {
                        if (!storyboard) return;
                        onUpdateStoryboard({
                          ...storyboard,
                          scenes: storyboard.scenes.map((s) => (s.sceneNumber === scene.sceneNumber ? { ...s, graphicLabels } : s)),
                        });
                      }}
                    />
                    {sceneClipProvider && sceneClipProvider !== 'studio' && (
                      <SceneClipControls key={`${topic.topicCode}-${scene.sceneNumber}`} topicCode={topic.topicCode} scene={scene} provider={sceneClipProvider} />
                    )}

                    {scene.revisionNote && (
                      <p className="text-xs text-[#00F5A0]/90 italic">{scene.revisionNote}</p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* Learned Visual Templates from Stage 5 */}
          {learnedTemplates.length > 0 && (
            <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5">
              <h2 className="text-sm font-semibold text-white">
                High-Performing Visual Templates (Routed from Stage 5)
              </h2>
              <div className="mt-3 divide-y divide-white/[0.06]">
                {learnedTemplates.map((tpl) => (
                  <div key={tpl.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-[#00F5A0]">{tpl.name}</span>
                    <span className="text-slate-400">{tpl.description}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
