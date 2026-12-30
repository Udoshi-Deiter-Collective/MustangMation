import { postIssue, publishText } from '../utils/platformCopy';
import type { PublishingPackage } from '../types/pipeline';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileVideo, Loader2, Lock, Send, ShieldCheck, X } from 'lucide-react';
import type { PublishPlatformId, PublishTransport } from '../types/admin';
import { publishDestination, type PublishDefaults } from '../utils/publishOutcome';
import { useFocusTrap } from '../utils/useFocusTrap';

export interface PlatformScopeInfo {
  id: PublishPlatformId;
  label: string;
  apiName: string;
  scope: string;
  deliveryMode: string;
}

export const PLATFORM_SCOPE_INFO: Record<PublishPlatformId, PlatformScopeInfo> = {
  youtube: {
    id: 'youtube',
    label: 'YouTube Shorts',
    apiName: 'YouTube Data API v3',
    scope: 'youtube.upload',
    deliveryMode: 'Resumable upload (Unlisted default)',
  },
  tiktok: {
    id: 'tiktok',
    label: 'TikTok',
    apiName: 'Content Posting API v2',
    scope: 'video.upload / video.publish',
    deliveryMode: 'Inbox draft or direct post',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram Reels',
    apiName: 'Meta Graph API',
    scope: 'instagram_content_publish',
    deliveryMode: 'Resumable Reels container',
  },
  facebook: {
    id: 'facebook',
    label: 'Facebook Reels',
    apiName: 'Meta Graph API',
    scope: 'pages_manage_posts · publish_video',
    deliveryMode: 'Page Video Reels upload',
  },
};

interface PublishCheckpointDialogProps {
  open: boolean;
  topicCode: string;
  topicTitle: string;
  masterFilename: string;
  durationSec?: number;
  platforms: PublishPlatformId[];
  pkg?: PublishingPackage;
  requiredWording?: string;
  publishDefaults?: PublishDefaults;
  transport?: PublishTransport;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function PublishCheckpointDialog({
  open,
  topicCode,
  topicTitle,
  masterFilename,
  durationSec,
  platforms,
  pkg,
  requiredWording,
  publishDefaults,
  transport,
  busy,
  onConfirm,
  onClose,
}: PublishCheckpointDialogProps) {
  // A change from another tab must invalidate the check, even between React effects.
  const approval = JSON.stringify([topicCode, masterFilename, platforms, pkg, publishDefaults, transport, requiredWording]);
  const [approved, setApproved] = useState('');
  const confirmed = approved === approval;
  const problems = pkg ? platforms.map(id => postIssue(pkg,id,requiredWording)).filter(Boolean) : ['Prepare the post copy first.'];
  const dialogRef = useRef<HTMLDivElement>(null);
  const checkboxRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const checkboxId = useId();

  useEffect(() => {
    if (!open || (approved && approved !== approval)) setApproved('');
  }, [open,approved,approval]);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: () => {
      if (!busy) onClose();
    },
    initialFocusRef: checkboxRef,
  });

  if (!open || platforms.length === 0) return null;

  const isMulti = platforms.length > 1;
  const targetSummary = isMulti
    ? `${platforms.length} connected platforms`
    : PLATFORM_SCOPE_INFO[platforms[0]].label;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="publish-checkpoint-dialog"
        className="ember-modal w-full max-w-[600px] max-h-[90dvh] overflow-y-auto space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="ember-overline text-[var(--color-primary-strong)] inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" aria-hidden="true" />
              Per-operation publish checkpoint
            </p>
            <h2
              id={titleId}
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              Approve upload to {targetSummary}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close publish checkpoint"
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="ember-alert ember-alert-warning py-3">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-xs leading-5">
            This sends your rendered master over official external APIs. Once transmitted, posts cannot be automatically recalled from Verio Forge.
          </p>
        </div>

        {/* Artifact & Episode Summary */}
        <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="ember-overline text-[10px]">Episode</p>
              <p className="mt-0.5 text-sm font-semibold text-[var(--color-on-surface)] break-words">
                <span className="ember-data mr-1.5 text-[var(--color-primary-strong)]">#{topicCode}</span>
                {topicTitle}
              </p>
            </div>
            {durationSec != null && durationSec > 0 && (
              <span className="ember-badge ember-badge-neutral ember-data shrink-0">
                {durationSec.toFixed(1)}s
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 pt-2 border-t border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)]">
            <FileVideo className="size-3.5 shrink-0 text-[var(--color-primary-strong)]" aria-hidden="true" />
            <code className="font-mono text-[11px] text-[var(--color-on-surface)] break-all">
              {masterFilename}
            </code>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="ember-badge ember-badge-success min-h-[20px] px-1.5 text-[11px]">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              Master current
            </span>
            <span className="ember-badge ember-badge-success min-h-[20px] px-1.5 text-[11px]">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              File checks passed
            </span>
          </div>
        </div>

        {/* Target Platforms & Scopes */}
        <div className="space-y-2">
          <p className="ember-overline text-[10px]">Where it goes</p>
          <ul className="space-y-1.5">
            {platforms.map((pid) => {
              const info = PLATFORM_SCOPE_INFO[pid];
              const destination = publishDestination(pid, publishDefaults, transport);
              return (
                <li
                  key={pid}
                  className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[var(--color-on-surface)]">{info.label}</span>
                    <span className="mx-1.5 text-[var(--color-on-surface-variant)]">·</span>
                    <span className={destination && !destination.isPublic ? 'font-medium text-[var(--color-on-surface)]' : 'text-[var(--color-on-surface-variant)]'}>
                      {destination?.label ?? info.deliveryMode}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-on-surface-variant)]">
                    <Lock className="size-2.5 shrink-0" aria-hidden="true" />
                    {info.scope}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        {pkg && <div className="space-y-2">
          <p className="ember-overline text-[10px]">Post copy</p>
          {platforms.map(id => (
            <details key={id} open={platforms.length===1} className="rounded-lg p-2 border border-[var(--color-outline-variant)] text-sm">
              <summary className="cursor-pointer font-semibold">{PLATFORM_SCOPE_INFO[id].label} · Preview post</summary>
              {id==='youtube' && <p className="mt-2 font-semibold break-words" dir="auto">{pkg.youtubeShorts.title}</p>}
              <p dir="auto" className="mt-1 whitespace-pre-line break-words">{publishText(pkg,id) || 'No description'}</p>
            </details>
          ))}
        </div>}
        {!!problems.length && <div role="alert" className="ember-alert ember-alert-error">
          <div>{problems.map(problem=><p key={problem}>{problem}</p>)}<p>Go back to edit the channel copy.</p></div>
        </div>}

        {/* Explicit Two-Step Confirmation */}
        <label
          htmlFor={checkboxId}
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/70 p-3 cursor-pointer"
        >
          <input
            ref={checkboxRef}
            id={checkboxId}
            type="checkbox"
            checked={confirmed}
            disabled={busy || !!problems.length}
            onChange={(e) => setApproved(e.target.checked ? approval : '')}
            className="mt-0.5 size-4 accent-[var(--color-primary)] shrink-0"
          />
          <span className="text-xs leading-5 text-[var(--color-on-surface)]">
            I approve transmitting <strong className="font-semibold">{masterFilename}</strong> and its metadata package to {targetSummary} and recording an audit receipt.
          </span>
        </label>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="btn btn-outline"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!confirmed || busy || !!problems.length}
            aria-busy={busy}
            onClick={onConfirm}
            data-testid="publish-checkpoint-confirm"
            className="btn btn-secondary"
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="size-4" aria-hidden="true" />
            )}
            {busy ? 'Uploading…' : 'Approve & Publish'}
          </button>
        </div>
      </div>
    </div>
  );
}
