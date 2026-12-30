import type { PublishPlatformId } from '../types/admin';
import { canFinishEdit, finishEdit, InterruptedOptimization } from '../utils/finishEdit';
import { editedBrief, type EditReturn } from '../utils/editReturn';
import { EditReturnFields } from './EditReturnFields';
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
  editedCopy?: string;
}

interface UploadVideoModalProps {
  simple?: boolean;
  returnEdit?: EditReturn;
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
  'OpenReel',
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
  simple = false, readiness, returnEdit,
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

  const [edit, setEdit] = useState<EditReturn>();
  const beforeEdit = useRef<{title:string;description:string}|undefined>(undefined);
  const [mode, setMode] = useState<'new' | 'existing'>(defaultMode);
  const [selectedTopicId, setSelectedTopicId] = useState<number>(
    defaultTopicId ?? sortedTopics[0]?.id ?? topics[0]?.id ?? 1,
  );
  const [title, setTitle] = useState('');
  const [pillarId, setPillarId] = useState<number>(selectablePillars[0]?.id ?? 1);
  const [learningPearl, setLearningPearl] = useState('');
  const [sourceTool, setSourceTool] = useState('');
  const [formatChoice, setFormatChoice] = useState<VideoFormat | 'auto'>('auto');
  const [optimize,setOptimize]=useState(false);
  const [finishing,setFinishing]=useState(false);
  const [optimizedFile,setOptimizedFile]=useState<File>();
  const [normalize, setNormalize] = useState(false);
  const [initTelemetry, setInitTelemetry] = useState(true);
  const [destinations,setDestinations] = useState<PublishPlatformId[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<(ErrorNotice & { retryOptimization?: boolean }) | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(()=>()=>abortRef.current?.abort(),[]);

  useEffect(() => {
    // A disabled submit button can drop keyboard focus while the file is in flight.
    if (open && !uploading && error?.retryOptimization && !dialogRef.current?.contains(document.activeElement))
      submitRef.current?.focus();
  }, [open, uploading, error]);

  const nextTopicId = useMemo(() => getNextTopicId(topics), [topics]);
  const nextTopicCode = formatTopicCode(nextTopicId);

  // Workspace polling and changes to the pillar must not erase a chosen file.
  const initialized = useRef(false);
  useEffect(() => {
    if (!open) {
      initialized.current=false;
      setOptimizedFile(undefined);
      setFile(null);
      beforeEdit.current=undefined;
      return;
    }
    if (initialized.current) return;
    initialized.current=true;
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
    setEdit(returnEdit);
    setTitle(returnEdit?.title ?? '');
    setLearningPearl(returnEdit?.publicCopy ?? '');
    setSourceTool('');
    setFormatChoice('auto');
    setNormalize(false);
    setOptimize(false);
    setOptimizedFile(undefined);
    setInitTelemetry(true);
    setFile(null);
    setUploadPct(0);
    setError(null);
  }, [open, defaultMode, defaultTopicId, sortedTopics, selectablePillars, pillarId, returnEdit]);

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
    setOptimize(false);
    setOptimizedFile(undefined);
    setNormalize(false);
    const lower = picked.name.toLowerCase();
    const okExt = ACCEPTED_EXTS.some((ext) => lower.endsWith(ext));
    if (lower.endsWith('.zip') || lower.endsWith('.json') || lower.endsWith('.srt')) {
      setFile(null);
      setError({message:'Choose the finished video from your editor. Load manifest.json separately to restore public copy.'});
      return;
    }
    if (!okExt) {
      setFile(null);
      setError({ message: 'Unsupported file format. Please choose an MP4, MOV, WebM, MKV, or M4V video.' });
      return;
    }
    if (!picked.size) {
      setFile(null);
      setError({message:'This file is empty. Choose the finished video from your editor.'});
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
    if (abortRef.current) return;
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
      let incoming=file;
      if(optimize){
        if(!optimizedFile)setFinishing(true);
        incoming=optimizedFile??await finishEdit(file,controller.signal);
        controller.signal.throwIfAborted();
        setOptimizedFile(incoming);
        setFinishing(false);
      }
      let targetTopicId = existingTopic?.id ?? nextTopicId;
      let targetTopicCode = existingTopic?.topicCode ?? nextTopicCode;
      if (mode === 'new') {
        const reservation = await reserveWorkspaceId('topic');
        if (controller.signal.aborted) return;
        targetTopicId = reservation.id;
        targetTopicCode = reservation.topicCode ?? formatTopicCode(reservation.id);
      }
      const response = await uploadExternalVideo({
        file:incoming,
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
                  edit ? editedBrief(title,edit.requiredWording) : simple ? learningPearl.trim() : learningPearl.trim() ||
                  `External video uploaded${sourceTool.trim() ? ` from ${sourceTool.trim()}` : ''}.`,
              }
            : undefined,
        detectedFormat: response.detectedFormat,
        masterRender: response.masterRender,
        sourceTool: sourceTool.trim() || undefined,
        initTelemetry,
        ...(edit ? {editedCopy:learningPearl.trim()} : simple ? {destinations} : {}),
      });
      onClose();
    } catch (err) {
      if (!controller.signal.aborted) {
        setError({
          ...toErrorNotice(err, 'Video upload failed.'),
          retryOptimization: err instanceof InterruptedOptimization,
        });
      }
    } finally {
      setFinishing(false);
      abortRef.current = null;
      setUploading(false);
    }
  };

  const submitLabel = edit ? 'Upload & check edit' : simple ? 'Upload & review' : 'Upload & audit video';
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-video-modal-title"
      className="fixed inset-0 z-[70] flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !uploading) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`ember-modal flex flex-col gap-4 w-full ${simple ? 'max-w-[740px]' : 'max-w-[560px]'} max-h-[calc(100vh-32px)]`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="ember-overline text-[var(--color-primary-strong)]">
              {edit ? 'Editing kit' : simple ? 'Simple Button' : 'Video catalogue'}
            </p>
            <h2
              id="upload-video-modal-title"
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              {simple ? 'Upload a finished video' : 'Upload external video'}
            </h2>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              {edit ? 'Verio Forge saves this edit as a new video. Your original project stays unchanged.' : simple ? 'We’ll check your video and save it to your catalogue. Choose destinations and confirm before posting.' : 'Bring in finished videos for QA, catalogue playback and publishing.'}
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

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col min-h-0 gap-3">
          <div className="min-h-0 overflow-y-auto overscroll-contain space-y-3 px-2 py-1 -mx-2"
            role="region" aria-label="Video and publishing details" tabIndex={0}>
          {/* File Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-[var(--radius-lg)] border-2 border-dashed ${file?'p-3':'p-5'} text-center transition-colors ${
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
                      {formatBytes(file.size)} · Ready for File QA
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

          {simple && <EditReturnFields selected={edit} tool={sourceTool} changeTool={setSourceTool} disabled={uploading}
            clear={()=>{
              setEdit(undefined);
              setTitle(beforeEdit.current?.title || (file ? filenameToTitle(file.name) : ''));
              setLearningPearl(beforeEdit.current?.description ?? '');
              beforeEdit.current=undefined;
            }}
            apply={info=>{
              beforeEdit.current={title,description:learningPearl};
              setEdit(info);
              setTitle(info.title);
              setLearningPearl(info.publicCopy);
              setDestinations([]);
            }}/>}

          {simple && !edit && <fieldset className="space-y-2" disabled={uploading}>
            <legend className="field-label">Where do you want to post?</legend>
            <PublishDestinations readiness={readiness} selected={destinations} onChange={setDestinations} />
          </fieldset>}

          {/* Destination Mode */}
          <div hidden={simple}>
            <p className="field-label text-xs mb-1.5">Catalogue destination</p>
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
                  placeholder="e.g. Weekend collection launch"
                  maxLength={200}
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
                    placeholder="e.g. OpenReel, Premiere, Veo"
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
                  rows={edit ? 4 : 2}
                  maxLength={4000}
                  disabled={uploading}
                  value={learningPearl}
                  onChange={(e) => setLearningPearl(e.target.value)}
                  placeholder="Write a short description for the post."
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
                  placeholder="e.g. OpenReel, Premiere, Runway"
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
          <div className={`rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 ${simple && file && canFinishEdit(file) ? 'grid grid-cols-2 gap-4':'space-y-3'}`}>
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
                <option value="auto">Auto · Rapid under 45 s, Master from 45 s</option>
                <option value="crosspost-65s">62–68s Cross-Post Master (&gt;60s TikTok CRP)</option>
                <option value="rapid-30s">30s Four-Beat Rapid (27–32s)</option>
              </select>
            </div>

            {file && canFinishEdit(file) && <label className="flex items-start gap-2.5 text-xs text-[var(--color-on-surface)] cursor-pointer">
              <input type="checkbox" checked={optimize} disabled={uploading}
                onChange={(e) => {
                  if (error?.retryOptimization) setError(null);
                  setOptimize(e.target.checked);
                  if (e.target.checked) setNormalize(false);
                }}
                className="size-4 mt-0.5 shrink-0"/>
              <span>
                <strong className="font-semibold">Optimize volume and bitrate</strong>
                <span className="block text-[var(--color-on-surface-variant)] mt-0.5">
                  For 1080 × 1920 edits with audio. Creates an MP4 copy at 30 fps targeting 7 Mbps and −14 LUFS.
                </span>
              </span>
            </label>}

            <label className="flex items-start gap-2.5 text-xs text-[var(--color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                disabled={uploading}
                checked={normalize}
                onChange={(e) => {
                  if (error?.retryOptimization) setError(null);
                  setNormalize(e.target.checked);
                  if (e.target.checked) setOptimize(false);
                }}
                className="size-4 mt-0.5 shrink-0"
              />
              <span>
                <strong className="font-semibold">Normalize to 1080×1920 H.264/AAC master (30fps, 6 Mbps)</strong>
                <span className="block text-[var(--color-on-surface-variant)] mt-0.5">
                  Fits other sizes and MOV or MKV files to the portrait frame. Keeps the original duration.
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

          </div>

          {finishing && <p role="status" className="text-sm flex gap-2"><Loader2 className="size-4 animate-spin" aria-hidden="true"/>Optimizing a copy before File QA…</p>}
          {uploading && !finishing && file && (
            <StudioUploadProgress
              filename={optimize && optimizedFile ? optimizedFile.name : file.name}
              fileSizeLabel={formatBytes(optimize && optimizedFile ? optimizedFile.size : file.size)}
              percent={uploadPct}
              normalize={normalize}
              onCancel={handleClose}
            />
          )}

          {error && (
            <div role="alert" className="ember-alert ember-alert-error py-3 text-xs max-h-28 overflow-y-auto">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div>
                <p>{error.message}</p>
                <ErrorReference correlationId={error.correlationId} className="mt-1" />
              </div>
            </div>
          )}

          <div className="flex shrink-0 items-center justify-end gap-2 pt-3 border-t border-[var(--color-outline-variant)]">
            <button type="button" onClick={handleClose} className="btn btn-outline">
              {uploading ? 'Cancel upload' : 'Cancel'}
            </button>
            <button
              ref={submitRef}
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
              {uploading ? 'Processing…' : error?.retryOptimization ? 'Retry optimization & upload' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
