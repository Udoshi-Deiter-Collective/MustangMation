import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, RotateCcw, X } from 'lucide-react';
import type {
  ContentPillar,
  LearnedHookFormula,
  Stage2ScriptOutput,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import type { ReferenceDraft } from '../utils/scriptReferences';
import { buildStage2VideoManifest } from '../utils/stage2Manifest';
import { countWords } from '../utils/qaValidator';
import { pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';

interface Stage2ManifestModalProps {
  open: boolean;
  topic: TopicItem;
  pillar: ContentPillar;
  format: VideoFormat;
  script: Stage2ScriptOutput;
  videoStyle: VisualStyleSnapshot;
  draft: ReferenceDraft;
  learnedHooks: LearnedHookFormula[];
  banList: string[];
  bannedHits: string[];
  onClose: () => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy fallback.
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

export function Stage2ManifestModal({
  open,
  topic,
  pillar,
  format,
  script,
  videoStyle,
  draft,
  learnedHooks,
  banList,
  bannedHits,
  onClose,
}: Stage2ManifestModalProps) {
  const titleId = useId();
  const textareaId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const copyBtnRef = useRef<HTMLButtonElement>(null);
  const copyResetTimerRef = useRef<number | null>(null);

  const generatedManifest = useMemo(
    () =>
      buildStage2VideoManifest({
        topic,
        pillar,
        format,
        script,
        videoStyle,
        draft,
        learnedHooks,
        banList,
      }),
    [topic, pillar, format, script, videoStyle, draft, learnedHooks, banList],
  );

  const [manifestText, setManifestText] = useState(generatedManifest);
  const [copied, setCopied] = useState(false);

  // Sync from latest Stage 2 page details whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    setManifestText(generatedManifest);
    setCopied(false);
    // Intentionally reset only on open transition so in-modal edits are not clobbered by background sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: copyBtnRef,
  });

  if (!open) return null;

  const isEdited = manifestText !== generatedManifest;
  const manifestWordCount = countWords(manifestText);
  const manifestCharCount = manifestText.length;

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(manifestText);
    if (ok) {
      setCopied(true);
      pushToast('Video manifest copied to clipboard.', 'success');
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyResetTimerRef.current = null;
      }, 2000);
    } else {
      pushToast('Could not access clipboard. Select the text and copy manually.', 'error');
    }
  };

  const handleReset = () => {
    setManifestText(generatedManifest);
    setCopied(false);
    pushToast('Manifest reset to latest Stage 2 details.');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="stage2-manifest-modal"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ember-modal w-full max-w-4xl max-h-[90vh] flex flex-col gap-4"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-outline-variant)] pb-4">
          <div className="min-w-0">
            <p className="ember-overline text-[var(--color-primary-strong)]">
              Stage 2 · External Video Production Brief
            </p>
            <h2
              id={titleId}
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              Export Video Manifest
            </h2>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] max-w-[78ch]">
              Comprehensive video brief compiled from all Stage 2 research, hooks, timed beats, video style, and references. Edit freely below, then copy and paste into Runway or Higgsfield to produce the video with your external Pro account.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export manifest modal"
            title="Close (Esc)"
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Metadata Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="ember-badge ember-badge-neutral ember-data">
              #{topic.topicCode}
            </span>
            <span className="ember-badge ember-badge-brand">
              {format === 'crosspost-65s' ? '62–68s Cross-Post' : '30s Rapid'}
            </span>
            <span className="ember-badge ember-badge-neutral ember-data">
              {script.beats.length} beats
            </span>
            <span
              data-testid="stage2-manifest-style-badge"
              className="ember-badge ember-badge-neutral"
            >
              Style: {videoStyle.name}
            </span>
            {isEdited && (
              <span className="ember-badge ember-badge-info">Edited</span>
            )}
          </div>
          <span className="ember-data text-[var(--color-on-surface-variant)]">
            {manifestWordCount.toLocaleString()} words · {manifestCharCount.toLocaleString()} chars
          </span>
        </div>

        {bannedHits.length > 0 && (
          <div role="status" className="ember-alert ember-alert-warning py-2.5 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <span className="font-semibold">Ban-list term detected in script:</span>{' '}
              {bannedHits.join(', ')}. Consider removing or rephrasing before pasting into Runway or Higgsfield.
            </div>
          </div>
        )}

        {/* Editable Manifest Textarea */}
        <div className="min-h-0 flex-1 flex flex-col gap-1.5">
          <label htmlFor={textareaId} className="sr-only">
            Editable video manifest
          </label>
          <textarea
            id={textareaId}
            data-testid="stage2-manifest-textarea"
            value={manifestText}
            onChange={(event) => {
              setManifestText(event.target.value);
              if (copied) setCopied(false);
            }}
            spellCheck={false}
            className="field-textarea font-mono text-xs leading-5 min-h-[340px] flex-1 resize-y"
          />
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--color-outline-variant)]">
          <div>
            {isEdited && (
              <button
                type="button"
                onClick={handleReset}
                className="btn btn-ghost btn-sm"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Reset to generated
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-outline"
            >
              Close
            </button>
            <button
              ref={copyBtnRef}
              type="button"
              data-testid="stage2-manifest-copy"
              onClick={() => void handleCopy()}
              className="btn btn-primary"
            >
              {copied ? (
                <>
                  <Check className="size-4" aria-hidden="true" />
                  Copied to Clipboard
                </>
              ) : (
                <>
                  <Copy className="size-4" aria-hidden="true" />
                  Copy to Clipboard
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
