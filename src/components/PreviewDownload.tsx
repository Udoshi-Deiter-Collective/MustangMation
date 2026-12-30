import { useEffect, useRef, useState } from 'react';
import { Clapperboard, Download, FileArchive, X } from 'lucide-react';
import { saveFile } from '../campaign/export';
import type { DraftSource } from '../utils/previewDraft';

type FileKind = 'draft' | 'kit';

export function PreviewDownload({ source, pause }: { source: DraftSource; pause: () => void }) {
  const [progress, setProgress] = useState<{ kind: FileKind; label: string; percent: number }>();
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    setProgress(undefined);
    setReady(false);
    setError('');
    return () => {
      job.current?.abort();
      job.current = null;
    };
  }, [
    source.input,
    source.layout,
    source.media,
    source.narrationSpeed,
    source.narrationLeadSec,
    source.captionTiming,
    source.requiredWording,
  ]);

  const download = async (kind: FileKind) => {
    if (job.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    job.current = controller;
    pause();
    setError('');
    setReady(false);
    const report = (percent: number, label: string) => {
      if (!signal.aborted) setProgress({ kind, label, percent });
    };
    report(0, kind === 'kit' ? 'Preparing kit' : 'Preparing draft');
    try {
      if (kind === 'kit') {
        const { productionEditingKit } = await import('../utils/productionBundle');
        const { file, name } = await productionEditingKit(source, signal, (n, label) =>
          report(Math.floor(n * 100), label),
        );
        signal.throwIfAborted();
        saveFile(file, name);
        setReady(true);
      } else {
        const { previewDraft } = await import('../utils/previewDraft');
        const blob = await previewDraft(source, signal, (percent) => report(percent, 'Encoding draft'));
        signal.throwIfAborted();
        saveFile(blob, 'verio-review-draft-540x960.' + (blob.type === 'video/webm' ? 'webm' : 'mp4'));
      }
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'Could not download the selected files.');
    } finally {
      if (job.current === controller) {
        job.current = null;
        setProgress(undefined);
      }
    }
  };

  const graphics = !source.input.picture && !source.media.panels.size;
  return (
    <div className="space-y-2 text-xs">
      <div hidden={!!progress} className="space-y-1">
        <button type="button" onClick={() => void download('draft')} className="btn btn-outline btn-sm w-full">
          <Download size={15} aria-hidden="true" />
          Download draft
        </button>
        <p className="text-[var(--color-on-surface-variant)]">
          540 × 960 · {source.input.audio ? 'Narration only' : 'Silent'} · For review
        </p>
        <details>
          <summary className="cursor-pointer py-2 text-[var(--color-primary-strong)] font-semibold">
            <Clapperboard aria-hidden="true" className="size-3.5 inline mr-1" />
            Editing kit · OpenReel
          </summary>
          <div className="space-y-2 leading-relaxed">
            <p>
              1080 × 1920 · {source.input.timeline.scenes.length} clips in order
              {source.input.audio ? ' · Narration WAV' : ''}
              {source.layout.captions.length ? ' · SRT' : ''} · Cut list and manifest
            </p>
            <p>
              {graphics ? 'Drawn graphics and their text stay in the clips.' : 'The clips keep the original picture.'}{' '}
              Added titles, captions, guides and the Verio mark stay out.
            </p>
            <button type="button" onClick={() => void download('kit')} className="btn btn-outline btn-sm w-full">
              <FileArchive size={15} aria-hidden="true" />
              Download editing kit
            </button>
            {ready && (
              <p role="status">
                Kit ready. Unzip it and import the files into your editor. Use Upload a finished video to check the new
                edit in Verio Forge.
              </p>
            )}
          </div>
        </details>
      </div>
      {progress && (
        <div className="flex items-center gap-2">
          <span className="grow" role="status">
            {progress.label} · {progress.percent}%
          </span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            aria-label={progress.kind === 'kit' ? 'Cancel editing kit' : 'Cancel draft download'}
            onClick={() => job.current?.abort()}
          >
            <X size={14} />
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-[var(--color-error)]">
          {error}
        </p>
      )}
    </div>
  );
}
