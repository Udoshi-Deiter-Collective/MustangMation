import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  classifyReferenceFile,
  formatMediaDuration,
  formatReferenceBytes,
  mergeReferenceFiles,
  parseReferenceUrl,
  referenceCount,
  referenceEmbedUrl,
  referenceExtensionLabel,
  referenceLinkCount,
  referenceLinkNoteMaxLength,
  referenceNotesMaxLength,
  referencePlatformLabel,
  referenceTypes,
  requestReferenceLinkPreview,
  type ReferenceDraft,
  type ReferenceKind,
  type ReferenceLink,
  type ReferencePlatform,
} from '../utils/scriptReferences';
import { useFocusTrap } from '../utils/useFocusTrap';

interface ScriptTuningPanelProps {
  draft: ReferenceDraft;
  onDraftChange: (draft: ReferenceDraft) => void;
  scriptProvider?: string;
  disabled?: boolean;
  hasScript: boolean;
  onRegenerate?: () => void;
}

interface MediaMeta {
  width?: number;
  height?: number;
  duration?: number;
}

interface TextMeta {
  excerpt: string;
  truncated: boolean;
}

const QUICK_DIRECTIONS = [
  { label: 'Faster pacing', text: 'Keep pacing brisk with tight sentence transitions and zero filler.' },
  { label: 'Conversational tone', text: 'Use a warm, direct conversational tone — speak like a sharp friend, not a lecturer.' },
  { label: 'Stronger analogy', text: 'Anchor the core concept with one concrete, memorable everyday analogy.' },
  { label: 'Visual-first cues', text: 'Write lines around vivid visual beats and bold on-screen moments.' },
] as const;

const ACCEPT_ATTR = [...referenceTypes, '.txt'].join(',');
const PREVIEW_TEXT_LIMIT = 256 * 1024;
const THUMB_TEXT_LIMIT = 1024;

type FilterKind = 'all' | ReferenceKind;

function kindBadgeClass(kind: ReferenceKind | null): string {
  switch (kind) {
    case 'image':
      return 'ember-badge-info';
    case 'video':
      return 'ember-badge-brand';
    default:
      return 'ember-badge-neutral';
  }
}

function platformBadgeClass(platform: ReferencePlatform): string {
  switch (platform) {
    case 'youtube':
      return 'ember-badge-error';
    case 'tiktok':
      return 'ember-badge-neutral';
    case 'instagram':
      return 'ember-badge-brand';
  }
}

function linkCapability(platform: ReferencePlatform, scriptProvider?: string): {
  label: string;
  badgeClass: string;
  fullVideo: boolean;
} {
  if (platform === 'youtube') {
    if (!scriptProvider) {
      return { label: 'Full video (Gemini)', badgeClass: 'ember-badge-info', fullVideo: true };
    }
    if (scriptProvider === 'gemini') {
      return { label: 'Full video', badgeClass: 'ember-badge-success', fullVideo: true };
    }
  }
  return { label: 'Metadata & note', badgeClass: 'ember-badge-neutral', fullVideo: false };
}

function compactUrlLabel(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return `${u.hostname.replace(/^www\./, '')}${path}${u.search}`;
  } catch {
    return raw;
  }
}

interface LinkPreviewModalProps {
  link: ReferenceLink;
  scriptProvider?: string;
  disabled: boolean;
  onClose: () => void;
  onChangeNote: (note: string) => void;
  onRemove: () => void;
}

function LinkPreviewModal({
  link,
  scriptProvider,
  disabled,
  onClose,
  onChangeNote,
  onRemove,
}: LinkPreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const noteId = useId();
  const [showTikTokEmbed, setShowTikTokEmbed] = useState(false);

  const platformLabel = referencePlatformLabel(link.platform);
  const capability = linkCapability(link.platform, scriptProvider);
  const embedUrl = referenceEmbedUrl(link);

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: closeRef,
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="ember-modal w-full max-w-3xl max-h-[90vh] flex flex-col gap-4 outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-outline-variant)] pb-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`ember-badge ${platformBadgeClass(link.platform)}`}>{platformLabel}</span>
              <span className={`ember-badge ${capability.badgeClass}`}>{capability.label}</span>
            </div>
            <h3
              id={titleId}
              className="text-base font-semibold text-[var(--color-on-surface)] break-words"
            >
              {link.title || compactUrlLabel(link.url)}
            </h3>
            <p className="text-xs text-[var(--color-on-surface-variant)] truncate">
              {link.author ? `${link.author} · ` : ''}
              {link.url}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-outline btn-sm"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              Open
            </a>
            <button
              type="button"
              disabled={disabled}
              className="btn-icon btn-icon-sm"
              aria-label={`Remove ${link.title || link.url}`}
              title="Remove link"
              onClick={onRemove}
            >
              <Trash2 className="size-4" />
            </button>
            <button
              ref={closeRef}
              type="button"
              className="btn-icon btn-icon-sm"
              aria-label="Close preview"
              title="Close (Esc)"
              onClick={onClose}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto space-y-4">
          <div className="studio-well rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] overflow-hidden flex items-center justify-center">
            {link.platform === 'youtube' && embedUrl ? (
              <div className="w-full aspect-video bg-black">
                <iframe
                  src={embedUrl}
                  title={link.title || 'YouTube preview'}
                  className="w-full h-full border-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                />
              </div>
            ) : link.platform === 'tiktok' && embedUrl && showTikTokEmbed ? (
              <div className="w-full max-w-[340px] h-[540px] bg-black">
                <iframe
                  src={embedUrl}
                  title={link.title || 'TikTok preview'}
                  className="w-full h-full border-0"
                  allow="encrypted-media"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                />
              </div>
            ) : link.thumbnailDataUrl ? (
              <div className="relative w-full flex flex-col items-center p-3 gap-3">
                <img
                  src={link.thumbnailDataUrl}
                  alt={link.title || `${platformLabel} thumbnail`}
                  className="max-h-[48vh] max-w-full object-contain rounded-[var(--radius-sm)]"
                />
                {link.platform === 'tiktok' && embedUrl && (
                  <button
                    type="button"
                    onClick={() => setShowTikTokEmbed(true)}
                    className="btn btn-outline btn-sm"
                  >
                    <Play className="size-3.5" aria-hidden="true" />
                    Load TikTok player
                  </button>
                )}
              </div>
            ) : (
              <div className="p-8 text-center space-y-2">
                <Link2 className="size-7 text-[var(--color-on-surface-variant)] mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-[var(--color-on-surface)]">
                  Preview thumbnail unavailable for this {platformLabel} link
                </p>
                <p className="field-helper max-w-[48ch] mx-auto">
                  {link.platform === 'instagram'
                    ? 'Instagram requires a Meta oEmbed token for automated thumbnails. Your link and note will still be sent with the prompt.'
                    : 'The post may be private or rate-limited. Use Open above to view it directly.'}
                </p>
              </div>
            )}
          </div>

          {!capability.fullVideo && (
            <p className="field-helper">
              Only the link metadata and your note are sent to the script writer for this link. Upload the MP4 directly if you want Gemini to analyze the actual pacing and visuals.
            </p>
          )}

          <div className="space-y-1.5">
            <label htmlFor={noteId} className="field-label">
              What should the script writer take from this link?
            </label>
            <textarea
              id={noteId}
              rows={2}
              disabled={disabled}
              maxLength={referenceLinkNoteMaxLength}
              value={link.note}
              placeholder="e.g. Copy the 2-second visual hook and fast jump-cut pacing."
              onChange={(event) => onChangeNote(event.target.value)}
              className="field-textarea"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

interface AssetPreviewModalProps {
  files: File[];
  activeIndex: number;
  objectUrls: Map<File, string>;
  mediaMeta: Map<File, MediaMeta>;
  disabled: boolean;
  onClose: () => void;
  onNavigate: (nextIndex: number) => void;
  onRemove: (index: number) => void;
}

function AssetPreviewModal({
  files,
  activeIndex,
  objectUrls,
  mediaMeta,
  disabled,
  onClose,
  onNavigate,
  onRemove,
}: AssetPreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [textContent, setTextContent] = useState<{ file: File; text: string; truncated: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  const file = files[activeIndex];
  const kind = file ? classifyReferenceFile(file) : null;
  const url = file ? objectUrls.get(file) : undefined;
  const meta = file ? mediaMeta.get(file) : undefined;

  useFocusTrap({
    active: Boolean(file),
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: closeRef,
  });

  useEffect(() => {
    if (!file || files.length <= 1) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onNavigate((activeIndex - 1 + files.length) % files.length);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNavigate((activeIndex + 1) % files.length);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeIndex, file, files.length, onNavigate]);

  useEffect(() => {
    setCopied(false);
    if (!file || kind !== 'text') {
      setTextContent(null);
      return;
    }
    let cancelled = false;
    const truncated = file.size > PREVIEW_TEXT_LIMIT;
    file
      .slice(0, PREVIEW_TEXT_LIMIT)
      .text()
      .then((text) => {
        if (!cancelled) setTextContent({ file, text, truncated });
      })
      .catch(() => {
        if (!cancelled) setTextContent({ file, text: 'Unable to read text preview.', truncated: false });
      });
    return () => {
      cancelled = true;
    };
  }, [file, kind]);

  if (!file) return null;

  const detailParts = [
    formatReferenceBytes(file.size),
    meta?.width && meta?.height ? `${meta.width}×${meta.height}` : null,
    meta?.duration ? formatMediaDuration(meta.duration) : null,
  ].filter(Boolean);

  const handleCopyText = async () => {
    if (!textContent || textContent.file !== file) return;
    try {
      await navigator.clipboard.writeText(textContent.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable; ignore gracefully.
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="ember-modal w-full max-w-4xl max-h-[90vh] flex flex-col gap-4 outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-outline-variant)] pb-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`ember-badge ${kindBadgeClass(kind)}`}>
                {referenceExtensionLabel(file)}
              </span>
              <h3
                id={titleId}
                className="text-base font-semibold text-[var(--color-on-surface)] truncate"
                title={file.name}
              >
                {file.name}
              </h3>
            </div>
            <p className="mt-1 text-xs ember-data text-[var(--color-on-surface-variant)]">
              {detailParts.join(' · ')}
              {files.length > 1 ? ` · ${activeIndex + 1} of ${files.length}` : ''}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {files.length > 1 && (
              <>
                <button
                  type="button"
                  className="btn-icon btn-icon-sm"
                  aria-label="Previous sample"
                  title="Previous (←)"
                  onClick={() => onNavigate((activeIndex - 1 + files.length) % files.length)}
                >
                  <ChevronLeft className="size-4" />
                </button>
                <button
                  type="button"
                  className="btn-icon btn-icon-sm"
                  aria-label="Next sample"
                  title="Next (→)"
                  onClick={() => onNavigate((activeIndex + 1) % files.length)}
                >
                  <ChevronRight className="size-4" />
                </button>
              </>
            )}
            {kind === 'text' && textContent?.file === file && (
              <button
                type="button"
                className="btn-icon btn-icon-sm"
                aria-label="Copy text"
                title={copied ? 'Copied' : 'Copy text'}
                onClick={() => void handleCopyText()}
              >
                {copied ? <Check className="size-4 text-[var(--color-success)]" /> : <Copy className="size-4" />}
              </button>
            )}
            {url && (
              <a
                href={url}
                download={file.name}
                className="btn-icon btn-icon-sm"
                aria-label={`Download ${file.name}`}
                title="Download"
              >
                <Download className="size-4" />
              </a>
            )}
            <button
              type="button"
              disabled={disabled}
              className="btn-icon btn-icon-sm"
              aria-label={`Remove ${file.name}`}
              title="Remove sample"
              onClick={() => onRemove(activeIndex)}
            >
              <Trash2 className="size-4" />
            </button>
            <button
              ref={closeRef}
              type="button"
              className="btn-icon btn-icon-sm"
              aria-label="Close preview"
              title="Close (Esc)"
              onClick={onClose}
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto flex items-center justify-center studio-well rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] p-3">
          {kind === 'image' && url && (
            <img
              src={url}
              alt={file.name}
              className="max-h-[65vh] max-w-full object-contain rounded-[var(--radius-sm)]"
            />
          )}
          {kind === 'video' && url && (
            <video
              key={url}
              src={url}
              controls
              playsInline
              className="max-h-[65vh] max-w-full rounded-[var(--radius-sm)] bg-black"
            />
          )}
          {kind === 'text' && (
            <div className="w-full self-stretch space-y-2">
              {textContent?.file === file ? (
                <>
                  <pre tabIndex={0} className="ember-code whitespace-pre-wrap break-words max-h-[62vh] overflow-y-auto">
                    {textContent.text}
                  </pre>
                  {textContent.truncated && (
                    <p className="text-xs text-[var(--color-on-surface-variant)]">
                      Showing the first {formatReferenceBytes(PREVIEW_TEXT_LIMIT)} of {formatReferenceBytes(file.size)}.
                    </p>
                  )}
                </>
              ) : (
                <p className="text-xs text-[var(--color-on-surface-variant)] p-4">Loading text preview…</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ScriptTuningPanel({
  draft,
  onDraftChange,
  scriptProvider,
  disabled = false,
  hasScript,
  onRegenerate,
}: ScriptTuningPanelProps) {
  const notesId = useId();
  const fileInputId = useId();
  const linkInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const links = draft.links ?? [];

  const [isDragging, setIsDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [previewLinkId, setPreviewLinkId] = useState<string | null>(null);
  const [objectUrls, setObjectUrls] = useState<Map<File, string>>(() => new Map());
  const [mediaMeta, setMediaMeta] = useState<Map<File, MediaMeta>>(() => new Map());
  const [textMeta, setTextMeta] = useState<Map<File, TextMeta>>(() => new Map());

  // Maintain live object URLs strictly synced to draft.files (StrictMode-safe).
  useEffect(() => {
    const activeSet = new Set(draft.files);
    const created: Array<[File, string]> = [];
    const next = new Map<File, string>();
    for (const file of draft.files) {
      const url = URL.createObjectURL(file);
      created.push([file, url]);
      next.set(file, url);
    }
    setObjectUrls(next);

    // Prune metadata entries for removed files.
    setMediaMeta((prev) => {
      let changed = false;
      const updated = new Map(prev);
      for (const key of updated.keys()) {
        if (!activeSet.has(key)) {
          updated.delete(key);
          changed = true;
        }
      }
      return changed ? updated : prev;
    });
    setTextMeta((prev) => {
      let changed = false;
      const updated = new Map(prev);
      for (const key of updated.keys()) {
        if (!activeSet.has(key)) {
          updated.delete(key);
          changed = true;
        }
      }
      return changed ? updated : prev;
    });

    return () => {
      for (const [, url] of created) {
        URL.revokeObjectURL(url);
      }
    };
  }, [draft.files]);

  // Load lightweight text excerpts for TXT thumbnails.
  useEffect(() => {
    let cancelled = false;
    const textFiles = draft.files.filter(
      (file) => classifyReferenceFile(file) === 'text' && !textMeta.has(file),
    );
    if (!textFiles.length) return;

    void Promise.all(
      textFiles.map(async (file) => {
        try {
          const slice = await file.slice(0, THUMB_TEXT_LIMIT).text();
          return [file, { excerpt: slice.trim(), truncated: file.size > THUMB_TEXT_LIMIT }] as const;
        } catch {
          return [file, { excerpt: '', truncated: false }] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setTextMeta((prev) => {
        const updated = new Map(prev);
        for (const [file, meta] of entries) {
          updated.set(file, meta);
        }
        return updated;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [draft.files, textMeta]);

  const counts = useMemo(() => {
    let image = 0;
    let video = 0;
    let text = 0;
    let totalBytes = 0;
    for (const file of draft.files) {
      totalBytes += file.size;
      const kind = classifyReferenceFile(file);
      if (kind === 'image') image += 1;
      else if (kind === 'video') video += 1;
      else if (kind === 'text') text += 1;
    }
    return { image, video, text, totalBytes };
  }, [draft.files]);

  const distinctKinds = (counts.image > 0 ? 1 : 0) + (counts.video > 0 ? 1 : 0) + (counts.text > 0 ? 1 : 0);
  const activeFilter: FilterKind =
    filter !== 'all' && counts[filter] === 0 ? 'all' : filter;

  const visibleFiles = useMemo(
    () =>
      activeFilter === 'all'
        ? draft.files
        : draft.files.filter((file) => classifyReferenceFile(file) === activeFilter),
    [activeFilter, draft.files],
  );

  const previewIndex = previewFile ? visibleFiles.indexOf(previewFile) : -1;
  useEffect(() => {
    if (previewFile && !draft.files.includes(previewFile)) {
      setPreviewFile(null);
    }
  }, [draft.files, previewFile]);

  const previewLink = previewLinkId ? links.find((l) => l.id === previewLinkId) ?? null : null;
  const hasTuning = draft.notes.trim().length > 0 || draft.files.length > 0 || links.length > 0;
  const atLimit = draft.files.length >= referenceCount;
  const atLinkLimit = links.length >= referenceLinkCount;

  const updateLinks = (updater: (current: ReferenceLink[]) => ReferenceLink[]) => {
    const latest = draftRef.current;
    onDraftChange({ ...latest, links: updater(latest.links ?? []) });
  };

  const handleAddLink = () => {
    if (disabled || atLinkLimit) return;
    const raw = linkInput.trim();
    if (!raw) return;
    const parsed = parseReferenceUrl(raw);
    if (!parsed) {
      setLinkError('Paste a valid YouTube, TikTok, or Instagram video/post URL.');
      return;
    }
    if (links.some((item) => item.url === parsed.url)) {
      setLinkError('That link is already attached.');
      return;
    }
    setLinkError('');
    setLinkInput('');

    const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const placeholder: ReferenceLink = {
      id,
      url: parsed.url,
      platform: parsed.platform,
      videoId: parsed.videoId,
      note: '',
      status: 'loading',
    };
    updateLinks((current) => [...current, placeholder]);

    void requestReferenceLinkPreview(parsed.url)
      .then((preview) => {
        if (!mountedRef.current) return;
        updateLinks((current) =>
          current.map((item) =>
            item.id === id
              ? {
                  ...item,
                  url: preview.url,
                  videoId: preview.videoId ?? item.videoId,
                  title: preview.title,
                  author: preview.author,
                  thumbnailDataUrl: preview.thumbnailDataUrl,
                  status: preview.metadataFetched ? 'ready' : 'fallback',
                }
              : item,
          ),
        );
      })
      .catch(() => {
        if (!mountedRef.current) return;
        updateLinks((current) =>
          current.map((item) => (item.id === id ? { ...item, status: 'fallback' } : item)),
        );
      });
  };

  const handleRemoveLink = (id: string) => {
    setLinkError('');
    if (previewLinkId === id) setPreviewLinkId(null);
    updateLinks((current) => current.filter((item) => item.id !== id));
  };

  const handleUpdateLinkNote = (id: string, note: string) => {
    updateLinks((current) =>
      current.map((item) =>
        item.id === id ? { ...item, note: note.slice(0, referenceLinkNoteMaxLength) } : item,
      ),
    );
  };

  const handleAddFiles = (incoming: File[]) => {
    if (!incoming.length || disabled) return;
    const result = mergeReferenceFiles(draft.files, incoming);
    setFileError(result.error);
    if (result.addedCount > 0) {
      onDraftChange({ ...draft, files: result.files });
    }
  };

  const handleRemoveFile = (target: File) => {
    setFileError('');
    if (previewFile === target) {
      const idx = visibleFiles.indexOf(target);
      const nextPreview =
        visibleFiles.length > 1
          ? visibleFiles[idx + 1] ?? visibleFiles[idx - 1] ?? null
          : null;
      setPreviewFile(nextPreview);
    }
    onDraftChange({ ...draft, files: draft.files.filter((file) => file !== target) });
  };

  const handleClearAllFiles = () => {
    setFileError('');
    setPreviewFile(null);
    setFilter('all');
    onDraftChange({ ...draft, files: [] });
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled || atLimit) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (disabled || atLimit) return;
    handleAddFiles(Array.from(event.dataTransfer.files ?? []));
  };

  const handlePaste = (event: ClipboardEvent<HTMLFieldSetElement>) => {
    if (disabled || atLimit) return;
    const pastedFiles = Array.from(event.clipboardData.files ?? []);
    if (pastedFiles.length > 0) {
      event.preventDefault();
      handleAddFiles(pastedFiles);
    }
  };

  const handleAppendDirection = (snippet: string) => {
    if (disabled) return;
    if (draft.notes.includes(snippet)) return;
    const separator = draft.notes.trim().length > 0 ? '\n' : '';
    const nextNotes = `${draft.notes.trimEnd()}${separator}${snippet}`.slice(0, referenceNotesMaxLength);
    onDraftChange({ ...draft, notes: nextNotes });
  };

  const recordMediaMeta = (file: File, patch: MediaMeta) => {
    setMediaMeta((prev) => {
      const existing = prev.get(file);
      if (
        existing &&
        existing.width === (patch.width ?? existing.width) &&
        existing.height === (patch.height ?? existing.height) &&
        existing.duration === (patch.duration ?? existing.duration)
      ) {
        return prev;
      }
      const updated = new Map(prev);
      updated.set(file, { ...existing, ...patch });
      return updated;
    });
  };

  return (
    <>
      <fieldset
        disabled={disabled}
        onPaste={handlePaste}
        className="ember-card p-6 space-y-5 min-w-0"
      >
        <legend className="sr-only">Script tuning and style samples</legend>
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h3 className="flex items-center gap-2 text-base font-semibold text-[var(--color-on-surface)]">
              <SlidersHorizontal className="size-4 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
              Script tuning &amp; style samples
            </h3>
            <p className="field-helper">
              Steer voice, pacing, or visual style for the next generation. Samples stay in this tab until you generate, then go to the configured script provider.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className={`ember-badge ember-data ${draft.files.length > 0 || links.length > 0 ? 'ember-badge-brand' : 'ember-badge-neutral'}`}>
              {draft.files.length} / {referenceCount} {draft.files.length === 1 ? 'file' : 'files'}
              {links.length > 0 ? ` · ${links.length} ${links.length === 1 ? 'link' : 'links'}` : ''}
              {counts.totalBytes > 0 ? ` · ${formatReferenceBytes(counts.totalBytes)}` : ''}
            </span>
            {counts.video > 0 && (
              <span className="ember-badge ember-badge-warning">
                Video · Gemini required
              </span>
            )}
            {hasScript && onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                className="btn btn-outline btn-sm"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {hasTuning ? 'Regenerate with tuning' : 'Regenerate script'}
              </button>
            )}
          </div>
        </div>

        {/* Tuning Notes */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={notesId} className="field-label">
              Script tuning notes
            </label>
            {draft.notes.length > 0 && (
              <button
                type="button"
                onClick={() => onDraftChange({ ...draft, notes: '' })}
                className="btn btn-ghost btn-sm"
              >
                Clear notes
              </button>
            )}
          </div>
          <textarea
            id={notesId}
            rows={3}
            maxLength={referenceNotesMaxLength}
            value={draft.notes}
            placeholder="Describe the voice, pacing, or visual style to use — or click a quick direction below."
            onChange={(event) => onDraftChange({ ...draft, notes: event.target.value })}
            className="field-textarea"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_DIRECTIONS.map((chip) => {
                const applied = draft.notes.includes(chip.text);
                return (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={disabled || applied}
                    onClick={() => handleAppendDirection(chip.text)}
                    className={`ember-badge cursor-pointer transition-colors ${
                      applied
                        ? 'ember-badge-success opacity-80'
                        : 'ember-badge-neutral hover:bg-[var(--color-primary-container)] hover:text-[var(--color-on-primary-container)]'
                    }`}
                  >
                    {applied ? <Check className="size-3" aria-hidden="true" /> : '+'} {chip.label}
                  </button>
                );
              })}
            </div>
            <span className="text-xs ember-data text-[var(--color-on-surface-variant)]">
              {draft.notes.length.toLocaleString()} / {referenceNotesMaxLength.toLocaleString()}
            </span>
          </div>
        </div>

        {/* Style Samples Upload + Grid */}
        <div className="space-y-3 border-t border-[var(--color-outline-variant)] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={fileInputId} className="field-label">
              Style samples
            </label>
            {draft.files.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {distinctKinds >= 2 && (
                  <div role="group" aria-label="Filter style samples" className="ember-segmented">
                    {(
                      [
                        { id: 'all', label: `All (${draft.files.length})` },
                        counts.image > 0 ? { id: 'image', label: `Images (${counts.image})` } : null,
                        counts.video > 0 ? { id: 'video', label: `Videos (${counts.video})` } : null,
                        counts.text > 0 ? { id: 'text', label: `Text (${counts.text})` } : null,
                      ] as Array<{ id: FilterKind; label: string } | null>
                    )
                      .filter((item): item is { id: FilterKind; label: string } => item !== null)
                      .map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={activeFilter === item.id}
                          onClick={() => setFilter(item.id)}
                          className={`ember-segmented-btn ${
                            activeFilter === item.id ? 'ember-segmented-btn-active' : ''
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleClearAllFiles}
                  className="btn btn-ghost btn-sm"
                >
                  Clear all
                </button>
              </div>
            )}
          </div>

          {/* Dropzone */}
          <div
            onDragEnter={handleDragEnter}
            onDragLeave={handleDragLeave}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            className={`studio-well rounded-[var(--radius-lg)] border-2 border-dashed transition-colors ${
              draft.files.length > 0 ? 'p-4' : 'p-6'
            } ${
              isDragging
                ? 'border-[var(--color-primary)] bg-[var(--color-primary-container)]'
                : 'border-[var(--color-outline)] bg-[var(--color-surface-container-low)]'
            } ${atLimit ? 'opacity-70' : ''}`}
          >
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              multiple
              accept={ACCEPT_ATTR}
              aria-label="Upload samples"
              className="sr-only"
              disabled={disabled || atLimit}
              onChange={(event) => {
                handleAddFiles(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="size-10 rounded-[var(--radius-md)] bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] flex items-center justify-center shrink-0">
                  <Upload className="size-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                    {atLimit
                      ? `Maximum of ${referenceCount} samples attached`
                      : 'Drop images, videos, or text files here — or paste from clipboard'}
                  </p>
                  <p className="field-helper mt-0.5">
                    TXT, JPEG, PNG, WebP, MP4, or WebM · Up to {referenceCount} files, 20 MiB each · Video requires Gemini.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={disabled || atLimit}
                onClick={() => fileInputRef.current?.click()}
                className="btn btn-outline btn-sm shrink-0"
              >
                Browse files
              </button>
            </div>
          </div>

          {fileError && (
            <div role="alert" className="ember-alert ember-alert-error py-3">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-xs flex-1 min-w-0 break-words">{fileError}</p>
              <button
                type="button"
                className="btn-icon btn-icon-sm shrink-0 -mr-1 -my-1"
                aria-label="Dismiss file error"
                onClick={() => setFileError('')}
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {/* Thumbnail Grid */}
          {visibleFiles.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {visibleFiles.map((file, idx) => {
                const kind = classifyReferenceFile(file);
                const url = objectUrls.get(file);
                const meta = mediaMeta.get(file);
                const tMeta = textMeta.get(file);
                const subline = [
                  formatReferenceBytes(file.size),
                  meta?.width && meta?.height ? `${meta.width}×${meta.height}` : null,
                  meta?.duration ? formatMediaDuration(meta.duration) : null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <div
                    key={`${file.name}-${file.size}-${file.lastModified}-${idx}`}
                    className="ember-card-interactive overflow-hidden flex flex-col min-w-0 group"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      aria-label={`Preview ${file.name}`}
                      className="relative aspect-[16/10] w-full bg-[var(--color-surface-container)] overflow-hidden text-left cursor-pointer border-b border-[var(--color-outline-variant)]"
                    >
                      {kind === 'image' && url && (
                        <img
                          src={url}
                          alt={file.name}
                          className="w-full h-full object-cover"
                          onLoad={(event) => {
                            const img = event.currentTarget;
                            if (img.naturalWidth && img.naturalHeight) {
                              recordMediaMeta(file, {
                                width: img.naturalWidth,
                                height: img.naturalHeight,
                              });
                            }
                          }}
                        />
                      )}

                      {kind === 'video' && url && (
                        <>
                          <video
                            src={`${url}#t=0.001`}
                            muted
                            playsInline
                            preload="metadata"
                            className="w-full h-full object-cover bg-black"
                            onLoadedMetadata={(event) => {
                              const video = event.currentTarget;
                              recordMediaMeta(file, {
                                width: video.videoWidth || undefined,
                                height: video.videoHeight || undefined,
                                duration: Number.isFinite(video.duration) ? video.duration : undefined,
                              });
                            }}
                          />
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 flex items-center justify-center pointer-events-none transition-opacity group-hover:opacity-0"
                          >
                            <span className="size-9 rounded-full bg-black/65 text-white flex items-center justify-center">
                              <Play className="size-4 ml-0.5 fill-current" />
                            </span>
                          </span>
                          {meta?.duration ? (
                            <span className="absolute bottom-2 right-2 rounded-[var(--radius-sm)] bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold ember-data text-white">
                              {formatMediaDuration(meta.duration)}
                            </span>
                          ) : null}
                        </>
                      )}

                      {kind === 'text' && (
                        <div className="w-full h-full p-3 pt-8 bg-[var(--color-code-bg)] overflow-hidden">
                          {tMeta?.excerpt ? (
                            <p className="font-mono text-[11px] leading-4 text-[var(--color-on-surface-variant)] line-clamp-4 whitespace-pre-wrap break-words">
                              {tMeta.excerpt}
                            </p>
                          ) : (
                            <div className="h-full flex items-center justify-center text-[var(--color-on-surface-variant)]">
                              <FileText className="size-6" aria-hidden="true" />
                            </div>
                          )}
                        </div>
                      )}

                      {!url && kind === 'image' && (
                        <div className="w-full h-full flex items-center justify-center text-[var(--color-on-surface-variant)]">
                          <ImageIcon className="size-6" aria-hidden="true" />
                        </div>
                      )}
                      {!url && kind === 'video' && (
                        <div className="w-full h-full flex items-center justify-center text-[var(--color-on-surface-variant)]">
                          <Film className="size-6" aria-hidden="true" />
                        </div>
                      )}

                      <span className={`ember-badge ${kindBadgeClass(kind)} absolute top-2 left-2 !min-h-5 !px-1.5 !text-[10px]`}>
                        {referenceExtensionLabel(file)}
                      </span>

                      <span
                        aria-hidden="true"
                        className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100"
                      >
                        <span className="inline-flex items-center gap-1 rounded-[var(--radius-full)] bg-black/80 px-2.5 py-1 text-xs font-semibold text-white">
                          <Eye className="size-3.5" />
                          Preview
                        </span>
                      </span>
                    </button>

                    <div className="p-2.5 flex items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <p
                          className="text-xs font-semibold text-[var(--color-on-surface)] truncate"
                          title={file.name}
                        >
                          {file.name}
                        </p>
                        <p className="text-[11px] ember-data text-[var(--color-on-surface-variant)] truncate">
                          {subline}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`Remove ${file.name}`}
                        title="Remove"
                        onClick={() => handleRemoveFile(file)}
                        className="btn-icon btn-icon-sm shrink-0"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Reference Links (YouTube / TikTok / Instagram) */}
        <div className="space-y-3 border-t border-[var(--color-outline-variant)] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <label htmlFor={linkInputId} className="field-label">
                Reference links
              </label>
              <p className="field-helper">
                YouTube links are watched directly by Gemini when selected. TikTok &amp; Instagram links send metadata and your note (upload the MP4 above for full video analysis).
              </p>
            </div>
            {links.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setLinkError('');
                  setPreviewLinkId(null);
                  updateLinks(() => []);
                }}
                className="btn btn-ghost btn-sm shrink-0"
              >
                Clear links
              </button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id={linkInputId}
              type="url"
              value={linkInput}
              disabled={disabled || atLinkLimit}
              placeholder={
                atLinkLimit
                  ? `Maximum of ${referenceLinkCount} links attached`
                  : 'Paste a YouTube, TikTok, or Instagram URL…'
              }
              onChange={(event) => {
                setLinkInput(event.target.value);
                if (linkError) setLinkError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddLink();
                }
              }}
              className="field-input flex-1 min-w-0"
            />
            <button
              type="button"
              disabled={disabled || atLinkLimit || !linkInput.trim()}
              onClick={handleAddLink}
              className="btn btn-outline shrink-0"
            >
              <Plus className="size-4" aria-hidden="true" />
              Add link
            </button>
          </div>

          {linkError && (
            <div role="alert" className="ember-alert ember-alert-error py-3">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-xs flex-1 min-w-0 break-words">{linkError}</p>
              <button
                type="button"
                className="btn-icon btn-icon-sm shrink-0 -mr-1 -my-1"
                aria-label="Dismiss link error"
                onClick={() => setLinkError('')}
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {links.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {links.map((link) => {
                const platformLabel = referencePlatformLabel(link.platform);
                const capability = linkCapability(link.platform, scriptProvider);
                const displayTitle = link.title || compactUrlLabel(link.url);
                return (
                  <div
                    key={link.id}
                    className="ember-card-interactive overflow-hidden flex flex-col min-w-0 group"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewLinkId(link.id)}
                      aria-label={`Preview ${displayTitle}`}
                      className="relative aspect-[16/10] w-full bg-[var(--color-surface-container)] overflow-hidden text-left cursor-pointer border-b border-[var(--color-outline-variant)]"
                    >
                      {link.thumbnailDataUrl ? (
                        <img
                          src={link.thumbnailDataUrl}
                          alt={displayTitle}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-[var(--color-on-surface-variant)] p-3">
                          {link.status === 'loading' ? (
                            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Link2 className="size-5" aria-hidden="true" />
                          )}
                          <span className="text-[11px] font-medium">
                            {link.status === 'loading' ? 'Fetching preview…' : platformLabel}
                          </span>
                        </div>
                      )}

                      <span className={`ember-badge ${platformBadgeClass(link.platform)} absolute top-2 left-2 !min-h-5 !px-1.5 !text-[10px]`}>
                        {platformLabel}
                      </span>
                      <span className={`ember-badge ${capability.badgeClass} absolute bottom-2 left-2 !min-h-5 !px-1.5 !text-[10px]`}>
                        {capability.label}
                      </span>

                      <span
                        aria-hidden="true"
                        className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100"
                      >
                        <span className="inline-flex items-center gap-1 rounded-[var(--radius-full)] bg-black/80 px-2.5 py-1 text-xs font-semibold text-white">
                          <Eye className="size-3.5" />
                          Preview
                        </span>
                      </span>
                    </button>

                    <div className="p-2.5 space-y-2 min-w-0">
                      <div className="flex items-start justify-between gap-1.5 min-w-0">
                        <div className="min-w-0">
                          <p
                            className="text-xs font-semibold text-[var(--color-on-surface)] truncate"
                            title={displayTitle}
                          >
                            {displayTitle}
                          </p>
                          <p className="text-[11px] text-[var(--color-on-surface-variant)] truncate">
                            {link.author || compactUrlLabel(link.url)}
                          </p>
                        </div>
                        <div className="flex items-center shrink-0">
                          <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${displayTitle} in new tab`}
                            title="Open link"
                            className="btn-icon btn-icon-sm"
                          >
                            <ExternalLink className="size-3.5" />
                          </a>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`Remove ${displayTitle}`}
                            title="Remove"
                            onClick={() => handleRemoveLink(link.id)}
                            className="btn-icon btn-icon-sm"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        disabled={disabled}
                        maxLength={referenceLinkNoteMaxLength}
                        value={link.note}
                        aria-label={`Note for ${displayTitle}`}
                        placeholder="Note: what to copy…"
                        onChange={(event) => handleUpdateLinkNote(link.id, event.target.value)}
                        className="field-input !min-h-8 !py-1 !px-2 !text-xs"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </fieldset>

      {previewIndex >= 0 && (
        <AssetPreviewModal
          files={visibleFiles}
          activeIndex={previewIndex}
          objectUrls={objectUrls}
          mediaMeta={mediaMeta}
          disabled={disabled}
          onClose={() => setPreviewFile(null)}
          onNavigate={(nextIndex) => setPreviewFile(visibleFiles[nextIndex] ?? null)}
          onRemove={(index) => {
            const target = visibleFiles[index];
            if (target) handleRemoveFile(target);
          }}
        />
      )}
      {previewLink && (
        <LinkPreviewModal
          link={previewLink}
          scriptProvider={scriptProvider}
          disabled={disabled}
          onClose={() => setPreviewLinkId(null)}
          onChangeNote={(note) => handleUpdateLinkNote(previewLink.id, note)}
          onRemove={() => handleRemoveLink(previewLink.id)}
        />
      )}
    </>
  );
}
