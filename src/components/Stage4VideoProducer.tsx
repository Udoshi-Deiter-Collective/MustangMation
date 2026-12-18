import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Download,
  Mic,
  Loader2,
  CheckCircle2,
  XCircle,
  ArrowRight,
  AlertTriangle,
  Film,
  Info,
  Upload,
} from 'lucide-react';
import type {
  AudioDirection,
  ProductionRun,
  Stage4ProducerOutput,
  Stage3StoryboardOutput,
  TopicItem,
} from '../types/pipeline';
import type { MasterRenderResult } from '../types/media';
import { PROVIDERS, type ProductionRouting } from '../types/admin';
import {
  canRecordPublication,
  isExternalRun,
  publicationBlockers,
  recordMasterRender,
  renderBlocker,
} from '../utils/productionRun';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ApprovalChain } from './ApprovalChain';
import { ArtifactVersions } from './ArtifactVersions';
import { StaleNarrationAlert } from './StaleNarrationAlert';
import { providerLabel } from '../utils/jobFormat';
import type { ApprovalStage, TopicProvenance } from '../types/provenance';
import { ErrorReference } from './ErrorReference';
import { JobControlPanel } from './JobControlPanel';
import { useControlJob, useJobTransitions } from '../hooks/useJobs';
import { submitJobApi } from '../utils/jobsApi';
import { jobsStore } from '../utils/jobsStore';
import { pushToast } from '../utils/toast';
import { newIdempotencyKey } from '../utils/studioRequest';
import type { JobSubmitResponse } from '../types/jobs';
import { evaluateQAGate } from '../utils/qaValidator';
import { renderVideoFrame, type OverlayTemplate } from '../utils/canvasRenderer';
import { ClaimFreeAudioEngine } from '../utils/audioEngine';
import {
  fetchArtifactBase64,
  fetchTopicArtifacts,
  type RenderArtifactInfo,
} from '../utils/apiClient';

interface Stage4VideoProducerProps {
  topic: TopicItem;
  run?: ProductionRun;
  banList: string[];
  isGeneratingTts: boolean;
  voiceProvider?: ProductionRouting['voiceover'];
  captionProvider?: ProductionRouting['captions'];
  error: ErrorNotice | null;
  /** Resolves once the server has the job (or rejects); the voiceover controls stay busy until then. */
  onGenerateVoiceover: (voice: AudioDirection['voiceName'], opts?: { force?: boolean; then?: 'render' }) => Promise<void>;
  provenance?: TopicProvenance | null;
  approving?: ApprovalStage | null;
  onApprove?: (stage: ApprovalStage) => void;
  onRefreshProvenance?: () => void;
  /** Set when this topic's provenance could not be loaded; the chain is then hidden, never another topic's. */
  provenanceError?: unknown | null;
  invalidation?: { reset: ApprovalStage[]; cause: 'narration' | 'captions' | 'visuals' | 'storyboard' } | null;
  onDismissInvalidation?: () => void;
  /** Flushes pending workspace edits so the server renders from the stored run. */
  onFlushWorkspace: () => Promise<void>;
  onUpdateStage4: (stage4: Stage4ProducerOutput, expectedStoryboard?: Stage3StoryboardOutput) => void;
  onRegenerateFailedRun: () => void;
  onProceedToStage5: () => void;
  onOpenExternalUpload: () => void;
}

const VOICES: AudioDirection['voiceName'][] = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'];

const OVERLAY_OPTIONS: { id: OverlayTemplate; label: string }[] = [
  { id: 'none', label: 'Clean Master' },
  { id: 'safezone', label: 'Safe Zone' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'reels', label: 'IG Reels' },
  { id: 'shorts', label: 'YT Shorts' },
];

export function Stage4VideoProducer({
  topic,
  run,
  banList,
  isGeneratingTts,
  voiceProvider,
  captionProvider,
  error,
  onGenerateVoiceover,
  onFlushWorkspace,
  onUpdateStage4,
  onRegenerateFailedRun,
  onProceedToStage5,
  onOpenExternalUpload,
  provenance = null,
  approving = null,
  onApprove,
  onRefreshProvenance,
  provenanceError = null,
  invalidation = null,
  onDismissInvalidation,
}: Stage4VideoProducerProps) {
  const scenes = run?.stage3?.scenes ?? [];
  const totalDuration = useMemo(
    () => Math.max(scenes.reduce((max, s) => Math.max(max, s.endSec), 0), 1),
    [scenes],
  );

  const stage4: Stage4ProducerOutput = run?.stage4 ?? {
    audioDirection: {
      voicePersona: 'Conversational, sharp, 24-year-old gender-neutral narrator.',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif word-by-word highlighting power words in Mint Green or Coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: true,
    },
    youtubeUnlistedVerified: false,
    manifest: {
      asset_id: `VID_${topic.topicCode}_V1_FINAL`,
      file_path: `/renders/2026-12/VID_${topic.topicCode}_1080x1920_30fps.webm`,
      duration_sec: Number(totalDuration.toFixed(1)),
      resolution: '1080x1920',
      fps: 30,
      bitrate_mbps: 6.0,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      loop_seamless: true,
      claim_free_audio: true,
      youtube_unlisted_verified: false,
      compliance_check: 'PASS (Educational only; no personalized financial advice)',
    },
  };

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [overlay, setOverlay] = useState<OverlayTemplate>('safezone');
  const [enableMusicBed, setEnableMusicBed] = useState(true);
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [exportProgressPct, setExportProgressPct] = useState(0);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [exportReference, setExportReference] = useState<string | undefined>();
  const [exportSeverity, setExportSeverity] = useState<'info' | 'success' | 'error'>('info');
  const [savedArtifacts, setSavedArtifacts] = useState<RenderArtifactInfo[]>([]);
  const [submittingRender, setSubmittingRender] = useState(false);
  const [renderDedup, setRenderDedup] = useState<'running' | 'succeeded' | null>(null);
  const [focusRenderPanel, setFocusRenderPanel] = useState(false);
  // Keyed by the take's download URL, so a new take never plays or exports the previous take's audio (P3 WR-05).
  const [lazyAudio, setLazyAudio] = useState<{ url: string; data: string } | null>(null);
  const [submittingTts, setSubmittingTts] = useState(false);
  const renderJob = useControlJob({ topicId: topic.id, kind: 'render' });
  const ttsJob = useControlJob({ topicId: topic.id, kind: 'tts' });
  const renderJobActive = renderJob !== null && (renderJob.state === 'queued' || renderJob.state === 'running');
  const binaryReport = stage4.masterRender?.report;
  const readyToPublish = canRecordPublication(run, banList, { masterCurrent: provenance?.masterCurrent ?? null });
  const narrationStale = provenance !== null && !provenance.narration.current;
  const storyboardState = provenance?.chain.find((n) => n.stage === 'storyboard')?.state ?? null;
  const renderBlockedReason =
    renderBlocker(run, { storyboardState }) ?? (narrationStale ? 'Narration is out of date. Regenerate the voiceover first.' : null);
  const blockers = publicationBlockers(run, banList, { masterCurrent: provenance?.masterCurrent ?? null });

  const voiceoverFile = stage4.ttsFilename ?? `VID_${topic.topicCode}_voiceover.wav`;
  const voiceoverUrl = stage4.ttsGeneratedAt
    ? `/api/media/download/${encodeURIComponent(topic.topicCode)}/${encodeURIComponent(voiceoverFile)}?v=${encodeURIComponent(stage4.ttsGeneratedAt)}`
    : undefined;
  const audioBase64 = stage4.ttsAudioBase64 ?? (lazyAudio !== null && lazyAudio.url === voiceoverUrl ? lazyAudio.data : undefined);
  const voiceoverSrc = audioBase64
    ? `data:${stage4.ttsMimeType || 'audio/wav'};base64,${audioBase64}`
    : voiceoverUrl;

  // The preview audio is local-only (stripped from sync); reload it from the confined download route after a reload.
  useEffect(() => {
    setLazyAudio((cached) => (cached !== null && cached.url === voiceoverUrl ? cached : null));
    if (stage4.ttsAudioBase64 || !voiceoverUrl) return;
    let active = true;
    void fetchArtifactBase64(voiceoverUrl)
      .then((data) => { if (active) setLazyAudio({ url: voiceoverUrl, data }); })
      .catch(() => {});
    return () => { active = false; };
  }, [stage4.ttsAudioBase64, voiceoverUrl]);

  const announceMaster = (result: MasterRenderResult) => {
    const narration = result.narration === 'saved-voiceover' ? 'saved voiceover'
      : result.narration === 'generated-voiceover' ? 'new provider narration' : 'local narration';
    const timing = result.narrationTiming && result.narrationTiming.speed > 1
      ? ` The ${result.narrationTiming.sourceSec.toFixed(1)} s voiceover was sped up ${Math.round((result.narrationTiming.speed - 1) * 100)}% to fit; listen for rushed delivery.`
      : '';
    setExportReference(undefined);
    setExportSeverity(result.report.passedAllHardChecks ? 'success' : 'error');
    setExportNote((result.report.passedAllHardChecks
      ? `Master passed all six file checks using ${narration}.`
      : `Master failed file QA. See the measured results below. Audio source is ${narration}.`) + timing);
  };

  useJobTransitions((transition) => {
    const { job, to } = transition;
    if (job.topicId !== topic.id || job.kind !== 'render') return;
    if (to === 'succeeded' && job.result?.kind === 'render') {
      void fetchTopicArtifacts(topic.topicCode).then(setSavedArtifacts).catch(() => {});
      announceMaster(job.result.master);
    } else if (to === 'failed' || to === 'interrupted') {
      setExportSeverity('error');
      setExportNote(job.error?.message ?? 'The master render did not finish.');
      setExportReference(job.error?.correlationId ?? undefined);
    }
  });


  useEffect(() => {
    let active = true;
    void fetchTopicArtifacts(topic.topicCode).then((list) => {
      if (active) setSavedArtifacts(list);
    });
    return () => {
      active = false;
    };
  }, [topic.topicCode, stage4.ttsGeneratedAt, stage4.masterRender?.filename]);

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const audioEngineRef = useRef<ClaimFreeAudioEngine | null>(null);
  const brandLogoRef = useRef<HTMLImageElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);

  // Load MustangMation logo for optional own-brand mark on canvas
  useEffect(() => {
    const img = new Image();
    img.src = '/assets/aistudio/mustangmation_0fe0acca.png';
    brandLogoRef.current = img;
    return () => {
      audioEngineRef.current?.stop();
    };
  }, []);

  // Draw current frame on preview canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderVideoFrame(ctx, {
      scenes,
      timeSec: currentTime,
      topicTitle: topic.title,
      overlay,
      includeBrandMark: stage4.audioDirection.includeBrandMark,
      brandLogoImg: brandLogoRef.current,
    });
  }, [scenes, currentTime, topic.title, overlay, stage4.audioDirection.includeBrandMark]);

  // Playback animation loop
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      lastFrameTsRef.current = null;
      return;
    }

    const tick = (ts: number) => {
      if (lastFrameTsRef.current === null) {
        lastFrameTsRef.current = ts;
      }
      const deltaSec = (ts - lastFrameTsRef.current) / 1000;
      lastFrameTsRef.current = ts;

      setCurrentTime((prev) => {
        const next = prev + deltaSec;
        return next >= totalDuration ? 0 : next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, totalDuration]);

  const togglePlayback = () => {
    if (!audioEngineRef.current) {
      audioEngineRef.current = new ClaimFreeAudioEngine();
    }
    if (isPlaying) {
      setIsPlaying(false);
      audioEngineRef.current.stop();
    } else {
      setIsPlaying(true);
      void audioEngineRef.current.startPlayback({
        bpm: stage4.audioDirection.musicBpm,
        duckingDb: stage4.audioDirection.duckingDb,
        ttsBase64: audioBase64,
        voiceoverUrl,
        startOffsetSec: currentTime,
        enableBed: enableMusicBed,
      });
    }
  };

  // Every voiceover control is busy until the server returns the job (P3 WR-07, UI-SPEC "aria-busy and disabled until
  // the server returns the job"). Errors reach the caller: New take shows them in its dialog; the others in the stage
  // error alert that submitVoiceoverJob sets.
  const requestVoiceover = async (opts?: { force?: boolean; then?: 'render' }): Promise<void> => {
    setSubmittingTts(true);
    try {
      await onGenerateVoiceover(stage4.audioDirection.voiceName, opts);
    } finally {
      setSubmittingTts(false);
    }
  };
  const voiceoverBusy = isGeneratingTts || submittingTts;

  const handleRestart = () => {
    setIsPlaying(false);
    audioEngineRef.current?.stop();
    setCurrentTime(0);
  };

  const qaResult = useMemo(() => {
    if (!run) return null;
    return evaluateQAGate(
      {
        ...run,
        stage4,
      },
      banList,
    );
  }, [run, stage4, banList]);

  const handleDownloadManifest = () => {
    const blob = new Blob([JSON.stringify(stage4.manifest, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stage4.manifest.asset_id}_manifest.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadWav = () => {
    if (!audioBase64) {
      if (voiceoverUrl) window.location.assign(voiceoverUrl);
      return;
    }
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stage4.manifest.asset_id}_voiceover.wav`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const captureCleanMasterBlob = async (): Promise<Blob> => {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = 1080;
    exportCanvas.height = 1920;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const videoStream = exportCanvas.captureStream(30);
    const audioEngine = new ClaimFreeAudioEngine();
    const audioStream = audioEngine.getExportStream();

    const combinedTracks = [
      ...videoStream.getVideoTracks(),
      ...(audioStream ? audioStream.getAudioTracks() : []),
    ];
    const combinedStream = new MediaStream(combinedTracks);

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : 'video/webm';
    const recorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: 5_500_000,
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.onerror = () => reject(new Error('The browser could not record the WebM.'));
    });

    try {
      await audioEngine.startPlayback({
        bpm: stage4.audioDirection.musicBpm,
        duckingDb: stage4.audioDirection.duckingDb,
        ttsBase64: audioBase64,
        voiceoverUrl,
        startOffsetSec: 0,
        enableBed: enableMusicBed,
      });

      const draw = (timeSec: number) => renderVideoFrame(ctx, {
        scenes,
        timeSec,
        topicTitle: topic.title,
        overlay: 'none',
        includeBrandMark: stage4.audioDirection.includeBrandMark,
        brandLogoImg: brandLogoRef.current,
      });
      draw(0);
      recorder.start();
      const startMs = performance.now();
      let frame = 0;
      const capture = new Promise<void>((resolve) => {
        const step = () => {
          const elapsedSec = (performance.now() - startMs) / 1000;
          draw(Math.min(totalDuration, elapsedSec));
          setExportProgressPct(Math.min(100, Math.round((elapsedSec / totalDuration) * 100)));
          if (elapsedSec >= totalDuration) {
            resolve();
            recorder.stop();
          } else {
            frame = requestAnimationFrame(step);
          }
        };
        frame = requestAnimationFrame(step);
      });

      try {
        const [blob] = await Promise.all([done, capture]);
        return blob;
      } finally {
        cancelAnimationFrame(frame);
      }
    } finally {
      audioEngine.stop();
      combinedStream.getTracks().forEach((track) => track.stop());
    }
  };

  const submitRender = async (force: boolean): Promise<JobSubmitResponse> => {
    await onFlushWorkspace();
    const response = await submitJobApi({ kind: 'render', topicId: topic.id, force: force || undefined }, newIdempotencyKey());
    jobsStore.track(response.job);
    return response;
  };

  const handleExportMasterVideo = async (serverMaster: boolean) => {
    if (!scenes.length || isExportingVideo || submittingRender) return;
    setExportReference(undefined);
    if (!serverMaster && typeof MediaRecorder === 'undefined') {
      setExportSeverity('error');
      setExportNote('MediaRecorder is unavailable in this browser.');
      return;
    }
    if (!run?.stage3) return;

    setIsPlaying(false);
    audioEngineRef.current?.stop();
    if (serverMaster) {
      setSubmittingRender(true);
      setExportNote(null);
      try {
        const response = await submitRender(false);
        setRenderDedup(response.deduplicated);
        // An identical finished render is reused; restore its master if this run no longer records it.
        const reused = response.deduplicated === 'succeeded' ? response.job.result : null;
        if (reused?.kind === 'render' && stage4.masterRender?.filename !== reused.master.filename) {
          onUpdateStage4(recordMasterRender(stage4, reused.master), run.stage3);
        }
        if (reused?.kind === 'render') announceMaster(reused.master);
        setFocusRenderPanel(true);
      } catch (err) {
        setExportSeverity('error');
        const notice = toErrorNotice(err, 'Failed to start the master render.');
        if (err instanceof StudioApiError && err.code === 'NARRATION_STALE') onRefreshProvenance?.();
        setExportNote(notice.message);
        setExportReference(notice.correlationId);
      } finally {
        setSubmittingRender(false);
      }
      return;
    }
    setIsExportingVideo(true);
    setExportProgressPct(0);
    setExportSeverity('info');
    setExportNote('Recording the full timeline as WebM. Keep this tab in the foreground.');

    try {
      const blob = await captureCleanMasterBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${stage4.manifest.asset_id}_master.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setExportSeverity('success');
      setExportNote(`Exported WebM (${(blob.size / (1024 * 1024)).toFixed(2)} MB).`);
    } catch (err) {
      setExportSeverity('error');
      const notice = toErrorNotice(err, 'Failed to export video master.');
      setExportNote(notice.message);
      setExportReference(notice.correlationId);
    } finally {
      setIsExportingVideo(false);
    }
  };

  const isExternalMaster = isExternalRun(run);

  if (!scenes.length) {
    if (isExternalMaster && stage4.masterRender) {
      const extMaster = stage4.masterRender;
      return (
        <div className="space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
            <div>
              <p className="ember-overline text-[var(--color-primary-strong)]">
                Stage 4 · External Master &amp; Binary QA Gate
              </p>
              <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
                <span className="ember-data mr-2">#{topic.topicCode}</span>
                {topic.title}
              </h1>
              <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
                Uploaded outside the studio pipeline
                {extMaster.externalSourceTool ? ` (${extMaster.externalSourceTool})` : ''}. Verify FFprobe binary checks and YouTube unlisted claim clearance before publishing.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button type="button" onClick={handleDownloadManifest} className="btn btn-outline">
                <Download className="size-4" />
                Manifest JSON
              </button>
              <button type="button" onClick={onOpenExternalUpload} className="btn btn-outline">
                <Upload className="size-4" />
                Replace video
              </button>
              <button
                type="button"
                onClick={onProceedToStage5}
                className="btn btn-primary"
              >
                Open Stage 5 Publish
                <ArrowRight className="size-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <section
              aria-label="Uploaded 9:16 master player"
              className="xl:col-span-5 ember-card p-6 flex flex-col items-center gap-4"
            >
              <div className="w-full flex items-center justify-between gap-2 text-xs">
                <span className="ember-badge ember-badge-info">
                  {extMaster.externalSourceTool ? `External · ${extMaster.externalSourceTool}` : 'External upload'}
                </span>
                <span className="ember-data text-[var(--color-on-surface-variant)]">
                  {extMaster.report.width}×{extMaster.report.height} · {extMaster.report.fps}fps · {extMaster.report.durationSec}s
                </span>
              </div>
              <div className="relative rounded-[var(--radius-xl)] overflow-hidden border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-3)] w-full flex justify-center">
                <video
                  controls
                  playsInline
                  src={extMaster.downloadUrl}
                  className="max-h-[540px] max-w-full block"
                />
              </div>
              <div className="w-full flex items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)] text-xs">
                <code className="font-mono text-[var(--color-on-surface-variant)] truncate">
                  {extMaster.originalFilename ?? extMaster.filename}
                </code>
                <a href={extMaster.downloadUrl} download={extMaster.filename} className="btn btn-outline btn-sm shrink-0">
                  <Download className="size-3.5" />
                  Download
                </a>
              </div>
            </section>

            <div className="xl:col-span-7 space-y-6">
              <section className="ember-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                      FFprobe Binary QA Audit
                    </h2>
                    <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                      Measured directly on <code className="font-mono">{extMaster.filename}</code>.
                    </p>
                  </div>
                  <span
                    className={`ember-badge ember-data ${
                      extMaster.report.passedAllHardChecks ? 'ember-badge-success' : 'ember-badge-warning'
                    }`}
                  >
                    {extMaster.report.passedAllHardChecks
                      ? 'Pass · 6/6 hard checks'
                      : `${extMaster.report.qaChecks.filter((c) => c.passed).length}/${extMaster.report.qaChecks.length} checks passed`}
                  </span>
                </div>

                <div data-testid="file-checks" className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
                  {extMaster.report.qaChecks.map((chk) => (
                    <div key={chk.id} data-testid="file-check" data-check-id={chk.id} data-passed={String(chk.passed)} className="py-3 last:pb-0 flex items-start justify-between gap-4 text-sm">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {chk.passed ? (
                          <CheckCircle2 className="size-4 text-[var(--color-success)] shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="size-4 text-[var(--color-error)] shrink-0 mt-0.5" />
                        )}
                        <div>
                          <p className="font-semibold text-[var(--color-on-surface)]">{chk.label}</p>
                          <p className="text-xs text-[var(--color-on-surface-variant)]">{chk.requirement}</p>
                        </div>
                      </div>
                      <span
                        className={`ember-badge ember-data shrink-0 ${
                          chk.passed ? 'ember-badge-success' : 'ember-badge-error'
                        }`}
                      >
                        {chk.measured}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-4 border-t border-[var(--color-outline-variant)]">
                  <label className="inline-flex items-center gap-2 text-sm text-[var(--color-on-surface)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={stage4.youtubeUnlistedVerified}
                  data-testid="youtube-unlisted-checkbox"
                      onChange={(e) =>
                        onUpdateStage4({
                          ...stage4,
                          youtubeUnlistedVerified: e.target.checked,
                          manifest: {
                            ...stage4.manifest,
                            youtube_unlisted_verified: e.target.checked,
                          },
                        })
                      }
                      className="size-[18px]"
                    />
                    YouTube unlisted upload verified (0 copyright claims)
                  </label>
                </div>
              </section>

              <section className="ember-card p-6 space-y-4">
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  Output Manifest &amp; Saved Renders
                </h2>
                <pre className="ember-code">{JSON.stringify(stage4.manifest, null, 2)}</pre>
                {savedArtifacts.length > 0 && (
                  <ul className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)] pt-2">
                    {savedArtifacts.map((art) => (
                      <li key={art.filename} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                        <code className="font-mono text-[var(--color-on-surface)] truncate">{art.filename}</code>
                        <a href={art.downloadUrl} download={art.filename} className="btn btn-outline btn-sm ember-data shrink-0">
                          <Download className="size-3.5" />
                          {(art.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="ember-card p-12 text-center">
        <h1 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
          No Stage 3 storyboard for Topic <span className="ember-data">#{topic.topicCode}</span>
        </h1>
        <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[58ch] mx-auto">
          Compile and approve a storyboard in Stage 3 to render inside MustangMation, or upload a finished video produced outside the pipeline directly into this topic.
        </p>
        <button
          type="button"
          onClick={onOpenExternalUpload}
          className="btn btn-primary mt-6"
        >
          <Upload className="size-4" />
          Upload external video for #{topic.topicCode}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 4 · AI Video Producer & Automated QA Gate
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            9:16 Master Assembly
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Preview the 2.5D motion graphics master against TikTok, Reels, and Shorts safe zones, generate narration, check file QA, and export a master.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenExternalUpload}
            className="btn btn-outline"
          >
            <Upload className="size-4" />
            Upload video
          </button>
          <button
            type="button"
            onClick={handleDownloadManifest}
            className="btn btn-outline"
          >
            <Download className="size-4" />
            Manifest JSON
          </button>
          <button
            type="button"
            onClick={() => void handleExportMasterVideo(false)}
            disabled={isExportingVideo}
            className="btn btn-outline"
          >
            <Film className="size-4" />
            Export WebM
          </button>
          <button
            type="button"
            onClick={() => void handleExportMasterVideo(true)}
            disabled={isExportingVideo || submittingRender || renderJobActive || renderBlockedReason !== null}
            aria-busy={isExportingVideo || submittingRender || renderJobActive}
            aria-describedby={renderBlockedReason ? 'render-blocked-reason' : undefined}
            data-testid="render-master-button"
            className={narrationStale ? 'btn btn-outline' : readyToPublish ? 'btn btn-secondary' : 'btn btn-primary'}
          >
            {isExportingVideo || submittingRender || renderJobActive ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Film className="size-4" />
            )}
            {isExportingVideo || submittingRender || renderJobActive ? 'Export in progress' : 'Master MP4 (FFmpeg)'}
          </button>
        </div>
      </div>

      {!provenance && provenanceError !== null && !(provenanceError instanceof StudioApiError && provenanceError.status === 404) && (
        <div role="alert" data-testid="provenance-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-2">
            <p>Could not load the approvals for this topic. {toErrorNotice(provenanceError, 'Please try again.').message}</p>
            <ErrorReference correlationId={toErrorNotice(provenanceError, '').correlationId} />
            {onRefreshProvenance && (
              <button type="button" className="btn btn-outline btn-sm" onClick={onRefreshProvenance}>
                Retry loading
              </button>
            )}
          </div>
        </div>
      )}

      {provenance && onApprove && (
        <ApprovalChain
          provenance={provenance}
          approving={approving}
          onApprove={onApprove}
          showStoryboardAction
          invalidation={invalidation}
          onDismissInvalidation={onDismissInvalidation}
        />
      )}

      {renderBlockedReason && (
        <div
          id="render-blocked-reason"
          data-testid="render-blocked-reason"
          role="status"
          className="ember-alert ember-alert-warning"
        >
          <Info className="size-4 shrink-0 mt-0.5" />
          <p>{renderBlockedReason}</p>
        </div>
      )}

      {narrationStale && provenance && (
        <StaleNarrationAlert
          changedScenes={provenance.narration.changedScenes}
          paidProviderLabel={voiceProvider && voiceProvider !== 'studio' ? providerLabel(voiceProvider) : null}
          busy={voiceoverBusy || submittingRender || renderJobActive}
          onRegenerateThenRender={() => void requestVoiceover({ then: 'render' }).catch(() => {})}
        />
      )}

      {renderJob && (
        <JobControlPanel
          job={renderJob}
          testId="render-job-panel"
          dedupNotice={renderDedup}
          focusOnMount={focusRenderPanel}
          onNewTake={async () => {
            await submitRender(true);
            setRenderDedup(null);
            setFocusRenderPanel(true);
            pushToast('New take queued.', 'success');
          }}
        />
      )}

      {error && (
        <div role="alert" data-testid="stage-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Voiceover synthesis failed</p>
            <p className="text-xs mt-0.5">{error.message}</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
          </div>
        </div>
      )}

      {exportNote && (
        <div
          role={exportSeverity === 'error' ? 'alert' : 'status'}
          data-testid="export-notice"
          data-severity={exportSeverity}
          className={`ember-alert ${
            exportSeverity === 'success'
              ? 'ember-alert-success'
              : exportSeverity === 'error'
                ? 'ember-alert-error'
                : 'ember-alert-info'
          }`}
        >
          {exportSeverity === 'success' ? (
            <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
          ) : exportSeverity === 'error' ? (
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          ) : (
            <Info className="size-4 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <p className="ember-data text-sm">
              {exportNote}
              {exportProgressPct > 0 && isExportingVideo && <span> {exportProgressPct}%</span>}
            </p>
            {exportSeverity === 'error' && <ErrorReference correlationId={exportReference} className="mt-1" />}
          </div>
        </div>
      )}

      {/* Main Two-Column Workstation */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: 9:16 Motion Graphics Monitor (isolated dark video canvas bezel) */}
        <section
          aria-label="9:16 vertical video preview monitor"
          className="xl:col-span-5 ember-card p-6 flex flex-col items-center gap-4"
        >
          {/* Platform Overlay Template Switcher */}
          <div
            role="group"
            aria-label="Platform safe-zone overlay template"
            className="ember-segmented w-full justify-center"
          >
            {OVERLAY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={overlay === opt.id}
                onClick={() => setOverlay(opt.id)}
                className={`ember-segmented-btn ${
                  overlay === opt.id ? 'ember-segmented-btn-active' : ''
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* 9:16 Canvas Viewport (isolated Brand Visual Bible canvas) */}
          <div className="relative rounded-[var(--radius-xl)] overflow-hidden border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-3)]">
            <canvas
              ref={previewCanvasRef}
              data-testid="video-preview-canvas"
              width={540}
              height={960}
              className="w-[270px] h-[480px] sm:w-[300px] sm:h-[533px] block"
            />
          </div>

          {/* Transport Controls */}
          <div className="w-full space-y-3">
            <div className="flex items-center justify-between text-xs ember-data text-[var(--color-on-surface-variant)]">
              <span>{currentTime.toFixed(1)}s</span>
              <span>1080×1920 · 30fps · 9:16</span>
              <span>{totalDuration.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={0}
              max={totalDuration}
              step={0.1}
              value={currentTime}
              aria-label="Scrub video timeline"
              onChange={(e) => setCurrentTime(Number(e.target.value))}
              className="w-full cursor-pointer"
            />
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlayback}
                  aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
                  className="btn btn-secondary"
                >
                  {isPlaying ? <Pause className="size-4" /> : <Play className="size-4 fill-current" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={handleRestart}
                  aria-label="Restart preview"
                  title="Restart preview"
                  className="btn-icon border border-[var(--color-outline-variant)]"
                >
                  <RotateCcw className="size-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setEnableMusicBed((v) => !v)}
                className="btn btn-outline btn-sm"
              >
                {enableMusicBed ? (
                  <Volume2 className="size-4 text-[var(--color-primary-strong)]" />
                ) : (
                  <VolumeX className="size-4 text-[var(--color-on-surface-variant)]" />
                )}
                {enableMusicBed ? '112 BPM bed on' : 'Bed muted'}
              </button>
            </div>
          </div>
        </section>

        {/* Right: 4A Audio/Voice + Automated QA Gate + 4C Manifest */}
        <div className="xl:col-span-7 space-y-6">
          {/* 4A. Audio & Voice Direction */}
          <section className="ember-card p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  4A. Voiceover & Claim-Free Audio
                </h2>
                <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                  {voiceProvider ? PROVIDERS[voiceProvider].label : 'Configured voice provider'} · Target{' '}
                  <span className="ember-data">{stage4.audioDirection.targetLufs} LUFS</span>
                </p>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                  {captionProvider && captionProvider !== 'studio'
                    ? `MP4 captions use ${PROVIDERS[captionProvider].label} transcription. The preview uses storyboard timing.`
                    : 'Captions use storyboard timing.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {voiceProvider === 'gemini' && (
                  <select
                    aria-label="Gemini TTS voice persona"
                    value={stage4.audioDirection.voiceName}
                    onChange={(e) =>
                      onUpdateStage4({
                        ...stage4,
                        audioDirection: {
                          ...stage4.audioDirection,
                          voiceName: e.target.value as AudioDirection['voiceName'],
                        },
                      })
                    }
                    className="field-select w-auto"
                  >
                    {VOICES.map((v) => (
                      <option key={v} value={v}>
                        Voice: {v}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => void requestVoiceover().catch(() => {})}
                  disabled={voiceoverBusy}
                  aria-busy={voiceoverBusy}
                  className="btn btn-outline"
                >
                  {voiceoverBusy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Mic className="size-4 text-[var(--color-primary-strong)]" />
                  )}
                  {voiceoverSrc ? 'Regenerate voiceover' : 'Generate voiceover'}
                </button>
              </div>
            </div>

            {ttsJob && (
              <JobControlPanel
                job={ttsJob}
                testId="voiceover-job-panel"
                onNewTake={() => requestVoiceover({ force: true })}
              />
            )}

            {voiceoverSrc && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] border border-[var(--color-outline-variant)]">
                {stage4.ttsProvider && (
                  <span className="ember-badge ember-badge-neutral">
                    {PROVIDERS[stage4.ttsProvider].label}
                  </span>
                )}
                <audio controls src={voiceoverSrc} className="h-9 flex-1" />
                <button
                  type="button"
                  onClick={handleDownloadWav}
                  className="btn btn-outline btn-sm shrink-0"
                >
                  <Download className="size-3.5" />
                  WAV
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[var(--color-outline-variant)] text-sm">
              <label className="inline-flex items-center gap-2 text-[var(--color-on-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={stage4.audioDirection.includeBrandMark}
                  onChange={(e) =>
                    onUpdateStage4({
                      ...stage4,
                      audioDirection: {
                        ...stage4.audioDirection,
                        includeBrandMark: e.target.checked,
                      },
                      masterRender: undefined,
                      youtubeUnlistedVerified: false,
                      manifest: { ...stage4.manifest, youtube_unlisted_verified: false },
                    })
                  }
                  className="size-[18px]"
                />
                Include MustangMation corner emblem (own brand logo permitted)
              </label>

              <label className="inline-flex items-center gap-2 text-[var(--color-on-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={stage4.youtubeUnlistedVerified}
                  data-testid="youtube-unlisted-checkbox"
                  onChange={(e) =>
                    onUpdateStage4({
                      ...stage4,
                      youtubeUnlistedVerified: e.target.checked,
                      manifest: {
                        ...stage4.manifest,
                        youtube_unlisted_verified: e.target.checked,
                      },
                    })
                  }
                  className="size-[18px]"
                />
                YouTube unlisted upload verified (0 copyright claims)
              </label>
            </div>
          </section>

          {/* Automated QA Gate */}
          {qaResult && (
            <section className="ember-card p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                    Automated QA Gate (Fail = Regenerate)
                  </h2>
                  <span
                    className={`ember-badge ember-data ${
                      qaResult.readyToPublish ? 'ember-badge-success' : 'ember-badge-error'
                    }`}
                  >
                    {qaResult.readyToPublish
                      ? `Pass · ${qaResult.passedCount}/${qaResult.checks.length} checks verified`
                      : `Blocked · ${qaResult.hardFailedCount} hard check(s) failed`}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!qaResult.readyToPublish && (
                    <button
                      type="button"
                      onClick={onRegenerateFailedRun}
                      className="btn btn-destructive"
                    >
                      Auto-regenerate failed run
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onProceedToStage5}
                    disabled={!readyToPublish}
                    aria-describedby={blockers.length > 0 ? 'publish-blocked-reason' : undefined}
                    data-testid="proceed-to-publish-button"
                    className={readyToPublish ? 'btn btn-primary' : 'btn btn-secondary'}
                  >
                    Proceed to Stage 5 Publish
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>

              {blockers.length > 0 && (
                <div
                  id="publish-blocked-reason"
                  data-testid="publish-blocked-reason"
                  role="status"
                  className="ember-alert ember-alert-warning"
                >
                  <Info className="size-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Publishing is blocked until these pass:</p>
                    <ul className="list-disc pl-5 text-sm">
                      {blockers.map((blocker) => (
                        <li key={blocker}>{blocker}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
                {qaResult.checks.map((check) => (
                  <div
                    key={check.id}
                    className="py-3 last:pb-0 flex items-start justify-between gap-4 text-sm"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      {check.passed ? (
                        <CheckCircle2 className="size-4 text-[var(--color-success)] shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="size-4 text-[var(--color-error)] shrink-0 mt-0.5" />
                      )}
                      <div>
                        <p className="font-semibold text-[var(--color-on-surface)]">{check.label}</p>
                        <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
                          {check.requirement}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`ember-badge ember-data shrink-0 ${
                        check.passed ? 'ember-badge-success' : 'ember-badge-error'
                      }`}
                    >
                      {check.measured}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4C. Finalized Output Manifest & Server Render Artifacts */}
          <section className="ember-card p-6 space-y-4">
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              4C. Finalized Output Manifest
            </h2>
            <pre className="ember-code">
              {JSON.stringify(stage4.manifest, null, 2)}
            </pre>

            {binaryReport && (
              <div className="pt-4 border-t border-[var(--color-outline-variant)] space-y-3">
                <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                  FFprobe Binary QA Audit (<code className="font-mono text-xs">{binaryReport.filename}</code>)
                </p>
                {stage4.masterRender?.captionProvider && (
                  <p className="text-xs text-[var(--color-on-surface-variant)]">
                    Captions · {PROVIDERS[stage4.masterRender.captionProvider].label}
                    {stage4.masterRender.voiceoverProvider &&
                      ` · Voiceover · ${PROVIDERS[stage4.masterRender.voiceoverProvider].label}`}
                  </p>
                )}
                <div data-testid="file-checks" className="divide-y divide-[var(--color-outline-variant)]">
                  {binaryReport.qaChecks.map((chk) => (
                    <div
                      key={chk.id}
                      data-testid="file-check"
                      data-check-id={chk.id}
                      data-passed={String(chk.passed)}
                      className="py-2.5 flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="text-[var(--color-on-surface)]">{chk.label}</span>
                      <span
                        className={`ember-badge ember-data shrink-0 ${
                          chk.passed ? 'ember-badge-success' : 'ember-badge-error'
                        }`}
                      >
                        {chk.measured}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {stage4.masterRender?.report.passedAllHardChecks && (
              <details className="pt-4 border-t border-[var(--color-outline-variant)]">
                <summary className="cursor-pointer text-sm font-semibold text-[var(--color-primary-strong)] hover:underline underline-offset-2">
                  Play rendered MP4
                </summary>
                <video
                  className="mx-auto mt-4 max-h-[560px] max-w-full rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117]"
                  controls
                  playsInline
                  preload="none"
                  src={stage4.masterRender.downloadUrl}
                />
              </details>
            )}

            {provenance && (
              <div className="pt-4 border-t border-[var(--color-outline-variant)]">
                <ArtifactVersions versions={provenance.versions.filter((v) => v.kind === 'master')} kind="master" />
              </div>
            )}

            {savedArtifacts.length > 0 && (
              <div className="pt-4 border-t border-[var(--color-outline-variant)] space-y-3">
                <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                  Saved Disk Renders
                </p>
                <ul className="divide-y divide-[var(--color-outline-variant)]">
                  {savedArtifacts.map((art) => (
                    <li
                      key={art.filename}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <code className="font-mono text-[var(--color-on-surface)] truncate">
                        {art.filename}
                      </code>
                      <a
                        href={art.downloadUrl}
                        download={art.filename}
                        className="btn btn-outline btn-sm ember-data shrink-0"
                      >
                        <Download className="size-3.5" />
                        {(art.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
