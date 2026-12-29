import { useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { DraftSource } from '../utils/previewDraft';

export function PreviewDownload({ source, pause }: { source: DraftSource; pause: () => void }) {
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    setProgress(undefined);
    setError('');
    return () => {
      job.current?.abort();
      job.current = null;
    };
  }, [source.input, source.layout, source.media, source.narrationSpeed, source.narrationLeadSec]);

  const download = async () => {
    if (job.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    job.current = controller;
    pause();
    setError('');
    setProgress(0);
    try {
      const { previewDraft } = await import('../utils/previewDraft');
      const blob = await previewDraft(source, signal, (percent) => {
        if (!signal.aborted) setProgress(percent);
      });
      signal.throwIfAborted();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'verio-review-draft-540x960.' + (blob.type === 'video/webm' ? 'webm' : 'mp4');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      if (!signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not download a draft. Try the server render.');
    } finally {
      if (job.current === controller) {
        job.current = null;
        setProgress(undefined);
      }
    }
  };
  return (
    <div className="space-y-1">
      {progress === undefined ? (
        <button type="button" onClick={() => void download()} className="btn btn-outline btn-sm w-full">
          <Download size={15} aria-hidden="true" />
          Download draft
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-xs grow" role="status">
            {progress ? `Encoding ${progress}%` : 'Preparing draft…'}
          </span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            aria-label="Cancel draft download"
            onClick={() => job.current?.abort()}
          >
            <X size={14} />
            Cancel
          </button>
        </div>
      )}
      <p className="text-xs text-[var(--color-on-surface-variant)]">
        540 × 960 · {source.input.audio ? 'Narration only' : 'Silent'} · For review
      </p>
      {error && (
        <p role="alert" className="text-xs text-[var(--color-error)]">
          {error}
        </p>
      )}
    </div>
  );
}
