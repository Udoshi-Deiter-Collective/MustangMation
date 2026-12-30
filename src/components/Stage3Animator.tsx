import { findUndrawableText } from '../video/compositor';
import {PICTURES} from './GenerateVideoPanel';
import {artDirection} from '../utils/artDirection';
import { convertStoryboard } from '../utils/convertStoryboard';
import { ClaimsCheck } from './ClaimsCheck';
import { STAGE_PAGE, StageActionBar, StageActionButton } from './StageActionBar';
import { StageMenu, type StageMenuItem } from './StageMenu';
import { stage3Action } from '../utils/stageActions';
import { StoryboardGrid } from './StoryboardGrid';
import { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck, RefreshCw, ArrowRight, AlertTriangle, Trash2 } from 'lucide-react';
import type { ProductionRun, Stage3StoryboardOutput, StoryboardScene, TopicItem } from '../types/pipeline';
import { renderVideoFrame } from '../utils/canvasRenderer';
import { ensureBrandFonts } from '../utils/fonts';
import type { ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { StoryboardApprovalSummary } from './StoryboardApproval';
import { CriticDiffReview, type AppliedCriticReceipt, type PendingCriticProposal } from './CriticDiffReview';
import type { ClaimsDecision, TopicProvenance } from '../types/provenance';
import { CHARACTERS_MAX } from '../types/visualStyle';
import { advertisingBrief, requiredLine } from '../campaign/direction';
import { VideoPreviewPanel } from './VideoPreviewPanel';
import { runVideoStyle } from '../utils/productionRun';

interface Stage3AnimatorProps {
  topic: TopicItem;
  run?: ProductionRun;
  isGeneratingStoryboard: boolean;
  isRunningCritic: boolean;
  error: ErrorNotice | null;
  /** Writes the board, then has the critic review it. */
  onGenerateStoryboard: (panelCount?: number) => void;
  onRunCriticGate: () => void;
  /** `thenContinue` opens Stage 4 once the server has recorded the approval. */
  onApproveStoryboard: (opts?: { thenContinue?: boolean }) => void;
  provenance?: TopicProvenance | null;
  onDecideClaims: (decision: ClaimsDecision, revision: string) => Promise<void>;
  approving?: boolean;
  onUpdateStoryboard: (storyboard: Stage3StoryboardOutput) => void;
  onPictureChoice: (kind:import('../types/pipeline').PictureKind)=>void;
  onProceedToStage4: () => void;
  onEditTheme: () => void;
  onBack: () => void;
  pendingCriticProposal?: PendingCriticProposal | null;
  criticReceipt?: AppliedCriticReceipt | null;
  onApplyCriticProposal?: (keptSceneNumbers: number[]) => void;
  onDiscardCriticProposal?: () => void;
  onUndoCriticReceipt?: () => void;
  onDismissCriticReceipt?: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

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
  topic,
  run,
  isGeneratingStoryboard,
  isRunningCritic,
  error,
  onGenerateStoryboard,
  onRunCriticGate,
  onApproveStoryboard,
  provenance = null,
  onDecideClaims,
  approving = false,
  onUpdateStoryboard,
  onPictureChoice,
  onProceedToStage4,
  onEditTheme,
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
  const [count, setCount] = useState<number>();
  const [illustrating, setIllustrating] = useState(false);
  const lettering = storyboard && findUndrawableText({ title:topic.title, scenes:storyboard.scenes });
  const sceneCount = storyboard?.scenes.length ?? 0;
  const currentFormat = sceneCount >= 6 && sceneCount <= 8;
  const conversion = storyboard && !currentFormat
    ? convertStoryboard(storyboard.scenes, count ?? (run?.format === 'crosspost-65s' ? 8 : 6))
    : null;
  const incomplete = storyboard?.scenes.some((s) => s.panel || s.pictorial) && storyboard.scenes.some((s) => !s.panel);
  const runProvenance = provenance && run && provenance.topicId === run.topicId ? provenance : null;
  const hasScript = Boolean(run?.stage2?.beats?.length);
  const busy = isGeneratingStoryboard || isRunningCritic;
  // Shown as approved only when the workspace status (written only by the server's approval route) AND, once loaded,
  // this topic's approval ledger agree (P3 CR-01). Either one saying otherwise offers the approve action again.
  const storyboardNode = runProvenance?.chain.find((n) => n.stage === 'storyboard');
  const isApproved = storyboard?.verificationStatus === 'approved' && (!storyboardNode || storyboardNode.state === 'approved');
  // Notes that name no panel on this board, so they cannot be shown on one.
  const boardNotes = storyboard?.criticFlags.filter((f) => f.sceneNumber < 1 || f.sceneNumber > sceneCount) ?? [];

  const next = stage3Action({
    hasScript,
    sceneCount,
    busy: busy || illustrating,
    approving,
    approved: isApproved,
    openFlags: storyboard?.criticFlags.filter((f) => !f.resolved).length ?? 0,
    // The video itself is generated in the next stage.
    generatesVideo: false,
    videoReady: false,
  });
  const runNext = () => {
    switch (next.kind) {
      case 'write-script': return onBack();
      case 'create': return onGenerateStoryboard(count);
      case 'approve': return onApproveStoryboard({thenContinue:true});
      case 'approve-continue': return onApproveStoryboard({ thenContinue: true });
      case 'continue': return onProceedToStage4();
      case 'busy': return undefined;
    }
  };

  const handleToggleFlag = (flagId: string) => {
    if (!storyboard) return;
    const nextFlags = storyboard.criticFlags.map((f) => (f.id === flagId ? { ...f, resolved: !f.resolved } : f));
    const allResolved = nextFlags.every((f) => f.resolved);
    // Resolving notes never approves by itself; approval is an explicit, recorded action.
    const verificationStatus = !allResolved
      ? 'revision_requested'
      : storyboard.verificationStatus === 'approved'
        ? 'approved'
        : 'draft';
    onUpdateStoryboard({ ...storyboard, criticFlags: nextFlags, verificationStatus });
  };

  const handleScenesChange = (scenes: StoryboardScene[], swapped?: [number, number]) => {
    if (!storyboard) return;
    // A note belongs to a panel, so it moves with the panel it was written about.
    const criticFlags = swapped
      ? storyboard.criticFlags.map((f) =>
          f.sceneNumber === swapped[0] ? { ...f, sceneNumber: swapped[1] }
            : f.sceneNumber === swapped[1] ? { ...f, sceneNumber: swapped[0] }
              : f)
      : storyboard.criticFlags;
    // Legacy text boards approve scene timings, as in storyboardApprovalRevision.
    // An illustrated board approves the complete visual and still needs sign-off
    // after any change. Narration and caption revisions are checked separately.
    const sameTiming = scenes.length === storyboard.scenes.length && !swapped && scenes.every((s,i) => {
      const prev=storyboard.scenes[i];
      return !s.panel && !prev.panel && !s.pictorial && !prev.pictorial && !s.camera && !prev.camera
        && s.sceneNumber === prev.sceneNumber && s.startSec === prev.startSec && s.endSec === prev.endSec
        && s.visualAction === prev.visualAction && s.motionDirection === prev.motionDirection;
    });
    const verificationStatus = sameTiming ? storyboard.verificationStatus : 'draft';
    onUpdateStoryboard({ ...storyboard, scenes, criticFlags, verificationStatus });
  };

  const menuItems: StageMenuItem[] = [
    ...(storyboard ? [{ label: 'Run critic again', icon: ShieldCheck, onSelect: onRunCriticGate, disabled: busy || illustrating, testId: 'run-critic' }] : []),
    ...(onDeleteTopic ? [{ label: 'Delete topic', icon: Trash2, onSelect: () => onDeleteTopic(topic), disabled: busy, destructive: true }] : []),
  ];

  return (
    <div className={`${STAGE_PAGE} studio-storyboard`}>
      <div className="studio-board-heading flex items-center justify-between gap-4 border-b border-[var(--color-outline-variant)]">
        <div className="min-w-0">
          <p className="ember-overline text-[var(--color-primary-strong)]">Stage 3 · Visual direction</p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Storyboard
          </h1>
          {storyboard ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span
                data-testid="storyboard-status"
                className={`ember-badge ${
                  isApproved
                    ? 'ember-badge-success'
                    : storyboard.verificationStatus === 'revision_requested'
                      ? 'ember-badge-error'
                      : 'ember-badge-warning'
                }`}
              >
                {isApproved
                  ? 'Approved for video'
                  : storyboard.verificationStatus === 'revision_requested'
                    ? 'Critic notes open'
                    : 'Draft, awaiting approval'}
              </span>
            </div>
          ) : (
            <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
              The script becomes six to eight illustrated panels. You approve the whole board once.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
          {hasScript && (
            <label className="flex gap-2 items-center text-sm">Panels
              <select className="field-select" value={count ?? ''} onChange={(e) => setCount(Number(e.target.value) || undefined)} disabled={illustrating || busy}>
                <option value="">Auto</option>
                {[6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          {storyboard && (
            <button
              type="button"
              onClick={() => onGenerateStoryboard(count)}
              disabled={!hasScript || busy || illustrating || storyboard.scenes.some((s) => s.locked)}
              aria-busy={isGeneratingStoryboard}
              className="btn btn-outline"
            >
              {isGeneratingStoryboard ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
              Rewrite storyboard
            </button>
          )}
          <StageMenu items={menuItems} />
        </div>
      </div>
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
            Create the board, then upload or generate its illustrations. The critic reviews it as soon as it is written.
          </p>
        </div>
      )}

      {busy && (
        <div className="ember-card p-12 text-center space-y-3" role="status">
          <Loader2 className="size-6 text-[var(--color-primary-strong)] animate-spin mx-auto" />
          <p className="text-base font-semibold text-[var(--color-on-surface)]">
            {isRunningCritic
              ? 'The critic is checking legibility, trademarks and safe zones…'
              : 'Compiling scenes and on-screen text…'}
          </p>
        </div>
      )}

      {storyboard && run && !busy && (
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

          <div className="grid gap-6 items-start grid-cols-[minmax(0,364px)_minmax(0,1fr)]">
            <div className="sticky top-[80px] max-h-[calc(100dvh-164px)] overflow-y-auto">
              <VideoPreviewPanel key={topic.id} requiredWording={requiredLine(advertisingBrief(topic))} topicCode={topic.topicCode} run={run} title={topic.title} refreshKey={provenance} />
            </div>

            <section aria-labelledby="storyboard-panels-heading" className="min-w-0 space-y-4">
              <div>
                <h2 id="storyboard-panels-heading" className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  {sceneCount} panels
                </h2>
                {isApproved && provenance && <StoryboardApprovalSummary provenance={provenance} />}
                <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                  Select a panel to change its image, narration, on-screen text or camera movement.
                </p>
              </div>
              {!currentFormat && (
                <div className="ember-alert ember-alert-warning flex-wrap items-center">
                  <span className="grow basis-[210px]">This board has {sceneCount} panels. A video needs six to eight.</span>
                  {conversion && (
                    <button type="button" className="btn btn-outline" disabled={illustrating}
                      onClick={() => {
                        if (!window.confirm('Replace this board with a new draft? This keeps the narration, resets approval and clears old review flags.')) return;
                        onUpdateStoryboard({ ...storyboard, generatedAt: new Date().toISOString(), verificationStatus: 'draft', scenes: conversion, criticFlags: [] });
                      }}>
                      Convert to {conversion.length} panels for free
                    </button>
                  )}
                </div>
              )}
              <div data-testid="stage3-video-style" className="flex flex-wrap items-center gap-3">
                <strong>{runVideoStyle(run)?.name ?? 'Visual theme'}</strong>
                <p className="text-xs">{artDirection(runVideoStyle(run))}</p>
                <button className="btn btn-outline btn-sm" onClick={onEditTheme}>Change theme in Script</button>
              </div>
              <StoryboardGrid generationBlocked={lettering?.message} panelKeys={runProvenance?.visuals?.videoTakes.find(t=>t.selected && t.state==='current')?.panelKeys} key={topic.id} scenes={storyboard.scenes} topicCode={topic.topicCode}
                direction={[artDirection(runVideoStyle(run)), topic.title, storyboard.characters].filter(Boolean).join(' • ')}
                flags={storyboard.criticFlags}
                onToggleFlag={handleToggleFlag}
                onBusy={setIllustrating}
                onChange={handleScenesChange}
                fallback={(scene) => <SceneThumbnailCanvas scene={scene} topicTitle={topic.title} />} />

              {boardNotes.length > 0 && (
                <ul data-testid="board-critic-notes" className="ember-card p-5 space-y-3">
                  {boardNotes.map((flag) => (
                    <li key={flag.id} className="flex flex-wrap items-start justify-between gap-3 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className={`ember-badge mr-2 ${flag.resolved ? 'ember-badge-success' : 'ember-badge-error'}`}>
                          {flag.resolved ? 'Resolved' : flag.category}
                        </span>
                        {flag.issue} <span className="text-[var(--color-on-surface-variant)]">Suggested: {flag.refinement}</span>
                      </span>
                      <button type="button" className="btn btn-outline btn-sm shrink-0" onClick={() => handleToggleFlag(flag.id)}>
                        {flag.resolved ? 'Re-open note' : 'Mark resolved'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="ember-card p-5">
                <label htmlFor="storyboard-characters" className="field-label text-xs mb-1">Characters</label>
                <textarea
                  id="storyboard-characters"
                  rows={2}
                  maxLength={CHARACTERS_MAX}
                  disabled={illustrating}
                  value={storyboard.characters ?? ''}
                  onChange={(e) => onUpdateStoryboard({ ...storyboard, characters: e.target.value })}
                  placeholder="Nobody appears in more than one scene."
                  className="field-textarea text-sm"
                />
                <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                  Who appears, so they look the same in every panel. Changing it puts a generated video out of date.
                </p>
              </div>
            </section>
          </div>

          <fieldset className="ember-card p-5 grid gap-3 md:grid-cols-3" disabled={busy || illustrating || approving}>
            <legend className="field-label">How should the storyboard play?</legend>
            {PICTURES.map(option=><label key={option.id} className="studio-option flex items-start gap-2 text-sm">
              <input type="radio" name="production-mode" checked={option.id===(run?.stage4?.pictureKind ?? (storyboard.scenes.some(s=>s.pictorial || s.panel)?'illustrated':'drawn'))}
                onChange={()=>onPictureChoice(option.id)} />
              <span><strong className="block">{option.label}</strong>{option.help}</span>
            </label>)}
          </fieldset>
          <ClaimsCheck claims={provenance?.claims} onDecide={onDecideClaims} />
        </>
      )}

      <StageActionBar
        testId="stage3-next-bar"
        back={{ label: 'Script', onClick: onBack }}
        tone={next.tone}
        status={lettering?.message ?? (incomplete ? 'Finish the missing illustrations before approval.' : next.status)}
      >
        <StageActionButton
          onClick={incomplete ? ()=>document.getElementById('illustrate-missing')?.click() : runNext}
          disabled={next.disabled || Boolean(lettering && (incomplete || next.kind === 'approve' || next.kind === 'approve-continue')) || Boolean(incomplete && !storyboard?.scenes.some(s=>!s.panel && !s.locked))}
          aria-busy={next.kind === 'busy' || approving}
          className={next.quiet ? 'btn btn-outline' : 'btn btn-primary'}
        >
          {incomplete && !illustrating ? 'Illustrate missing panels' : next.kind==='approve-continue' || next.kind==='approve' ? 'Approve & review generation' : next.label}
          {['write-script', 'create', 'approve-continue', 'continue'].includes(next.kind) && <ArrowRight className="size-4" aria-hidden="true" />}
        </StageActionButton>
      </StageActionBar>
    </div>
  );
}
