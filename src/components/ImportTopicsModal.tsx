import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { PROVIDERS, type TextProviderId } from '../types/admin';
import {
  ALLOWED_TOPIC_UPLOAD_EXTENSIONS,
  type CommitTopicImportResponse,
  type TopicParseProgressEvent,
  type TopicParseResult,
} from '../types/topicImport';
import {
  commitTopicImport,
  newIdempotencyKey,
  parseTopicTemplateFile,
  topicImportTemplateUrl,
} from '../utils/apiClient';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { useFocusTrap } from '../utils/useFocusTrap';
import { ErrorReference } from './ErrorReference';

interface ImportTopicsModalProps {
  open: boolean;
  parserProvider?: TextProviderId;
  onClose: () => void;
  onImported: (result: CommitTopicImportResponse) => void | Promise<void>;
  onOpenAdminRouting?: () => void;
}

const ACCEPT_ATTR = [
  ...ALLOWED_TOPIC_UPLOAD_EXTENSIONS,
  'application/pdf',
  'text/markdown',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
].join(',');

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fileBadgeLabel(name: string): string {
  const match = /\.([^.]+)$/.exec(name);
  return match ? match[1].toUpperCase() : 'FILE';
}

export function ImportTopicsModal({
  open,
  parserProvider = 'gemini',
  onClose,
  onImported,
  onOpenAdminRouting,
}: ImportTopicsModalProps) {
  const configuredProviderLabel = PROVIDERS[parserProvider]?.label ?? 'Google Gemini';

  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [progressEvent, setProgressEvent] = useState<TopicParseProgressEvent | null>(null);
  const [parseResult, setParseResult] = useState<TopicParseResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reviewSearch, setReviewSearch] = useState('');
  const [placement, setPlacement] = useState<'top' | 'bottom'>('top');
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setIsDragging(false);
    setParsing(false);
    setUploadPct(0);
    setProgressEvent(null);
    setParseResult(null);
    setSelectedIds(new Set());
    setReviewSearch('');
    setPlacement('top');
    setCommitting(false);
    setError(null);
  }, [open]);

  const handleClose = () => {
    if (parsing) {
      abortRef.current?.abort();
      return;
    }
    if (committing) return;
    onClose();
  };

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: handleClose,
    initialFocusRef: closeBtnRef,
  });

  const activeProviderLabel = progressEvent?.providerLabel ?? parseResult?.providerLabel ?? configuredProviderLabel;
  const activeModel = progressEvent?.model ?? parseResult?.model ?? '';

  // Compute overall percentage: upload takes 0..15%, server extraction/AI parsing reports 16..98%.
  const overallPercent = useMemo(() => {
    if (!parsing) return parseResult ? 100 : 0;
    if (progressEvent) return Math.max(15, Math.min(99, progressEvent.percent));
    return Math.min(15, Math.round((uploadPct / 100) * 15));
  }, [parsing, parseResult, progressEvent, uploadPct]);

  const pillarByLower = useMemo(() => {
    const map = new Map<string, TopicParseResult['pillars'][number]>();
    for (const p of parseResult?.pillars ?? []) {
      map.set(p.name.toLowerCase(), p);
    }
    return map;
  }, [parseResult]);

  const duplicateCount = useMemo(
    () => (parseResult?.topics ?? []).filter((t) => Boolean(t.duplicateOfTopicCode)).length,
    [parseResult],
  );

  const filteredTopics = useMemo(() => {
    const topics = parseResult?.topics ?? [];
    const q = reviewSearch.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter((t) =>
      `${t.pillarName} ${t.title} ${t.learningPearl}`.toLowerCase().includes(q),
    );
  }, [parseResult, reviewSearch]);

  const groupedReview = useMemo(() => {
    const groups: Array<{
      pillarName: string;
      pillarMeta?: TopicParseResult['pillars'][number];
      topics: TopicParseResult['topics'];
    }> = [];
    const indexByLower = new Map<string, number>();
    for (const topic of filteredTopics) {
      const key = topic.pillarName.toLowerCase();
      let idx = indexByLower.get(key);
      if (idx === undefined) {
        idx = groups.length;
        indexByLower.set(key, idx);
        groups.push({
          pillarName: topic.pillarName,
          pillarMeta: pillarByLower.get(key),
          topics: [],
        });
      }
      groups[idx].topics.push(topic);
    }
    return groups;
  }, [filteredTopics, pillarByLower]);

  const selectedSummary = useMemo(() => {
    if (!parseResult) return { topicCount: 0, pillarCount: 0, newPillarCount: 0 };
    const selectedTopics = parseResult.topics.filter((t) => selectedIds.has(t.id));
    const pillarNames = new Set(selectedTopics.map((t) => t.pillarName.toLowerCase()));
    let newPillarCount = 0;
    for (const key of pillarNames) {
      if (!pillarByLower.get(key)?.matchedPillarId) newPillarCount += 1;
    }
    return {
      topicCount: selectedTopics.length,
      pillarCount: pillarNames.size,
      newPillarCount,
    };
  }, [parseResult, selectedIds, pillarByLower]);

  if (!open) return null;

  const startParse = async (pickedFile: File) => {
    setError(null);
    setParseResult(null);
    setProgressEvent(null);
    setUploadPct(0);
    setParsing(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await parseTopicTemplateFile({
        file: pickedFile,
        signal: controller.signal,
        onUploadProgress: setUploadPct,
        onProgress: setProgressEvent,
      });
      setParseResult(result);
      setSelectedIds(new Set(result.topics.map((t) => t.id)));
      setReviewSearch('');
    } catch (err) {
      if (controller.signal.aborted) {
        setError({ message: 'Parsing cancelled.' });
      } else {
        setError(toErrorNotice(err, 'Could not parse this file.'));
      }
    } finally {
      abortRef.current = null;
      setParsing(false);
    }
  };

  const acceptFile = (picked: File | null) => {
    setError(null);
    if (!picked) return;
    const lower = picked.name.toLowerCase();
    const okExt = ALLOWED_TOPIC_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      setError({
        message:
          'Unsupported file format. Please choose a PDF (.pdf), Markdown (.md), Excel (.xls, .xlsx), or Word (.doc, .docx) file.',
      });
      return;
    }
    setFile(picked);
    void startParse(picked);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (parsing || committing) return;
    const dropped = event.dataTransfer.files?.[0] ?? null;
    acceptFile(dropped);
  };

  const handleToggleTopic = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleTogglePillarGroup = (topicIds: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allChecked = topicIds.every((id) => next.has(id));
      for (const id of topicIds) {
        if (allChecked) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const handleSkipDuplicates = () => {
    if (!parseResult) return;
    setSelectedIds(
      new Set(
        parseResult.topics
          .filter((t) => !t.duplicateOfTopicCode)
          .map((t) => t.id),
      ),
    );
  };

  const handleCommit = async () => {
    if (!parseResult || committing) return;
    const items = parseResult.topics
      .filter((t) => selectedIds.has(t.id))
      .map((t) => ({
        pillarName: t.pillarName,
        title: t.title,
        learningPearl: t.learningPearl,
      }));
    if (items.length === 0) {
      setError({ message: 'Select at least one topic to import.' });
      return;
    }

    setCommitting(true);
    setError(null);
    try {
      const response = await commitTopicImport(
        { placement, items },
        { idempotencyKey: newIdempotencyKey() },
      );
      await onImported(response);
      onClose();
    } catch (err) {
      setError(toErrorNotice(err, 'Could not import the parsed topics into the queue.'));
    } finally {
      setCommitting(false);
    }
  };

  const resetToUpload = () => {
    setFile(null);
    setParseResult(null);
    setProgressEvent(null);
    setUploadPct(0);
    setSelectedIds(new Set());
    setReviewSearch('');
    setError(null);
  };

  const uploadDone = uploadPct >= 100 || Boolean(progressEvent);
  const extractDone =
    progressEvent?.phase === 'parsing' || progressEvent?.phase === 'finalizing';
  const parsingActive =
    progressEvent?.phase === 'parsing' || progressEvent?.phase === 'finalizing';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-topics-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !parsing && !committing) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`ember-modal w-full ${
          parseResult ? 'max-w-[760px]' : 'max-w-[600px]'
        } max-h-[calc(100vh-32px)] overflow-y-auto space-y-5`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="ember-overline text-[var(--color-primary-strong)]">
              Stage 1 · Bulk template import
            </p>
            <h2
              id="import-topics-modal-title"
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              Import pillars, topics &amp; pearls
            </h2>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              Drag and drop a PDF, Markdown (.md), Excel (.xls/.xlsx), or Word (.doc/.docx) file — or download a blank template to fill in and upload.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label={parsing ? 'Cancel parsing' : 'Close import modal'}
            title={parsing ? 'Cancel parsing' : 'Close modal'}
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Configured AI Parser Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Sparkles className="size-3.5 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
            <span className="text-[var(--color-on-surface-variant)]">AI parser:</span>
            <span className="font-semibold text-[var(--color-on-surface)]">
              {activeProviderLabel}
            </span>
            {activeModel && (
              <code className="font-mono text-[11px] rounded-[var(--radius-sm)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-on-surface-variant)]">
                {activeModel}
              </code>
            )}
          </div>
          {onOpenAdminRouting && !parsing && !committing && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAdminRouting();
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary-strong)] hover:underline underline-offset-2 cursor-pointer"
            >
              <Settings2 className="size-3.5" aria-hidden="true" />
              Change in Admin
            </button>
          )}
        </div>

        {/* VIEW 1 & 2: Dropzone + Template Downloads + Live AI Progress Bar */}
        {!parseResult && (
          <div className="space-y-4">
            {/* Drag & Drop Upload Zone */}
            <div
              data-testid="topic-import-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                if (!parsing) setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-[var(--radius-lg)] border-2 border-dashed p-6 text-center transition-colors ${
                isDragging
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary-container)]'
                  : 'border-[var(--color-outline)] bg-[var(--color-surface-container-low)]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT_ATTR}
                aria-label="Choose pillar, topic, and pearl template file"
                className="hidden"
                disabled={parsing}
                onChange={(e) => {
                  acceptFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />

              {file && !parsing ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="size-10 rounded-[var(--radius-md)] bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] flex items-center justify-center shrink-0 ember-data text-xs font-bold">
                      {fileBadgeLabel(file.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
                        {file.name}
                      </p>
                      <p className="text-xs ember-data text-[var(--color-on-surface-variant)]">
                        {formatBytes(file.size)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="btn btn-outline btn-sm"
                    >
                      Choose another
                    </button>
                    <button
                      type="button"
                      onClick={() => void startParse(file)}
                      className="btn btn-primary btn-sm"
                    >
                      <Sparkles className="size-3.5" />
                      Retry parse
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <Upload className="size-7 text-[var(--color-on-surface-variant)] mx-auto" aria-hidden="true" />
                  <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                    {parsing
                      ? `Parsing ${file?.name ?? 'document'}…`
                      : 'Drag and drop your file here, or browse your computer'}
                  </p>
                  <p className="text-xs text-[var(--color-on-surface-variant)]">
                    Supports <span className="font-medium text-[var(--color-on-surface)]">.PDF</span>,{' '}
                    <span className="font-medium text-[var(--color-on-surface)]">.MD</span>,{' '}
                    <span className="font-medium text-[var(--color-on-surface)]">.XLS / .XLSX</span>, and{' '}
                    <span className="font-medium text-[var(--color-on-surface)]">.DOC / .DOCX</span> · up to 50 MB
                  </p>
                  {!parsing && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="btn btn-primary btn-sm mt-1"
                    >
                      <Upload className="size-3.5" />
                      Select file to parse
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Live AI Parsing Progress Bar */}
            {parsing && file && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                role="status"
                aria-live="polite"
                data-testid="topic-import-progress"
                className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] overflow-hidden"
              >
                <div className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Loader2
                        className="size-4 shrink-0 animate-spin text-[var(--color-primary-strong)]"
                        aria-hidden="true"
                      />
                      <p className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
                        {progressEvent
                          ? `Parsing with ${activeProviderLabel}…`
                          : `Uploading ${file.name}…`}
                      </p>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                      {progressEvent?.message ??
                        `${uploadPct}% uploaded · Sending to ${configuredProviderLabel}`}
                    </p>
                  </div>
                  <span className="ember-badge ember-badge-brand ember-data shrink-0">
                    {overallPercent}%
                  </span>
                </div>

                {/* Primary Progress Track */}
                <div className="px-4 pb-3">
                  <div
                    role="progressbar"
                    aria-valuenow={overallPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Parsing with ${activeProviderLabel}`}
                    className="h-2 w-full overflow-hidden rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)]"
                  >
                    <motion.div
                      className="h-full rounded-[var(--radius-xs)] bg-[var(--color-primary)]"
                      initial={false}
                      animate={{ width: `${overallPercent}%` }}
                      transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
                    />
                  </div>
                </div>

                {/* Stage Breakdown */}
                <ul className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)] px-4 text-xs">
                  <li className="py-2 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-surface)] truncate">
                      {uploadDone ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      ) : (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
                      )}
                      <span className="truncate">{file.name}</span>
                    </span>
                    <span className="ember-data text-[var(--color-on-surface-variant)] shrink-0">
                      {formatBytes(file.size)} · {uploadDone ? '100%' : `${uploadPct}%`}
                    </span>
                  </li>
                  <li className="py-2 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-surface)]">
                      {extractDone ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      ) : uploadDone ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
                      ) : (
                        <span className="size-3.5 inline-block rounded-full border border-[var(--color-outline)]" />
                      )}
                      Extract document content
                    </span>
                    <span className="text-[var(--color-on-surface-variant)] shrink-0">
                      {extractDone
                        ? 'Ready'
                        : progressEvent?.phase === 'rendering'
                          ? 'Rendering PDF pages'
                          : uploadDone
                            ? 'Reading…'
                            : 'Queued'}
                    </span>
                  </li>
                  <li className="py-2 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-surface)]">
                      {parsingActive ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
                      ) : (
                        <span className="size-3.5 inline-block rounded-full border border-[var(--color-outline)]" />
                      )}
                      Parse pillars, topics &amp; pearls ({activeProviderLabel})
                    </span>
                    <span className="ember-data text-[var(--color-on-surface-variant)] shrink-0">
                      {progressEvent?.currentBatch && progressEvent?.totalBatches
                        ? `Batch ${progressEvent.currentBatch}/${progressEvent.totalBatches}`
                        : progressEvent?.phase === 'finalizing'
                          ? 'Finalizing…'
                          : parsingActive
                            ? 'Analyzing…'
                            : 'Waiting'}
                    </span>
                  </li>
                </ul>
              </motion.div>
            )}

            {/* Empty Template Downloads */}
            <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 space-y-3">
              <div>
                <p className="text-xs font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                  <Download className="size-3.5 text-[var(--color-primary-strong)]" aria-hidden="true" />
                  Download an empty template
                </p>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                  Start from a pre-formatted blank template with <strong>Pillar</strong>, <strong>Topic Title</strong>, and <strong>Learning Pearl</strong> columns, fill it in, and drop it above.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={topicImportTemplateUrl('doc')}
                  download="mustangmation-topics-template.doc"
                  className="btn btn-outline btn-sm"
                >
                  <FileText className="size-3.5 text-[var(--color-tertiary)]" aria-hidden="true" />
                  Word template (.doc)
                </a>
                <a
                  href={topicImportTemplateUrl('xls')}
                  download="mustangmation-topics-template.xls"
                  className="btn btn-outline btn-sm"
                >
                  <FileSpreadsheet className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
                  Excel template (.xls)
                </a>
                <a
                  href={topicImportTemplateUrl('md')}
                  download="mustangmation-topics-template.md"
                  className="btn btn-outline btn-sm"
                >
                  <FileCode2 className="size-3.5 text-[var(--color-on-surface-variant)]" aria-hidden="true" />
                  Markdown (.md)
                </a>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 3: Review Parsed Pillars, Topics & Pearls */}
        {parseResult && (
          <div className="space-y-4">
            {/* Summary Banner */}
            <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-success-container)]/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <CheckCircle2 className="size-4 text-[var(--color-success)] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                    Extracted {parseResult.topics.length}{' '}
                    {parseResult.topics.length === 1 ? 'topic' : 'topics'} across{' '}
                    {parseResult.pillars.length}{' '}
                    {parseResult.pillars.length === 1 ? 'pillar' : 'pillars'}
                  </p>
                  <p className="text-xs text-[var(--color-on-surface-variant)] truncate">
                    {parseResult.filename}
                    {parseResult.pageCount ? ` · ${parseResult.pageCount} pages` : ''} · Parsed by{' '}
                    {parseResult.providerLabel}
                    {parseResult.model ? ` (${parseResult.model})` : ''}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <span className="ember-badge ember-badge-brand ember-data">
                  {selectedSummary.topicCount} selected
                </span>
                {selectedSummary.newPillarCount > 0 && (
                  <span className="ember-badge ember-badge-info inline-flex items-center gap-1">
                    <FolderPlus className="size-3" aria-hidden="true" />
                    {selectedSummary.newPillarCount} new{' '}
                    {selectedSummary.newPillarCount === 1 ? 'pillar' : 'pillars'}
                  </span>
                )}
              </div>
            </div>

            {parseResult.warnings.length > 0 && (
              <div role="status" className="ember-alert ember-alert-warning py-2.5 text-xs">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-0.5">
                  {parseResult.warnings.map((w, idx) => (
                    <p key={idx}>{w}</p>
                  ))}
                </div>
              </div>
            )}

            {/* Review Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 min-w-0">
                <Search className="size-3.5 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={reviewSearch}
                  onChange={(e) => setReviewSearch(e.target.value)}
                  placeholder="Filter extracted pillars, topics, or pearls…"
                  aria-label="Filter extracted topics"
                  className="field-input pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(parseResult.topics.map((t) => t.id)))}
                  className="btn btn-outline btn-sm text-xs"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="btn btn-outline btn-sm text-xs"
                >
                  Clear
                </button>
                {duplicateCount > 0 && (
                  <button
                    type="button"
                    onClick={handleSkipDuplicates}
                    className="btn btn-outline btn-sm text-xs"
                  >
                    Skip {duplicateCount} duplicate{duplicateCount === 1 ? '' : 's'}
                  </button>
                )}
              </div>
            </div>

            {/* Queue Placement */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[var(--color-on-surface-variant)]">
                Queue placement:
              </span>
              <div role="group" aria-label="Imported topic queue placement" className="ember-segmented">
                <button
                  type="button"
                  aria-pressed={placement === 'top'}
                  onClick={() => setPlacement('top')}
                  className={`ember-segmented-btn ${placement === 'top' ? 'ember-segmented-btn-active' : ''}`}
                >
                  Top of queue
                </button>
                <button
                  type="button"
                  aria-pressed={placement === 'bottom'}
                  onClick={() => setPlacement('bottom')}
                  className={`ember-segmented-btn ${placement === 'bottom' ? 'ember-segmented-btn-active' : ''}`}
                >
                  Bottom of queue
                </button>
              </div>
            </div>

            {/* Grouped Extracted Topics List */}
            <div className="max-h-[340px] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] divide-y divide-[var(--color-outline-variant)]">
              {groupedReview.length === 0 ? (
                <p className="p-6 text-center text-xs text-[var(--color-on-surface-variant)]">
                  No extracted topics match your filter.
                </p>
              ) : (
                groupedReview.map((group) => {
                  const groupIds = group.topics.map((t) => t.id);
                  const checkedInGroup = groupIds.filter((id) => selectedIds.has(id)).length;
                  const allGroupChecked = checkedInGroup === groupIds.length && groupIds.length > 0;
                  return (
                    <div key={group.pillarName} className="bg-[var(--color-surface)]">
                      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 px-3.5 py-2 bg-[var(--color-surface-container)] border-b border-[var(--color-outline-variant)]">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allGroupChecked}
                            onChange={() => handleTogglePillarGroup(groupIds)}
                            className="size-3.5 shrink-0"
                          />
                          <span className="text-xs font-semibold text-[var(--color-on-surface)] truncate">
                            {group.pillarName}
                          </span>
                        </label>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {group.pillarMeta?.matchedPillarCode ? (
                            <span className="ember-badge ember-badge-neutral min-h-[20px] px-1.5 text-[11px]">
                              Matches P{group.pillarMeta.matchedPillarCode}
                            </span>
                          ) : (
                            <span className="ember-badge ember-badge-info min-h-[20px] px-1.5 text-[11px]">
                              New pillar
                            </span>
                          )}
                          <span className="ember-data text-[11px] text-[var(--color-on-surface-variant)]">
                            {checkedInGroup}/{groupIds.length}
                          </span>
                        </div>
                      </div>
                      <ul className="divide-y divide-[var(--color-outline-variant)]">
                        {group.topics.map((topic) => {
                          const checked = selectedIds.has(topic.id);
                          return (
                            <li
                              key={topic.id}
                              className={`px-3.5 py-2.5 transition-colors ${
                                checked ? 'bg-[var(--color-surface)]' : 'bg-[var(--color-surface-container-low)]/60 opacity-65'
                              }`}
                            >
                              <label className="flex items-start gap-2.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => handleToggleTopic(topic.id)}
                                  className="size-3.5 mt-0.5 shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-semibold text-[var(--color-on-surface)]">
                                      {topic.title}
                                    </span>
                                    {topic.duplicateOfTopicCode && (
                                      <span className="ember-badge ember-badge-warning min-h-[18px] px-1.5 text-[10px]">
                                        Exists as #{topic.duplicateOfTopicCode}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] leading-4">
                                    {topic.learningPearl}
                                  </p>
                                </div>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <p className="break-words">{error.message}</p>
              <ErrorReference correlationId={error.correlationId} className="mt-1" />
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)]">
          <div>
            {parseResult && !committing && (
              <button
                type="button"
                onClick={resetToUpload}
                className="btn btn-outline btn-sm"
              >
                Upload another file
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={committing}
              className="btn btn-outline"
            >
              {parsing ? 'Cancel parsing' : 'Cancel'}
            </button>
            {parseResult && (
              <button
                type="button"
                disabled={committing || selectedSummary.topicCount === 0}
                aria-busy={committing}
                onClick={() => void handleCommit()}
                className="btn btn-primary"
              >
                {committing ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="size-4" aria-hidden="true" />
                )}
                {committing
                  ? 'Importing…'
                  : `Import ${selectedSummary.topicCount} ${
                      selectedSummary.topicCount === 1 ? 'topic' : 'topics'
                    } to queue`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
