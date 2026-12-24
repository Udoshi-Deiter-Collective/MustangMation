import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Loader2, Minus, Play, Plus } from 'lucide-react';
import type { CaptionWord } from '../types/media';
import type { CaptionTimingsView, StoryboardScene } from '../types/pipeline';
import {
  groupByCaptionLine,
  isDirty,
  nudgeWord,
  resetWord,
  round2,
  setWordTime,
  sourceLabel,
  validateTimings,
} from '../utils/captionTimingEdit';
import { renderVideoFrame } from '../utils/canvasRenderer';
import { ensureBrandFonts } from '../utils/fonts';
import { fetchCaptionTimings, saveCaptionTimings } from '../utils/mediaQaApi';
import { StudioApiError } from '../utils/apiError';
import { pushErrorToast, pushToast } from '../utils/toast';
import { Waveform } from './aicanvas/andromeda/components/Waveform';

interface WordTimingEditorProps {
  topicId: number;
  scenes: StoryboardScene[];
  topicTitle: string;
  masterAudioUrl: string | null;
  onSaved: () => void;
}

const STEP = 0.05;
const SHIFT_STEP = 0.25;
const PREVIEW_TAIL_SEC = 0.5;

function formatTime(value: number): string {
  return value.toFixed(2);
}

function parseTime(text: string): number | null {
  const parsed = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(parsed) ? parsed : null;
}

interface TimeInputProps {
  label: string;
  value: number;
  describedBy?: string;
  invalid: boolean;
  onCommit: (value: number) => void;
}

/** Text input that keeps what the editor typed until blur so partial values like "1." are not rewritten. */
function TimeInput({ label, value, describedBy, invalid, onCommit }: TimeInputProps) {
  const [text, setText] = useState<string | null>(null);

  const commit = (raw: string) => {
    const parsed = parseTime(raw);
    if (parsed !== null) onCommit(round2(parsed));
    setText(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      if (event.key === 'Enter') commit(event.currentTarget.value);
      return;
    }
    event.preventDefault();
    const base = parseTime(event.currentTarget.value) ?? value;
    const next = Math.max(0, round2(base + (event.key === 'ArrowUp' ? STEP : -STEP)));
    onCommit(next);
    setText(null);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className="field-input w-full md:w-24 ember-data text-right"
      value={text ?? formatTime(value)}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}

export function WordTimingEditor({ topicId, scenes, topicTitle, masterAudioUrl, onSaved }: WordTimingEditorProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<CaptionTimingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [draft, setDraft] = useState<CaptionWord[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const loadedOnce = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setStale(false);
    try {
      const next = await fetchCaptionTimings(topicId);
      setView(next);
      setDraft(next.words);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load word timings.');
    } finally {
      setLoading(false);
    }
  }, [topicId]);

  // A different topic is a different timing set; collapse and forget the old one.
  useEffect(() => {
    loadedOnce.current = false;
    setView(null);
    setDraft([]);
    setOpen(false);
    setConfirmReset(false);
    setStale(false);
  }, [topicId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !loadedOnce.current) {
      loadedOnce.current = true;
      void load();
    }
  };

  const savedWords = view?.words ?? [];
  const errors = useMemo(() => validateTimings(draft, view?.durationSec ?? 0), [draft, view?.durationSec]);
  const hasErrors = Object.keys(errors).length > 0;
  const dirty = view !== null && isDirty(draft, savedWords);
  const groups = useMemo(() => groupByCaptionLine(draft), [draft]);
  const label = view ? sourceLabel(view) : '';

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  const stopPreview = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    audioRef.current?.pause();
    setPreviewIndex(null);
  }, []);

  useEffect(() => stopPreview, [stopPreview]);

  const startPreview = async (index: number) => {
    stopPreview();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || draft.length === 0) return;
    const group = groupByCaptionLine(draft).find((g) => g.words.some((entry) => entry.index === index));
    const line = group?.lines.find((indexes) => indexes.includes(index)) ?? [index];
    const first = line[0];
    const last = line[line.length - 1];
    const from = first > 0 ? draft[first - 1].end : 0;
    const to = draft[last].end + PREVIEW_TAIL_SEC;
    await ensureBrandFonts();

    const audio = audioRef.current;
    const wallStart = performance.now();
    if (audio && masterAudioUrl) {
      audio.currentTime = from;
      // Explicit click only; a rejected play() just leaves the preview silent.
      void audio.play().catch(() => undefined);
    }
    setPreviewIndex(index);
    const words = draft;
    const tick = () => {
      const timeSec = audio && masterAudioUrl && !audio.paused ? audio.currentTime : from + (performance.now() - wallStart) / 1000;
      renderVideoFrame(ctx, {
        scenes,
        topicTitle,
        timeSec,
        overlay: 'none',
        includeBrandMark: false,
        captionWords: words,
      });
      if (timeSec >= to) {
        stopPreview();
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  };

  const updateDraft = (next: CaptionWord[]) => {
    setConfirmReset(false);
    setDraft(next);
  };

  const nudge = (index: number, direction: 1 | -1, shift: boolean) => {
    updateDraft(nudgeWord(draft, index, direction * (shift ? SHIFT_STEP : STEP)));
  };

  const save = async (request: 'words' | 'reset') => {
    if (!view) return;
    setSaving(true);
    try {
      const next = await saveCaptionTimings(
        topicId,
        request === 'reset'
          ? { basis: view.basis, reset: true }
          : { basis: view.basis, words: draft.map((word) => ({ start: word.start, end: word.end })) },
      );
      setView(next);
      setDraft(next.words);
      setConfirmReset(false);
      pushToast('Timings saved. The master needs a new render.', 'success');
      onSaved();
    } catch (err) {
      if (err instanceof StudioApiError && (err.code === 'TIMINGS_STALE' || err.code === 'RUN_CHANGED')) {
        setStale(true);
      } else {
        pushErrorToast(err, 'Could not save the timings. Check the values and try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const panelId = `word-timing-panel-${topicId}`;
  const editedIndexes = useMemo(() => {
    const base = view?.baseline ?? [];
    return new Set(
      draft.flatMap((word, i) => {
        const original = base[i];
        return original && (Math.abs(word.start - original.start) >= 0.005 || Math.abs(word.end - original.end) >= 0.005)
          ? [i]
          : [];
      }),
    );
  }, [draft, view?.baseline]);

  return (
    <div data-testid="word-timing-editor" className="pt-4 border-t border-[var(--color-outline-variant)] space-y-3">
      <button
        type="button"
        className="btn btn-ghost btn-sm inline-flex items-center gap-2"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
      >
        {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
        Caption word timings
        {dirty && <span className="ember-badge ember-badge-neutral">Unsaved changes</span>}
      </button>

      <div id={panelId} hidden={!open} className="space-y-4">
        <h3 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
          Word timings
        </h3>
        <p className="text-sm text-[var(--color-on-surface-variant)]">
          Adjust when each word appears. Changing timings means the master needs a new render and approval.
        </p>

        {loading && (
          <p className="text-sm text-[var(--color-on-surface-variant)] inline-flex items-center gap-2" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Loading word timings
          </p>
        )}

        {loadError && (
          <div className="ember-alert ember-alert-error" role="alert">
            <p>{loadError}</p>
            <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => void load()}>
              Reload timings
            </button>
          </div>
        )}

        {view && !view.available && (
          <div className="ember-alert ember-alert-warning" role="status">
            {view.unavailableReason === 'provider_pending'
              ? `Word timings come from ${view.provider === 'elevenlabs' ? 'ElevenLabs' : 'Deepgram'} after the next render.`
              : "Word timings aren't available for this voiceover yet. Generate the voiceover first."}
          </div>
        )}

        {view && view.available && draft.length === 0 && (
          <div className="text-sm text-[var(--color-on-surface-variant)]">
            <p className="font-semibold">No captions yet</p>
            <p>Generate a voiceover to see word timings.</p>
          </div>
        )}

        {view && view.available && view.baselineSource === 'estimated' && draft.length > 0 && (
          <div className="ember-alert ember-alert-warning" role="status">
            Timings could not be aligned automatically. Captions will use evenly spaced words until you adjust them.
          </div>
        )}

        {stale && (
          <div className="ember-alert ember-alert-warning" role="alert">
            <p>The narration changed. Reload the timings to edit the latest version.</p>
            <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => void load()}>
              Reload timings
            </button>
          </div>
        )}

        {view && view.available && draft.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs text-[var(--color-on-surface-variant)]">Timings from {label}</span>
              <span className="text-xs text-[var(--color-on-surface-variant)]">
                Earlier and Later move a word by 0.05 s. Hold Shift for 0.25 s. Type to change start or end alone.
              </span>
            </div>

            <div className="flex flex-col md:flex-row gap-4 md:items-start">
              <div className="flex-1 min-w-0 space-y-4">
                {groups.map((group) => (
                  <div key={group.caption} className="space-y-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-on-surface-variant)]">
                      Caption {group.caption}
                    </p>
                    {/* Focusable, labelled scroll region: at phone width the controls column scrolls instead of being squeezed. */}
                    <div
                      role="region"
                      tabIndex={0}
                      aria-label={`Word timings for caption ${group.caption}, scrollable`}
                      className="overflow-x-auto"
                    >
                    <table className="w-full min-w-[34rem] border-collapse">
                      <caption className="sr-only">Word timings for caption {group.caption}</caption>
                      <thead>
                        <tr className="text-left text-[11px] uppercase tracking-wide text-[var(--color-on-surface-variant)]">
                          <th scope="col" className="py-1 pr-2 font-semibold w-40 md:w-48">Word</th>
                          <th scope="col" className="py-1 font-semibold">Timing controls</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-outline-variant)]">
                      {group.words.map(({ index, word }) => {
                        const error = errors[index];
                        const errorId = `word-timing-error-${topicId}-${index}`;
                        const edited = editedIndexes.has(index);
                        return (
                          <tr
                            key={index}
                            data-testid="word-row"
                            className="min-h-[44px] md:min-h-[40px] align-middle"
                          >
                            <th scope="row" className="py-3 pr-2 text-left font-normal w-40 md:w-48 min-w-0">
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="text-xs ember-data w-8 shrink-0 text-[var(--color-on-surface-variant)]">
                                {index + 1}
                              </span>
                              <span className="text-sm font-semibold truncate">{word.text}</span>
                              {edited && <span className="ember-badge ember-badge-neutral">Edited</span>}
                            </div>
                            </th>
                            <td className="py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <TimeInput
                                label={`Start of "${word.text}" in seconds`}
                                value={word.start}
                                invalid={Boolean(error)}
                                describedBy={error ? errorId : undefined}
                                onCommit={(v) => updateDraft(setWordTime(draft, index, 'start', v))}
                              />
                              <TimeInput
                                label={`End of "${word.text}" in seconds`}
                                value={word.end}
                                invalid={Boolean(error)}
                                describedBy={error ? errorId : undefined}
                                onCommit={(v) => updateDraft(setWordTime(draft, index, 'end', v))}
                              />
                              <button
                                type="button"
                                className="btn btn-outline btn-sm size-11 md:size-8 p-0 inline-flex items-center justify-center"
                                aria-label={`Move ${word.text} earlier by 0.05 s`}
                                title="Earlier (Shift: 0.25 s)"
                                onClick={(e) => nudge(index, -1, e.shiftKey)}
                              >
                                <Minus className="size-4" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="btn btn-outline btn-sm size-11 md:size-8 p-0 inline-flex items-center justify-center"
                                aria-label={`Move ${word.text} later by 0.05 s`}
                                title="Later (Shift: 0.25 s)"
                                onClick={(e) => nudge(index, 1, e.shiftKey)}
                              >
                                <Plus className="size-4" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm size-11 md:size-8 p-0 inline-flex items-center justify-center"
                                aria-label={
                                  previewIndex === index
                                    ? `Stop preview of ${word.text}`
                                    : `Preview segment containing ${word.text}`
                                }
                                aria-pressed={previewIndex === index}
                                title={previewIndex === index ? 'Stop preview' : 'Preview segment'}
                                onClick={() => (previewIndex === index ? stopPreview() : void startPreview(index))}
                              >
                                <Play className="size-4" aria-hidden="true" />
                              </button>
                              {edited && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => updateDraft(resetWord(draft, view.baseline, index))}
                                >
                                  Reset word
                                </button>
                              )}
                            </div>
                            {error && (
                              <p id={errorId} role="alert" className="text-xs text-[var(--color-error)]">
                                {error}
                              </p>
                            )}
                            </td>
                          </tr>
                        );
                      })}
                      </tbody>
                    </table>
                    </div>
                  </div>
                ))}
              </div>

              <div className="shrink-0 space-y-2">
                <canvas
                  ref={canvasRef}
                  width={216}
                  height={384}
                  aria-label="Caption preview"
                  className="rounded border border-[var(--color-outline-variant)] bg-black max-w-full"
                />
                <div className="w-[216px] max-w-full rounded-[var(--radius-sm)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-2 py-1">
                  <Waveform
                    samples={64}
                    height={32}
                    amplitude={previewIndex !== null ? 0.65 : 0.25}
                    speed={previewIndex !== null ? 0.9 : 0.35}
                    color="var(--color-primary)"
                    showBars
                    showCenterline
                    paused={previewIndex === null}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-outline btn-sm w-full"
                  aria-pressed={previewIndex !== null}
                  onClick={() => (previewIndex !== null ? stopPreview() : void startPreview(Math.max(0, [...editedIndexes][0] ?? 0)))}
                >
                  {previewIndex !== null ? 'Stop preview' : 'Preview segment'}
                </button>
                {!masterAudioUrl && (
                  <p className="text-xs text-[var(--color-on-surface-variant)] max-w-[216px]">
                    Render a master to hear the narration in previews.
                  </p>
                )}
                {masterAudioUrl && (
                  // Never autoplays; started only by the preview button.
                  <audio ref={audioRef} src={masterAudioUrl} preload="none" />
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-disabled={!dirty || hasErrors || saving}
                onClick={() => {
                  if (!dirty || hasErrors || saving) return;
                  void save('words');
                }}
              >
                {saving ? 'Saving' : 'Save timings'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-disabled={!dirty || saving}
                onClick={() => {
                  if (!dirty || saving) return;
                  updateDraft(savedWords);
                }}
              >
                Discard changes
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-disabled={saving || view.source !== 'editor'}
                onClick={() => {
                  if (saving || view.source !== 'editor') return;
                  if (confirmReset) void save('reset');
                  else setConfirmReset(true);
                }}
              >
                {confirmReset ? 'Confirm reset' : `Reset all to ${label}`}
              </button>
              {hasErrors && (
                <span className="text-xs text-[var(--color-on-surface-variant)]">Fix the highlighted words to save.</span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
