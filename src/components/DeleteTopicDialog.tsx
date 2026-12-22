import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Archive, Loader2, Trash2, X } from 'lucide-react';
import type { PublicationScheduleSlot } from '../types/calendar';
import type { ContentPillar, ProductionRun, TopicItem } from '../types/pipeline';
import { fetchTopicArtifacts } from '../utils/apiClient';
import { useFocusTrap } from '../utils/useFocusTrap';

interface DeleteTopicDialogProps {
  topic: TopicItem | null;
  pillar?: ContentPillar;
  run?: ProductionRun;
  scheduledSlots?: PublicationScheduleSlot[];
  totalTopicsCount: number;
  canDeleteArtifacts: boolean;
  onDelete: (topic: TopicItem, opts: { deleteDiskFiles: boolean }) => Promise<void> | void;
  onArchive?: (topic: TopicItem) => void;
  onClose: () => void;
}

export function DeleteTopicDialog({
  topic,
  pillar,
  run,
  scheduledSlots = [],
  totalTopicsCount,
  canDeleteArtifacts,
  onDelete,
  onArchive,
  onClose,
}: DeleteTopicDialogProps) {
  const [diskFileCount, setDiskFileCount] = useState<number>(0);
  const [loadingArtifacts, setLoadingArtifacts] = useState(false);
  const [deleteDiskFiles, setDeleteDiskFiles] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  const open = topic !== null;
  const wouldEmptyWorkspace = totalTopicsCount <= 1;
  const activeSchedules = scheduledSlots.filter((s) => s.status !== 'cancelled');

  useEffect(() => {
    if (!topic) return;
    setDeleteDiskFiles(true);
    setError(null);
    setBusy(false);
    setDiskFileCount(0);
    setLoadingArtifacts(true);

    let alive = true;
    void fetchTopicArtifacts(topic.topicCode)
      .then((list) => {
        if (alive) setDiskFileCount(list.length);
      })
      .catch(() => {
        if (alive) setDiskFileCount(0);
      })
      .finally(() => {
        if (alive) setLoadingArtifacts(false);
      });

    return () => {
      alive = false;
    };
  }, [topic]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  useFocusTrap({
    active: open,
    containerRef,
    onEscape: handleClose,
    initialFocusRef: cancelBtnRef,
  });

  if (!topic) return null;

  const hasRun = Boolean(run);
  const isPublished = topic.status === 'published';
  const showImpactWarning = hasRun || isPublished || activeSchedules.length > 0 || diskFileCount > 0;

  const handleConfirmDelete = async () => {
    if (wouldEmptyWorkspace || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(topic, { deleteDiskFiles: canDeleteArtifacts && deleteDiskFiles });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete this topic.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-topic-dialog-title"
      aria-describedby="delete-topic-dialog-desc"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        ref={containerRef}
        className="ember-modal w-full max-w-[500px] max-h-[calc(100vh-32px)] overflow-y-auto space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="ember-overline text-[var(--color-error)]">
              Permanent deletion
            </p>
            <div className="flex items-center gap-2 mt-0.5">
              <AlertTriangle className="size-5 text-[var(--color-error)] shrink-0" aria-hidden="true" />
              <h2
                id="delete-topic-dialog-title"
                className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
              >
                Delete Topic #{topic.topicCode}?
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            aria-label="Close delete dialog"
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        <p id="delete-topic-dialog-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
          Permanently delete{' '}
          <strong className="text-[var(--color-on-surface)]">
            #{topic.topicCode} · {topic.title}
          </strong>
          {pillar ? (
            <>
              {' '}
              from <span className="font-medium text-[var(--color-on-surface)]">Pillar {pillar.code} · {pillar.name}</span>
            </>
          ) : null}
          ? This removes the topic and any attached Stage 2–5 drafts, scripts, storyboards, and metadata.
        </p>

        {showImpactWarning && (
          <div className="ember-alert ember-alert-warning py-3 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">Production data affected</p>
              <ul className="list-disc list-inside space-y-0.5">
                {hasRun && <li>Attached Stage 2–5 production run will be permanently deleted.</li>}
                {isPublished && <li>This topic is currently marked as Published in the studio.</li>}
                {activeSchedules.length > 0 && (
                  <li>
                    {activeSchedules.length} scheduled publication{' '}
                    {activeSchedules.length === 1 ? 'slot' : 'slots'} will be removed from the calendar.
                  </li>
                )}
                {diskFileCount > 0 && (
                  <li>
                    {diskFileCount} saved render / audio{' '}
                    {diskFileCount === 1 ? 'file' : 'files'} on disk.
                  </li>
                )}
              </ul>
            </div>
          </div>
        )}

        {loadingArtifacts && (
          <p className="text-xs text-[var(--color-on-surface-variant)] flex items-center gap-1.5">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            Checking saved media files…
          </p>
        )}

        {!loadingArtifacts && diskFileCount > 0 && !wouldEmptyWorkspace && !canDeleteArtifacts && (
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            Saved render files on disk are kept; an admin can remove them.
          </p>
        )}

        {!loadingArtifacts && diskFileCount > 0 && !wouldEmptyWorkspace && canDeleteArtifacts && (
          <label className="flex items-start gap-2.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              disabled={busy}
              checked={deleteDiskFiles}
              onChange={(e) => setDeleteDiskFiles(e.target.checked)}
              className="mt-0.5 size-4"
            />
            <span>
              Also permanently delete{' '}
              <strong className="ember-data">{diskFileCount}</strong> saved render &amp; audio{' '}
              {diskFileCount === 1 ? 'file' : 'files'} from disk
            </span>
          </label>
        )}

        {wouldEmptyWorkspace && (
          <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              At least one topic must remain in the workspace. Add another topic before deleting this one.
            </p>
          </div>
        )}

        {error && (
          <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <p>{error}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)]">
          <div>
            {onArchive && !topic.archived && !wouldEmptyWorkspace && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onArchive(topic);
                  onClose();
                }}
                className="btn btn-outline btn-sm"
                title="Hide from active queue instead of deleting permanently"
              >
                <Archive className="size-3.5" aria-hidden="true" />
                Archive instead
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              ref={cancelBtnRef}
              type="button"
              disabled={busy}
              onClick={handleClose}
              className="btn btn-outline"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={wouldEmptyWorkspace || busy}
              aria-busy={busy}
              onClick={() => void handleConfirmDelete()}
              className="btn btn-destructive"
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
              {busy ? 'Deleting…' : 'Delete topic'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
