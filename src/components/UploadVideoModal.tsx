import type { PublishPlatformId } from '../types/admin';
import { PublishDestinations } from './PublishDestinations';
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Film, Loader2, Upload, X } from 'lucide-react';
import type { MasterRenderResult } from '../types/media';
import type { ContentPillar, TopicItem, VideoFormat } from '../types/pipeline';
import { newIdempotencyKey, reserveWorkspaceId, uploadExternalVideo } from '../utils/apiClient';
import { formatTopicCode, getNextTopicId } from '../utils/taxonomy';
import { useFocusTrap } from '../utils/useFocusTrap';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { StudioUploadProgress } from './aicanvas/upload-progress';

export interface ExternalUploadCompletion {
  mode: 'new' | 'existing';
  topicId: number;
  topicCode: string;
  newTopic?: {
    id: number;
    topicCode: string;
    pillarId: number;
    title: string;
    learningPearl: string;
  };
  detectedFormat: VideoFormat;
  masterRender: MasterRenderResult;
  sourceTool?: string;
  initTelemetry: boolean;
  destinations?: PublishPlatformId[];
}

interface UploadVideoModalProps {
  simple?: boolean;
  readiness?: Record<PublishPlatformId,boolean>;
  open: boolean;
  topics: TopicItem[];
  pillars: ContentPillar[];
  defaultMode?: 'new' | 'existing';
  defaultTopicId?: number;
  onComplete: (result: ExternalUploadCompletion) => void;
  onClose: () => void;
}

const ACCEPTED_EXTS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];
const SOURCE_TOOL_SUGGESTIONS = [
  'CapCut',
  'Premiere Pro',
  'After Effects',
  'DaVinci Resolve',
  'Runway',
  'Google Veo',
  'Sora',
  'HeyGen',
  'Final Cut Pro',
];

function filenameToTitle(name: string): string {
  const withoutExt = name.replace(/\.[^.]+$/, '');
  return withoutExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function UploadVideoModal({
  simple = false, readiness,
  open,
  topics,
  pillars,
  defaultMode = 'new',
  defaultTopicId,
  onComplete,
  onClose,
}: UploadVideoModalProps) {
  const selectablePillars = useMemo(() => {
    const active = pillars.filter((p) => !p.archived);
    return active.length > 0 ? active : pillars;
  }, [pillars]);

  const sortedTopics = useMemo(() => {
    const active = topics.filter((t) => !t.archived);
    const basis = active.length > 0 ? active : topics;
    return [...basis].sort((a, b) => a.id - b.id);
  }, [topics]);

  const [mode, setMode] = useState<'new' | 'existing'>(defaultMode);
  const [selectedTopicId, setSelectedTopicId] = useState<number>(
    defaultTopicId ?? sortedTopics[0]?.id ?? topics[0]?.id ?? 1,
  );
  const [title, setTitle] = useState('');
  const [pillarId, setPillarId] = useState<number>(selectablePillars[0]?.id ?? 1);
  const [learningPearl, setLearningPearl] = useState('');
  const [sourceTool, setSourceTool] = useState('');
  const [formatChoice, setFormatChoice] = useState<VideoFormat | 'auto'>('auto');
  const [normalize, setNormalize] = useState(false);
  const [initTelemetry, setInitTelemetry] = useState(true);
  const [destinations,setDestinations] = useState<PublishPlatformId[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<ErrorNotice | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const nextTopicId = useMemo(() => getNextTopicId(topics), [topics]);
  const nextTopicCode = formatTopicCode(nextTopicId);

  useEffect(() => {
    if (!open) return;
    setMode(defaultMode);
    setDestinations([]);
    if (defaultTopicId && sortedTopics.some((t) => t.id === defaultTopicId)) {
      setSelectedTopicId(defaultTopicId);
    } else if (sortedTopics[0]) {
      setSelectedTopicId(sortedTopics[0].id);
    }
    if (selectablePillars[0] && !selectablePillars.some((p) => p.id === pillarId)) {
      setPillarId(selectablePillars[0].id);
    }
    setTitle('');
    setLearningPearl('');
    setSourceTool('');
    setFormatChoice('auto');
    setNormalize(false);
    setInitTelemetry(true);
    setFile(null);
    setUploadPct(0);
    setError(null);
  }, [open, defaultMode, defaultTopicId, sortedTopics, selectablePillars, pillarId]);

  const handleClose = () => {
    if (uploading) {
      abortRef.current?.abort();
      return;
    }
    onClose();
  };

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: handleClose,
    initialFocusRef: closeBtnRef,
  });

  if (!open) return null;

  const acceptFile = (picked: File | null) => {
    setError(null);
    if (!picked) return;
    const lower = picked.name.toLowerCase();
    const okExt = ACCEPTED_EXTS.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      setError({ message: 'Unsupported file format. Please choose an MP4, MOV, WebM, MKV, or M4V video.' });
      return;
    }
    setFile(picked);
    if (!title.trim()) {
      setTitle(filenameToTitle(picked.name));
    }
    // MOV and MKV are often not natively playable in all browsers; enable normalization by default.
    if (lower.endsWith('.mov') || lower.endsWith('.mkv')) {
      setNormalize(true);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (uploading) return;
    const dropped = event.dataTransfer.files?.[0] ?? null;
    acceptFile(dropped);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!file) {
      setError({ message: 'Choose a video file to upload.' });
      return;
    }

    if (mode === 'new' && !title.trim()) {
      setError({ message: 'Enter a title for this video.' });
      return;
    }

    const existingTopic = sortedTopics.find((t) => t.id === selectedTopicId);
    if (mode === 'existing' && !existingTopic) {
      setError({ message: 'Choose a topic to attach this video to.' });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setUploadPct(0);

    try {
      let targetTopicId = existingTopic?.id ?? nextTopicId;
      let targetTopicCode = existingTopic?.topicCode ?? nextTopicCode;
      if (mode === 'new') {
        const reservation = await reserveWorkspaceId('topic');
        if (controller.signal.aborted) return;
        targetTopicId = reservation.id;
        targetTopicCode = reservation.topicCode ?? formatTopicCode(reservation.id);
      }
      const response = await uploadExternalVideo({
        file,
        topicCode: targetTopicCode,
        format: formatChoice,
        normalize,
        sourceTool: sourceTool.trim() || undefined,
        onProgress: setUploadPct,
        signal: controller.signal,
        idempotencyKey: newIdempotencyKey(),
      });

      onComplete({
        mode,
        topicId: targetTopicId,
        topicCode: targetTopicCode,
        newTopic:
          mode === 'new'
            ? {
                id: targetTopicId,
                topicCode: targetTopicCode,
                pillarId,
                title: title.trim(),
                learningPearl:
                  simple ? learningPearl.trim() : learningPearl.trim() ||
                  `External video uploaded${sourceTool.trim() ? ` from ${sourceTool.trim()}` : ''}.`,
              }
            : undefined,
        detectedFormat: response.detectedFormat,
        masterRender: response.masterRender,
        sourceTool: sourceTool.trim() || undefined,
        initTelemetry,
        ...(simple ? {destinations} : {}),
      });
      onClose();
    } catch (err) {
      setError(toErrorNotice(err, 'Video upload failed.'));
    } finally {
      abortRef.current = null;
      setUploading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-video-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !uploading) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`ember-modal w-full ${simple ? 'max-w-[720px]' : 'max-w-[560px]'} max-h-[calc(100vh-32px)] overflow-y-auto space-y-5`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="ember-overline text-[var(--color-primary-strong)]">
              {simple ? 'Simple Button' : 'External media ingestion'}
            </p>
            <h2
              id="upload-video-modal-title"
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              {simple ? 'Upload a finished video' : 'Upload external video'}
            </h2>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              {simple ? 'We’ll check your video and save it to your catalogue. Choose destinations and confirm before posting.' : 'Bring in finished videos for QA, catalogue playback and publishing.'}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label={uploading ? 'Cancel upload' : 'Close upload modal'}
            title={uploading ? 'Cancel upload' : 'Close modal'}
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {/* File Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-[var(--radius-lg)] border-2 border-dashed p-5 text-center transition-colors ${
              isDragging
                ? 'border-[var(--color-primary)] bg-[var(--color-primary-container)]'
                : 'border-[var(--color-outline)] bg-[var(--color-surface-container-low)]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp4,.mov,.webm,.mkv,.m4v,video/*"
              aria-label="Choose external video file"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                acceptFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />

            {file ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="size-10 rounded-[var(--radius-md)] bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center shrink-0">
                    <CheckCircle2 className="size-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
                      {file.name}
                    </p>
                    <p className="text-xs ember-data text-[var(--color-on-surface-variant)]">
                      {formatBytes(file.size)} · Ready to upload &amp; probe
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="btn btn-outline btn-sm shrink-0"
                >
                  Change file
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <Film className="size-7 text-[var(--color-on-surface-variant)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                  Drop a video file here, or browse your computer
                </p>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  MP4, MOV, WebM, MKV, or M4V · up to 250 MB · streamed directly to local studio storage
                </p>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="btn btn-outline btn-sm mt-1"
                >
                  <Upload className="size-3.5" />
                  Select video file
                </button>
              </div>
            )}
          </div>

          {simple && <fieldset className="space-y-2" disabled={uploading}>
            <legend className="field-label">Where do you want to post?</legend>
            <PublishDestinations readiness={readiness} selected={destinations} onChange={setDestinations} />
          </fieldset>}

          {/* Destination Mode */}
          <div hidden={simple}>
            <p className="field-label text-xs mb-1.5">Catalog destination</p>
            <div role="group" aria-label="Upload destination" className="ember-segmented w-full">
              <button
                type="button"
                disabled={uploading}
                aria-pressed={mode === 'new'}
                onClick={() => setMode('new')}
                className={`ember-segmented-btn flex-1 ${
                  mode === 'new' ? 'ember-segmented-btn-active' : ''
                }`}
              >
                New standalone video (#{nextTopicCode} estimated)
              </button>
              <button
                type="button"
                disabled={uploading}
                aria-pressed={mode === 'existing'}
                onClick={() => setMode('existing')}
                className={`ember-segmented-btn flex-1 ${
                  mode === 'existing' ? 'ember-segmented-btn-active' : ''
                }`}
              >
                Attach to existing topic
              </button>
            </div>
          </div>

          {mode === 'new' ? (
            <div className="space-y-3">
              <div>
                <label htmlFor="ext-video-title" className="field-label text-xs mb-1">
                  Video title *
                </label>
                <input
                  id="ext-video-title"
                  type="text"
                  required
                  disabled={uploading}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. How Birds Navigate at Night"
                  className="field-input"
                />
              </div>

              <div className={simple ? "hidden" : "grid grid-cols-1 sm:grid-cols-2 gap-3"}>
                <div>
                  <label htmlFor="ext-video-pillar" className="field-label text-xs mb-1">
                    Content pillar
                  </label>
                  <select
                    id="ext-video-pillar"
                    disabled={uploading}
                    value={pillarId}
                    onChange={(e) => setPillarId(Number(e.target.value))}
                    className="field-select"
                  >
                    {selectablePillars.map((p) => (
                      <option key={p.id} value={p.id}>
                        Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="ext-video-tool" className="field-label text-xs mb-1">
                    Created with (optional)
                  </label>
                  <input
                    id="ext-video-tool"
                    type="text"
                    list="ext-tool-suggestions"
                    disabled={uploading}
                    value={sourceTool}
                    onChange={(e) => setSourceTool(e.target.value)}
                    placeholder="e.g. CapCut, Premiere, Veo"
                    className="field-input"
                  />
                  <datalist id="ext-tool-suggestions">
                    {SOURCE_TOOL_SUGGESTIONS.map((tool) => (
                      <option key={tool} value={tool} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label htmlFor="ext-video-pearl" className="field-label text-xs mb-1">
                  {simple ? 'Description (optional)' : 'Summary / learning pearl (optional)'}
                </label>
                <textarea
                  id="ext-video-pearl"
                  rows={2}
                  disabled={uploading}
                  value={learningPearl}
                  onChange={(e) => setLearningPearl(e.target.value)}
                  placeholder="Core takeaway or campaign notes for this upload."
                  className="field-textarea min-h-[64px]"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label htmlFor="ext-video-topic" className="field-label text-xs mb-1">
                  Target topic
                </label>
                <select
                  id="ext-video-topic"
                  disabled={uploading}
                  value={selectedTopicId}
                  onChange={(e) => setSelectedTopicId(Number(e.target.value))}
                  className="field-select"
                >
                  {sortedTopics.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{t.topicCode} · {t.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="ext-video-tool-existing" className="field-label text-xs mb-1">
                  Created with (optional)
                </label>
                <input
                  id="ext-video-tool-existing"
                  type="text"
                  list="ext-tool-suggestions-existing"
                  disabled={uploading}
                  value={sourceTool}
                  onChange={(e) => setSourceTool(e.target.value)}
                  placeholder="e.g. CapCut, Premiere, Runway"
                  className="field-input"
                />
                <datalist id="ext-tool-suggestions-existing">
                  {SOURCE_TOOL_SUGGESTIONS.map((tool) => (
                    <option key={tool} value={tool} />
                  ))}
                </datalist>
              </div>
            </div>
          )}

          {/* Processing & QA Options */}
          <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 space-y-3">
            <div hidden={simple}>
              <label htmlFor="ext-video-format" className="field-label text-xs mb-1">
                QA duration target
              </label>
              <select
                id="ext-video-format"
                disabled={uploading}
                value={formatChoice}
                onChange={(e) => setFormatChoice(e.target.value as VideoFormat | 'auto')}
                className="field-select"
              >
                <option value="auto">Auto-detect from video duration (&ge;45s = 62–68s Master, &lt;45s = 30s Rapid)</option>
                <option value="crosspost-65s">62–68s Cross-Post Master (&gt;60s TikTok CRP)</option>
                <option value="rapid-30s">30s Four-Beat Rapid (27–32s)</option>
              </select>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[var(--color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                disabled={uploading}
                checked={normalize}
                onChange={(e) => setNormalize(e.target.checked)}
                className="size-4 mt-0.5 shrink-0"
              />
              <span>
                <strong className="font-semibold">Normalize to 1080×1920 H.264/AAC master (30fps, 6 Mbps)</strong>
                <span className="block text-[var(--color-on-surface-variant)] mt-0.5">
                  Re-encodes via FFmpeg to match platform specs and guarantee browser playback (recommended for MOV/MKV or non-9:16 exports).
                </span>
              </span>
            </label>

            {!simple && <label className="flex items-start gap-2.5 text-xs text-[var(--color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                disabled={uploading}
                checked={initTelemetry}
                onChange={(e) => setInitTelemetry(e.target.checked)}
                className="size-4 mt-0.5 shrink-0"
              />
              <span>
                <strong className="font-semibold">Initialize 48-hour cross-platform analytics tracking</strong>
                <span className="block text-[var(--color-on-surface-variant)] mt-0.5">
                  Adds TikTok, IG Reels, YT Shorts, and FB Reels rows so you can log views, retention, and monetization immediately.
                </span>
              </span>
            </label>}
          </div>

          {uploading && file && (
            <StudioUploadProgress
              filename={file.name}
              fileSizeLabel={formatBytes(file.size)}
              percent={uploadPct}
              normalize={normalize}
              onCancel={handleClose}
            />
          )}

          {error && (
            <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div>
                <p>{error.message}</p>
                <ErrorReference correlationId={error.correlationId} className="mt-1" />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--color-outline-variant)]">
            <button type="button" onClick={handleClose} className="btn btn-outline">
              {uploading ? 'Cancel upload' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={uploading || !file}
              aria-busy={uploading}
              className="btn btn-primary"
            >
              {uploading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              {uploading ? 'Processing…' : simple ? 'Upload & review' : 'Upload & audit video'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
