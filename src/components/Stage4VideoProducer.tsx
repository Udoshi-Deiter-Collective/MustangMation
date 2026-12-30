import { findUndrawableText } from '../video/compositor';
import { BRAND_LOGO_FILE } from '../video/brand';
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
  Eye,
  Frame,
  Smartphone,
  Clapperboard,
  SkipForward,
  Trash2,
  Tv,
} from 'lucide-react';
import { Waveform } from './aicanvas/andromeda/components/Waveform';
import { ExpandingTabs, type ExpandingTabItem } from './aicanvas/expanding-tabs';
import { UndoDeleteButton } from './aicanvas/delete-button';
import type {
  AudioDirection,
  ProductionRun,
  QAGateCheck,
  Stage4ProducerOutput,
  Stage3StoryboardOutput,
  TopicItem,
} from '../types/pipeline';
import type { MasterRenderResult } from '../types/media';
import { PROVIDERS, type ProductionRouting } from '../types/admin';
import {
  canRecordPublication,
  EXTERNAL_FILE_QA_FAILED,
  isExternalRun,
  isMeasuredMaster,
  lostUploadedMaster,
  MASTER_FILE_QA_FAILED,
  publicationBlockers,
  recordMasterRender,
  renderBlocker,
  setBrandMark,
  showStudioEmblem,
} from '../utils/productionRun';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { isPresenterModelId } from '../utils/wholeVideo';
import { StoryboardApproval } from './StoryboardApproval';
import { ArtifactVersions } from './ArtifactVersions';
import { StaleNarrationAlert } from './StaleNarrationAlert';
import { providerLabel } from '../utils/jobFormat';
import type { ArtifactVersionView, TopicProvenance, VisualsStatus } from '../types/provenance';
import { ErrorReference } from './ErrorReference';
import { JobControlPanel } from './JobControlPanel';
import { useControlJob, useJobTransitions } from '../hooks/useJobs';
import { submitJobApi } from '../utils/jobsApi';
import { jobsStore } from '../utils/jobsStore';
import { deleteVersionApi } from '../utils/provenanceApi';
import { pushErrorToast, pushToast } from '../utils/toast';
import { newIdempotencyKey } from '../utils/studioRequest';
import type { JobSubmitResponse } from '../types/jobs';
import { evaluateQAGate } from '../utils/qaValidator';
import { ensureBrandFonts } from '../utils/fonts';
import { MasterFrameReview } from './MasterFrameReview';
import { FileQaReport } from './FileQaReport';
import { STAGE_PAGE, StageActionBar, StageActionButton } from './StageActionBar';
import { StageMenu } from './StageMenu';
import { stage4Action } from '../utils/stageActions';
import { GenerateVideoPanel } from './GenerateVideoPanel';
import { FilmTakes } from './FilmTakes';
import type { VideoProviderId, VideoProviderReadiness } from '../utils/wholeVideo';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import type { VisualStyles } from '../hooks/useVisualStyles';
import type { PictureKind } from '../types/pipeline';
import { requalifyMaster } from '../utils/mediaQaApi';
import { RestoreUploadAlert } from './RestoreUploadAlert';
import { advertisingBrief, requiredLine } from '../campaign/direction';
import { VideoPreviewPanel } from './VideoPreviewPanel';
import { WordTimingEditor } from './WordTimingEditor';
import { timedScenes, type TimingSource } from '../utils/narrationTimeline';
import type { TimelineResponse } from '../utils/previewApi';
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
  onBack: () => void;
  error: ErrorNotice | null;
  /** Resolves once the server has the job (or rejects); the voiceover controls stay busy until then. */
  onGenerateVoiceover: (voice: AudioDirection['voiceName'], opts?: { force?: boolean; then?: 'render' }) => Promise<void>;
  provenance?: TopicProvenance | null;
  /** True while the storyboard approval is being saved. */
  approving?: boolean;
  onApproveStoryboard?: () => void;
  onRefreshProvenance?: () => void;
  /** Set when this topic's provenance could not be loaded; the approval is then hidden, never another topic's. */
  provenanceError?: unknown | null;
  /** Flushes pending workspace edits so the server renders from the stored run. */
  onFlushWorkspace: () => Promise<void>;
  /** Pulls server-side run changes (e.g. the report Re-run QA stored) into the local workspace. */
  onRefreshWorkspace?: () => void;
  videoProviders?: VideoProviderReadiness;
  /** The Admin's provider, which the film model list starts on. */
  preferredVideoProvider?: VideoProviderId | null;
  styleLibrary: VisualStyles;
  /** Sets the style the video is generated in; the storyboard itself is not affected. */
  onVideoStyleChange: (style: VisualStyleSnapshot) => void;
  /** Opens Stage 2D scrolled to the Video Style selector. */
  onOpenStage2Style: () => void;
  onPictureChoice: (picture: PictureKind) => void;
  /** Saves pending edits before anything is bought; rejects when the server does not have them. */
  onFlushBeforePaying: () => Promise<void>;
  onUpdateStage4: (stage4: Stage4ProducerOutput, expectedStoryboard?: Stage3StoryboardOutput) => void;
  onRegenerateFailedRun: () => void;
  onProceedToStage5: () => void;
  onOpenExternalUpload: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

const VOICES: AudioDirection['voiceName'][] = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'];

const OVERLAY_OPTIONS: ExpandingTabItem<OverlayTemplate>[] = [
  { id: 'none', label: 'Clean Master', icon: Eye },
  { id: 'safezone', label: 'Safe Zone', icon: Frame },
  { id: 'tiktok', label: 'TikTok', icon: Smartphone },
  { id: 'reels', label: 'IG Reels', icon: Clapperboard },
  { id: 'shorts', label: 'YT Shorts', icon: Tv },
];

/** Where a take's caption timings came from, to finish "Captions use …". */
const CAPTION_TIMINGS: Record<TimingSource, string> = {
  provider: 'word timings from the voice provider',
  transcript: 'word timings from a transcript of the voiceover',
  flite: 'word timings measured from the studio voice',
  pauses: 'word timings measured from the pauses in the voiceover',
  estimated: 'estimated word timings',
};

function voiceoverBlob(data: string, type = 'audio/wav') {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

// Keep one decoder source per take. Swapping a live download for a multi-megabyte
// data URL interrupts playback and can close WebKit's media process.
function useRecordingSource(data: string | undefined, type: string | undefined, fallback: string | undefined) {
  const [local, setLocal] = useState<{ data: string; url?: string }>();
  useEffect(() => {
    if (!data) {
      setLocal(undefined);
      return;
    }
    try {
      const url = URL.createObjectURL(voiceoverBlob(data, type));
      setLocal({ data, url });
      return () => URL.revokeObjectURL(url);
    } catch {
      // A malformed local copy must not prevent playback from the saved recording.
      setLocal({ data });
    }
  }, [data, type]);
  if (!data) return fallback;
  return local?.data === data ? local.url ?? fallback : undefined;
}

function QaCheckList({ checks }: { checks: QAGateCheck[] }) {
  return (
    <div className="divide-y divide-[var(--color-outline-variant)]">
      {checks.map((check) => (
        <div key={check.id} className="py-3 last:pb-0 flex items-start justify-between gap-4 text-sm">
          <div className="flex items-start gap-3 min-w-0">
            {check.passed ? (
              <CheckCircle2 className="size-4 text-[var(--color-success)] shrink-0 mt-0.5" />
            ) : (
              <XCircle className="size-4 text-[var(--color-error)] shrink-0 mt-0.5" />
            )}
            <div>
              <p className="font-semibold text-[var(--color-on-surface)]">{check.label}</p>
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">{check.requirement}</p>
            </div>
          </div>
          <span className={`ember-badge ember-data shrink-0 ${check.passed ? 'ember-badge-success' : 'ember-badge-error'}`}>
            {check.measured}
          </span>
        </div>
      ))}
    </div>
  );
}

export function Stage4VideoProducer({
  topic,
  run,
  banList,
  isGeneratingTts,
  voiceProvider,
  captionProvider,
  onBack,
  error,
  onGenerateVoiceover,
  onFlushWorkspace,
  onRefreshWorkspace,
  videoProviders,
  preferredVideoProvider = null,
  styleLibrary,
  onVideoStyleChange,
  onOpenStage2Style,
  onPictureChoice,
  onFlushBeforePaying,
  onUpdateStage4,
  onRegenerateFailedRun,
  onProceedToStage5,
  onOpenExternalUpload,
  provenance = null,
  approving = false,
  onApproveStoryboard,
  onRefreshProvenance,
  provenanceError = null,
  onDeleteTopic,
}: Stage4VideoProducerProps) {
  const [timing, setTiming] = useState<TimelineResponse | null>(null);
  const narration = timing?.timeline ?? null;
  const plannedScenes = run?.stage3?.scenes;
  const scenes = useMemo(
    () => (plannedScenes && narration ? timedScenes(plannedScenes, narration) : plannedScenes ?? []),
    [plannedScenes, narration],
  );
  const isExternalMaster = isExternalRun(run);
  const lettering = useMemo(() => !isExternalMaster && plannedScenes?.length
    ? findUndrawableText({ title:topic.title, scenes:plannedScenes }) : null,
    [isExternalMaster, plannedScenes, topic.title]);
  const flushBeforeGeneration = async () => {
    if (lettering) throw new Error(lettering.message);
    await onFlushBeforePaying();
  };
  const illustratedBoard = scenes.some(scene=>scene.panel);
  const plannedDuration = Math.max((plannedScenes ?? []).reduce((max, s) => Math.max(max, s.endSec), 0), 1);
  const totalDuration = narration?.durationSec ?? plannedDuration;

  const includeBrandMark = showStudioEmblem(run?.stage4);
  const stage4: Stage4ProducerOutput = run?.stage4 ?? {
    audioDirection: {
      voicePersona: 'Conversational, curious narrator with clear pacing.',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif word-by-word highlighting power words in Mint Green or Coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: false,
    },
    youtubeUnlistedVerified: false,
    manifest: {
      asset_id: `VID_${topic.topicCode}_V1_FINAL`,
      file_path: `/renders/2026-12/VID_${topic.topicCode}_1080x1920_30fps.webm`,
      duration_sec: Number(plannedDuration.toFixed(1)),
      resolution: '1080x1920',
      fps: 30,
      bitrate_mbps: 6.0,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      claim_free_audio: true,
      youtube_unlisted_verified: false,
      compliance_check: 'PASS (General educational content)',
    },
  };

  const [isPlaying, setIsPlaying] = useState(false);
  const [voiceoverPlaying, setVoiceoverPlaying] = useState(false);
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
  const [lazyAudio, setLazyAudio] = useState<{ url: string; data?: string } | null>(null);
  const [submittingTts, setSubmittingTts] = useState(false);
  const renderJob = useControlJob({ topicId: topic.id, kind: 'render' });
  const ttsJob = useControlJob({ topicId: topic.id, kind: 'tts' });
  const renderJobActive = renderJob !== null && (renderJob.state === 'queued' || renderJob.state === 'running');
  const binaryReport = stage4.masterRender?.report;
  const readyToPublish = canRecordPublication(run, banList, { masterCurrent: provenance?.masterCurrent ?? null });
  const narrationStale = provenance !== null && !provenance.narration.current;
  const storyboardNode = provenance?.chain.find((n) => n.stage === 'storyboard') ?? null;
  const storyboardState = storyboardNode?.state ?? null;
  const visuals = provenance?.visuals;
  const hasWholeVideo = visuals?.videoTakes.some((t) => t.selected) === true;
  const selectedModel = visuals?.videoTakes.find((t) => t.selected)?.model ?? null;
  const selectedFilmKind = isPresenterModelId(selectedModel) ? 'presenter' as const : 'illustrated' as const;
  const otherPictures: { mode: VisualsStatus['mode']; label: string; choice: Pick<Stage4ProducerOutput, 'visualSource' | 'pictureKind'> }[] = [
    ...(hasWholeVideo ? [{ mode: 'video' as const, label: 'Use the generated video', choice: { visualSource: 'clips' as const, pictureKind: selectedFilmKind } }] : []),
    { mode: 'studio' as const, label: 'Use drawn graphics instead', choice: { visualSource: 'studio' as const, pictureKind: 'drawn' as const } },
  ].filter((picture) => picture.mode !== visuals?.mode);
  const renderBlockedReason =
    lettering?.message ?? renderBlocker(run, { storyboardState }) ?? visuals?.blockedReason ?? (narrationStale ? 'Narration is out of date. Regenerate the voiceover first.' : null);
  const lostUpload = lostUploadedMaster(run, provenance);
  // `captionProvider` is the Admin route, not what timed the captions: a master made from a saved voiceover is captioned
  // from that take's own words. A master from before `timingSource` was recorded names none.
  const master = stage4.masterRender;
  const masterCaptions = master?.timingSource ? CAPTION_TIMINGS[master.timingSource]
    : master?.narration === 'saved-voiceover' ? null
      : master?.captionProvider ? PROVIDERS[master.captionProvider].label : null;
  const masterSources = [
    ...(masterCaptions ? [`Captions: ${masterCaptions}`] : []),
    ...(master?.voiceoverProvider ? [`Voiceover: ${PROVIDERS[master.voiceoverProvider].label}`] : []),
  ];
  const blockers = publicationBlockers(run, banList, { masterCurrent: provenance?.masterCurrent ?? null })
    .map((blocker) => (lostUpload && (blocker === MASTER_FILE_QA_FAILED || blocker === EXTERNAL_FILE_QA_FAILED) ? 'Restore the uploaded video.' : blocker));

  const voiceoverFile = stage4.ttsFilename ?? `VID_${topic.topicCode}_voiceover.wav`;
  const voiceoverUrl = stage4.ttsGeneratedAt
    ? `/api/media/download/${encodeURIComponent(topic.topicCode)}/${encodeURIComponent(voiceoverFile)}?v=${encodeURIComponent(stage4.ttsGeneratedAt)}`
    : undefined;
  const cached = lazyAudio?.url === voiceoverUrl ? lazyAudio : null;
  const audioBase64 = stage4.ttsAudioBase64 ?? cached?.data;
  const hasVoiceover = Boolean(audioBase64 || voiceoverUrl);
  const waitingForAudio = !audioBase64 && !cached;
  const voiceoverSrc = useRecordingSource(audioBase64, stage4.ttsMimeType, waitingForAudio ? undefined : voiceoverUrl);

  // The workspace omits local audio on sync. Keep a completed take through
  // that refresh so the native player never restarts mid-listen.
  useEffect(() => {
    if (!voiceoverUrl) {
      setLazyAudio(null);
      return;
    }
    if (stage4.ttsAudioBase64) {
      if (cached?.data !== stage4.ttsAudioBase64) setLazyAudio({ url: voiceoverUrl, data: stage4.ttsAudioBase64 });
      return;
    }
    if (cached) return;
    let active = true;
    void fetchArtifactBase64(voiceoverUrl)
      .then((data) => { if (active) setLazyAudio({ url: voiceoverUrl, data }); })
      // Let the native control try the authenticated file if the local copy failed.
      .catch(() => { if (active) setLazyAudio({ url: voiceoverUrl }); });
    return () => { active = false; };
  }, [stage4.ttsAudioBase64, voiceoverUrl, cached]);

  const masterVersions = (provenance?.versions ?? []).filter((v) => v.kind === 'master');
  /** Changes when a version's file is removed, so the preview never falls back to a deleted file. */
  const storedMasters = masterVersions.filter((v) => v.status !== 'purged').map((v) => v.id).join(',');
  const masterVersionLabel = masterVersions.length > 0 ? String(Math.max(...masterVersions.map((v) => v.version))) : null;

  const activeMasterVideo = useMemo(() => {
    if (stage4.masterRender?.downloadUrl) {
      return {
        downloadUrl: stage4.masterRender.downloadUrl,
        filename: stage4.masterRender.filename,
        displayName: stage4.masterRender.originalFilename ?? stage4.masterRender.filename,
        isExternal: stage4.masterRender.source === 'external-upload',
        sourceLabel:
          stage4.masterRender.source === 'external-upload'
            ? stage4.masterRender.externalSourceTool
              ? `External · ${stage4.masterRender.externalSourceTool}`
              : 'External upload'
            : 'Rendered master',
      };
    }
    const activeVersion = masterVersions.find((v) => v.status === 'active' && Boolean(v.downloadUrl));
    if (activeVersion?.downloadUrl) {
      const isExt = activeVersion.provider === 'external-upload';
      return {
        downloadUrl: activeVersion.downloadUrl,
        filename: activeVersion.filename,
        displayName: activeVersion.filename,
        isExternal: isExt,
        sourceLabel: isExt ? 'External upload' : 'Rendered master',
      };
    }
    // A known version that is not active was replaced or failed; showing it here would pass it off as the master.
    const diskVideo = savedArtifacts.find((a) => /\.(mp4|webm|mov|m4v|mkv)$/i.test(a.filename) && !masterVersions.some((v) => v.filename === a.filename));
    if (diskVideo) {
      const isExt = /_external_/i.test(diskVideo.filename);
      return {
        downloadUrl: diskVideo.downloadUrl,
        filename: diskVideo.filename,
        displayName: diskVideo.filename,
        isExternal: isExt,
        sourceLabel: isExt ? 'External upload' : 'Saved render',
      };
    }
    return null;
  }, [stage4.masterRender, masterVersions, savedArtifacts]);

  type MonitorMode = 'master' | 'preview' | 'canvas';
  const [monitorPreference, setMonitorPreference] = useState<{ key: string; mode: MonitorMode }>();
  const masterPlayer = useRef<HTMLVideoElement>(null);
  const monitorKey = topic.topicCode + '/' + (activeMasterVideo?.downloadUrl ?? 'draft');
  const hasPreview = Boolean(run && !isExternalMaster && !lostUpload);
  const sources: { mode: MonitorMode; label: string }[] = [];
  if (activeMasterVideo) sources.push({ mode:'master', label:activeMasterVideo.isExternal ? 'Uploaded master' : 'Master' });
  if (hasPreview) sources.push({ mode:'preview', label:'Preview' });
  if (!illustratedBoard && hasPreview) sources.push({ mode:'canvas', label:'Storyboard tools' });
  // Each new master opens on its actual file, even if another view was open before it finished.
  const monitorMode = monitorPreference?.key === monitorKey && sources.some(s => s.mode === monitorPreference.mode)
    ? monitorPreference.mode : sources[0]?.mode ?? 'canvas';
  // The server already stored the new report on the run (only if the run still records this same file), so pull it
  // rather than writing back a stage4 captured before the await: that copy would revert a render, caption timings or
  // settings that landed while QA re-ran.
  const handleRequalified = () => {
    onRefreshWorkspace?.();
    onRefreshProvenance?.();
  };

  const [rechecking, setRechecking] = useState(false);
  /** Measures the stored file again. For an upload the topic lost, this also links it back. Costs nothing. */
  const recheckFile = async (done: string) => {
    setRechecking(true);
    try {
      await onFlushWorkspace();
      const { report } = await requalifyMaster(topic.id);
      handleRequalified();
      if (report.passedAllHardChecks) pushToast(`${done} It passed every file check.`, 'success');
      else pushToast(`${done} It failed a file check. See File QA.`, 'error');
    } catch (err) {
      pushErrorToast(err, 'Could not check the file.');
    } finally {
      setRechecking(false);
    }
  };

  const restoreAlert = lostUpload && (
    <RestoreUploadAlert version={lostUpload.version} />
  );

  const deleteVersion = async (version: ArtifactVersionView) => {
    try {
      await onFlushWorkspace();
      await deleteVersionApi(topic.id, version.id);
      pushToast(`Version ${version.version} deleted.`, 'success');
    } catch (err) {
      pushErrorToast(err, `Could not delete version ${version.version}.`);
      throw err;
    } finally {
      // Refreshed on failure too: a refusal usually means the version changed since this list was loaded.
      handleRequalified();
    }
  };
  const versionsPanel = provenance && (
    <ArtifactVersions versions={masterVersions} topicPublished={topic.status === 'published'} run={run} onDelete={deleteVersion} />
  );

  const announceMaster = (result: MasterRenderResult) => {
    const narration = result.narration === 'saved-voiceover' ? 'saved voiceover'
      : result.narration === 'generated-voiceover' ? 'new provider narration' : 'local narration';
    const { sourceSec = 0, speed = 1 } = result.narrationTiming ?? {};
    const change = Math.round(Math.abs(speed - 1) * 100);
    const timing = change === 0 ? ''
      : ` The ${sourceSec.toFixed(1)} s voiceover was ${speed > 1 ? 'sped up' : 'slowed'} ${change}% to fit; listen for ${speed > 1 ? 'rushed' : 'dragging'} delivery.`;
    setExportReference(undefined);
    setExportSeverity(result.report.passedAllHardChecks ? 'success' : 'error');
    setExportNote((result.report.passedAllHardChecks
      ? `Master passed every file check using ${narration}.`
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
  }, [topic.topicCode, stage4.ttsGeneratedAt, stage4.masterRender?.filename, storedMasters]);

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const audioEngineRef = useRef<ClaimFreeAudioEngine | null>(null);
  const brandLogoRef = useRef<HTMLImageElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);

  // Load Verio logo for optional own-brand mark on canvas
  useEffect(() => {
    const img = new Image();
    img.src = '/' + BRAND_LOGO_FILE;
    brandLogoRef.current = img;
    return () => {
      audioEngineRef.current?.stop();
    };
  }, []);

  // Previews wait for the bundled brand fonts so the first frame matches the render (QA-05).
  const [fontsReady, setFontsReady] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    void ensureBrandFonts().then((ok) => { if (active) setFontsReady(ok); });
    return () => { active = false; };
  }, []);

  // Draw current frame on preview canvas
  useEffect(() => {
    if (monitorMode !== 'canvas' || fontsReady === null) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderVideoFrame(ctx, {
      scenes,
      timeSec: currentTime,
      topicTitle: topic.title,
      overlay,
      includeBrandMark,
      brandLogoImg: brandLogoRef.current,
    });
  }, [monitorMode, scenes, currentTime, topic.title, overlay, includeBrandMark, fontsReady]);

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
    if (lettering) throw new Error(lettering.message);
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
    const src = voiceoverSrc ?? voiceoverUrl;
    if (!src) return;
    const a = document.createElement('a');
    a.href = src;
    a.download = `${stage4.manifest.asset_id}_voiceover.wav`;
    a.click();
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

      await ensureBrandFonts();
      const draw = (timeSec: number) => renderVideoFrame(ctx, {
        scenes,
        timeSec,
        topicTitle: topic.title,
        overlay: 'none',
        includeBrandMark,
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
    if (lettering) throw new Error(lettering.message);
    await onFlushWorkspace();
    const response = await submitJobApi({ kind: 'render', topicId: topic.id, force: force || undefined }, newIdempotencyKey());
    jobsStore.track(response.job);
    return response;
  };

  const handleExportMasterVideo = async (serverMaster: boolean) => {
    if (!scenes.length || isExportingVideo || submittingRender || lettering) return;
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
        // Focus stays on the control that started the job; progress is announced, not focused (UI-SPEC).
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

  const usesUploadedAudio = isExternalMaster || lostUpload !== null;
  const voiceoverSkipped = stage4.voiceoverSkipped === true;
  const setVoiceoverSkipped = (skipped: boolean) => onUpdateStage4({ ...stage4, voiceoverSkipped: skipped });

  const qaSectionRef = useRef<HTMLElement>(null);
  const masterReport = stage4.masterRender?.report ?? null;
  const rendering = submittingRender || renderJobActive;
  const next = stage4Action({
    busy: rendering ? 'render' : isExportingVideo ? 'webm' : null,
    hasStoryboard: scenes.length > 0,
    lostUpload: lostUpload !== null,
    external: isExternalMaster,
    readyToPublish,
    storyboardApproved: run?.stage3?.verificationStatus === 'approved',
    storyboard: storyboardNode,
    visualsBlockedReason: visuals?.blockedReason ?? null,
    narrationStale,
    paidVoiceProvider: voiceProvider && voiceProvider !== 'studio' ? providerLabel(voiceProvider) : null,
    master: masterReport && {
      passes: masterReport.passedAllHardChecks,
      measured: isMeasuredMaster(run),
      current: provenance?.masterCurrent ?? null,
    },
    failedChecks: qaResult?.hardFailedCount ?? 0,
  });
  const isApproved = run?.stage3?.verificationStatus === 'approved' && (!storyboardNode || storyboardNode.state === 'approved');
  const showGenerate = videoProviders !== undefined && scenes.length > 0 && !isExternalMaster;
  // Rendering the approved picture with local or already recorded narration is
  // independent of buying new footage. Route paid work through the cost review.
  const needsTake = !provenance?.narration.activeVoiceoverVersionId || provenance.narration.legacy;
  const useCostReview = voiceProvider !== 'studio';
  const makesVideo = next.kind === 'render' || next.kind === 'regenerate-narration';
  // What Generate video shows as selected. Anything but Slideshow buys footage, so the bar must not render stills
  // while the panel beside it says Animated Video or Presenter.
  const picture = stage4.pictureKind ?? (scenes.some((s) => s.panel) ? 'illustrated' : 'drawn');
  const buysPicture = makesVideo && picture !== 'drawn' && !hasWholeVideo;
  const reviewGeneration = showGenerate && !lettering && (
    ((next.kind === 'regenerate-narration' || (next.kind === 'render' && needsTake)) && useCostReview)
    || buysPicture
    || (next.kind === 'open-stage3' && isApproved && Boolean(visuals?.blockedReason)));
  const renderMaster = () => {
    if (needsTake) {
      if (useCostReview) return;
      return void requestVoiceover({ then:'render' }).catch(() => {});
    }
    return void handleExportMasterVideo(true);
  };
  const runNext = () => {
    if (reviewGeneration) {
      // The bar and the panel are one action: this asks for the price, and Start in the panel is the only purchase.
      const generate = document.querySelector<HTMLElement>('[data-testid="generate-video"]');
      generate?.scrollIntoView({block:'center'});
      const quote = generate?.querySelector<HTMLButtonElement>('[data-action="quote"]:not(:disabled)');
      if (quote) quote.click();
      (generate?.querySelector<HTMLButtonElement>('[data-action="start"]:not(:disabled)') ?? quote
        ?? generate?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)'))?.focus();
      return;
    }
    switch (next.kind) {
      case 'restore': return void recheckFile('Uploaded video restored.');
      case 'recheck': return void recheckFile('File checks finished.');
      case 'continue': return onProceedToStage5();
      case 'replace-upload': return onOpenExternalUpload();
      case 'open-stage3': return onBack();
      case 'approve': return onApproveStoryboard?.();
      case 'regenerate-narration': return void requestVoiceover({ then: 'render' }).catch(() => {});
      case 'render': return renderMaster();
      case 'review-checks': return qaSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      case 'busy': return undefined;
    }
  };
  const nextBusy = next.kind === 'busy' || rechecking || (next.kind === 'approve' && approving)
    || (next.kind === 'regenerate-narration' && voiceoverBusy)
    || (next.kind === 'render' && (voiceoverBusy || !provenance || (needsTake && useCostReview && !showGenerate)));
  const canRenderAgain = (next.kind === 'continue' || next.kind === 'review-checks') && !isExternalMaster && scenes.length > 0 && !(needsTake && useCostReview);
  const cannotStart = Boolean(lettering && (reviewGeneration || next.kind === 'render' || next.kind === 'regenerate-narration' || next.kind === 'approve'));
  const actionBar = (
    <StageActionBar
      testId="stage4-next-bar"
      back={{ label: 'Storyboard', onClick: onBack }}
      tone={next.tone}
      status={cannotStart ? lettering!.message : next.status}
      statusId="stage4-status"
    >
      {canRenderAgain && (
        <button
          type="button"
          data-testid="render-master-button"
          onClick={renderMaster}
          disabled={renderBlockedReason !== null || voiceoverBusy || !provenance}
          title={renderBlockedReason ?? undefined}
          className="btn btn-outline"
        >
          <Film className="size-4" aria-hidden="true" />
          Render again
        </button>
      )}
      <StageActionButton
        data-testid={next.kind === 'render' ? 'render-master-button' : next.kind === 'continue' ? 'proceed-to-publish-button' : 'stage4-next-action'}
        onClick={runNext}
        disabled={next.disabled || nextBusy || cannotStart}
        aria-busy={nextBusy}
        aria-describedby="stage4-status"
        className="btn btn-primary"
      >
        {nextBusy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {reviewGeneration || (next.kind === 'render' && needsTake) ? 'Generate video' : next.label}
        {next.kind === 'continue' && <ArrowRight className="size-4" aria-hidden="true" />}
      </StageActionButton>
    </StageActionBar>
  );
  const stageMenu = (
    <StageMenu
      items={[
        { label: 'Download manifest', icon: Download, onSelect: handleDownloadManifest },
        ...(scenes.length > 0 && !illustratedBoard ? [{ label: 'Export WebM', icon: Film, onSelect: () => void handleExportMasterVideo(false), disabled: isExportingVideo || Boolean(lettering) }] : []),
        ...(onDeleteTopic ? [{ label: 'Delete topic', icon: Trash2, onSelect: () => onDeleteTopic(topic), disabled: isExportingVideo || rendering, destructive: true }] : []),
      ]}
    />
  );

  if (!scenes.length) {
    if (isExternalMaster && stage4.masterRender) {
      const extMaster = stage4.masterRender;
      return (
        <div className={`${STAGE_PAGE} studio-upload-review`}>
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
            <div>
              <p className="ember-overline text-[var(--color-primary-strong)]">
                Stage 4 · Review uploaded video
              </p>
              <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
                <span className="ember-data mr-2">#{topic.topicCode}</span>
                {topic.title}
              </h1>
              <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
                Finished edit
                {extMaster.externalSourceTool ? ` (${extMaster.externalSourceTool})` : ''}. Review the file checks and watch the edit before choosing destinations.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button type="button" onClick={onOpenExternalUpload} className="btn btn-outline">
                <Upload className="size-4" />
                Replace video
              </button>
              {stageMenu}
            </div>
          </div>

          <div className="studio-upload-grid grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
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
                  ref={masterPlayer}
                  controls
                  playsInline
                  aria-label="Uploaded master video"
                  src={extMaster.downloadUrl}
                  className="max-h-[540px] max-w-full block"
                />
              </div>
              <div className="studio-file-tools w-full flex items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)] text-xs">
                <code className="font-mono text-[var(--color-on-surface-variant)] truncate">
                  {extMaster.originalFilename ?? extMaster.filename}
                </code>
                <MasterFrameReview key={extMaster.downloadUrl} player={masterPlayer} url={extMaster.downloadUrl} />
                <a href={extMaster.downloadUrl} download={extMaster.filename} className="btn btn-outline btn-sm shrink-0">
                  <Download className="size-3.5" />
                  Download
                </a>
              </div>
            </section>

            <div className="xl:col-span-7 space-y-6">
              <FileQaReport
                topicId={topic.id}
                report={extMaster.report}
                versionLabel={masterVersionLabel}
                onRequalified={handleRequalified}
              />

              <section className="ember-card p-6 space-y-4">
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  File and versions
                </h2>
                <details>
              <summary className="cursor-pointer text-sm font-semibold text-[var(--color-primary-strong)]">Show the raw manifest</summary>
              <pre tabIndex={0} className="ember-code mt-3">{JSON.stringify(stage4.manifest, null, 2)}</pre>
            </details>
                {versionsPanel}
              </section>
            </div>
          </div>

          {actionBar}
        </div>
      );
    }

    return (
      <div className={STAGE_PAGE}>
        {restoreAlert}
        <div className="ember-card p-12 text-center">
          <h1 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            No storyboard for topic <span className="ember-data">#{topic.topicCode}</span> yet
          </h1>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[58ch] mx-auto">
            Create and approve a storyboard to render here, or upload a finished video.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={onOpenExternalUpload} className="btn btn-outline">
              <Upload className="size-4" />
              Upload video
            </button>
            {stageMenu}
          </div>
        </div>
        {actionBar}
      </div>
    );
  }

  return (
    <div className={`${STAGE_PAGE} studio-assembly`} data-stored={activeMasterVideo ? true : undefined}>
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 4 · Video and file checks
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Video
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Generate the video, then check the picture, voice and captions before publishing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button type="button" onClick={onOpenExternalUpload} className="btn btn-outline">
            <Upload className="size-4" />
            Upload video
          </button>
          {stageMenu}
        </div>
      </div>

      {/* Main Two-Column Workstation */}
      <div className="studio-production-monitor">
        <section
          aria-label="9:16 vertical video preview monitor"
          className="studio-picture ember-card p-4 flex flex-col items-center gap-3 max-h-[calc(100dvh-166px)] overflow-y-auto"
        >
          {sources.length > 1 && (
            <div role="group" aria-label="Preview monitor source" className="ember-segmented w-full justify-center flex-wrap">
              {sources.map(({mode,label}) => (
                <button
                  type="button"
                  key={mode}
                  aria-pressed={monitorMode === mode}
                  onClick={() => {
                    if (mode === monitorMode) return;
                    setIsPlaying(false);
                    audioEngineRef.current?.stop();
                    setMonitorPreference({key:monitorKey, mode});
                  }}
                  className={`ember-segmented-btn flex-1 ${monitorMode === mode ? 'ember-segmented-btn-active' : ''}`}
                >{label}</button>
              ))}
            </div>
          )}
          {run && hasPreview && (
            <VideoPreviewPanel key={topic.id} requiredWording={requiredLine(advertisingBrief(topic))} topicCode={topic.topicCode} run={run} title={topic.title}
              refreshKey={provenance} onTimeline={setTiming} embedded active={monitorMode === 'preview'} />
          )}
          {monitorMode === 'master' && activeMasterVideo ? (
            <>
              <div className="w-full flex items-center justify-between gap-2 text-xs">
                <span className={`ember-badge ${activeMasterVideo.isExternal ? 'ember-badge-info' : 'ember-badge-success'}`}>
                  {activeMasterVideo.sourceLabel}
                </span>
                <span className="ember-data text-[var(--color-on-surface-variant)]">
                  {stage4.masterRender
                    ? `${stage4.masterRender.report.width}×${stage4.masterRender.report.height} · ${stage4.masterRender.report.fps}fps · ${stage4.masterRender.report.durationSec}s`
                    : '1080×1920 · 9:16'}
                </span>
              </div>

              <div className="studio-master-fit">
                <div className="studio-frame relative rounded-[var(--radius-xl)] overflow-hidden border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-3)]">
                  <video
                    key={activeMasterVideo.downloadUrl}
                    ref={masterPlayer}
                    controls
                    playsInline
                    preload="metadata"
                    src={activeMasterVideo.downloadUrl}
                    aria-label={`Master video preview for ${topic.title}`}
                    className="w-[270px] h-[480px] sm:w-[300px] sm:h-[533px] object-contain block"
                  />
                </div>
              </div>

              <div className="studio-file-tools w-full flex items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)] text-xs">
                <code className="font-mono text-[var(--color-on-surface-variant)] truncate">
                  {activeMasterVideo.displayName}
                </code>
                <MasterFrameReview key={activeMasterVideo.downloadUrl} player={masterPlayer} url={activeMasterVideo.downloadUrl} />
                <a
                  href={activeMasterVideo.downloadUrl}
                  download={activeMasterVideo.filename}
                  className="btn btn-outline btn-sm shrink-0"
                >
                  <Download className="size-3.5" />
                  Download
                </a>
              </div>
            </>
          ) : monitorMode === 'canvas' ? (
            <>
              <p className="text-xs text-[var(--color-on-surface-variant)]">Check platform overlays and the audio bed on the storyboard. Preview shows the artwork and captions used for the master.</p>
              {/* Platform Overlay Template Switcher */}
              <ExpandingTabs
                items={OVERLAY_OPTIONS}
                value={overlay}
                onChange={setOverlay}
                ariaLabel="Platform safe-zone overlay template"
                className="w-full justify-center"
              />

              {fontsReady === false && (
                <div role="status" className="ember-alert ember-alert-warning">
                  Some brand fonts didn&apos;t load, so the preview may not match the rendered video. Reload the page. If this persists, tell an admin.
                </div>
              )}

              {/* 9:16 Canvas Viewport (isolated Brand Visual Bible canvas) */}
              <div className="studio-frame relative rounded-[var(--radius-xl)] overflow-hidden border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-3)]">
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
                  <span>{totalDuration.toFixed(1)}s{narration ? '' : ' planned'}</span>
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
            </>
          ) : null}
        </section>

        {/* Right: 4A Audio/Voice + Automated QA Gate + 4C Manifest */}
        <div className="studio-production-settings space-y-5">
          {lettering && <div role="alert" className="ember-alert ember-alert-warning" data-testid="generation-text-warning">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true"/>
            <div><p>{lettering.message}</p><button className="btn btn-outline btn-sm mt-2" type="button" onClick={onBack}>Edit storyboard</button></div>
          </div>}
          {showGenerate && !lettering && (
            <GenerateVideoPanel key={`generate-${topic.id}`} topicId={topic.id} topicCode={topic.topicCode} run={run} providers={videoProviders} approved={isApproved}
              onPictureChoice={onPictureChoice} onFlush={flushBeforeGeneration} onRefreshWorkspace={() => onRefreshWorkspace?.()} />
          )}

          {run && !isExternalMaster && (
            <FilmTakes topic={topic} run={run} providers={videoProviders} preferredProvider={preferredVideoProvider} provenance={provenance ?? null}
              approved={isApproved && !lettering} styles={styleLibrary} onVideoStyleChange={onVideoStyleChange} onOpenStage2Style={onOpenStage2Style}
              onFlush={flushBeforeGeneration} onChanged={() => onRefreshProvenance?.()} />
          )}

          {!provenance && provenanceError !== null && !(provenanceError instanceof StudioApiError && provenanceError.status === 404) && (
            <div role="alert" data-testid="provenance-error" className="ember-alert ember-alert-error">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-2">
                <p>Could not load the approval for this topic. {toErrorNotice(provenanceError, 'Please try again.').message}</p>
                <ErrorReference correlationId={toErrorNotice(provenanceError, '').correlationId} />
                {onRefreshProvenance && (
                  <button type="button" className="btn btn-outline btn-sm" onClick={onRefreshProvenance}>
                    Retry loading
                  </button>
                )}
              </div>
            </div>
          )}

          {restoreAlert}

          {provenance && onApproveStoryboard && (
            <StoryboardApproval provenance={provenance} />
          )}

          {narrationStale && provenance && (
            <StaleNarrationAlert changedScenes={provenance.narration.changedScenes} />
          )}

          {!isExternalMaster && visuals && hasWholeVideo && (
            <div data-testid="visual-source" className="ember-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-sm text-[var(--color-on-surface)]">
                {visuals.mode === 'video'
                  ? 'The master uses the generated video, with your voice and caption settings.'
                  : 'The master uses the storyboard. Your generated video is saved separately.'}
              </p>
              <div className="flex flex-wrap gap-2 shrink-0">
                {otherPictures.map(({ mode, label, choice }) => (
                  <button key={mode} type="button" className="btn btn-outline btn-sm" onClick={() => onUpdateStage4({ ...stage4, ...choice })}>{label}</button>
                ))}
              </div>
            </div>
          )}
          {!isExternalMaster && visuals && !hasWholeVideo && (
            <div data-testid="no-video-note" role="status" className="ember-alert ember-alert-info flex-wrap items-center justify-between gap-3">
              <p>The master will use your storyboard pictures. Choose Animated Video above to generate motion.</p>
            </div>
          )}
          {stage4.masterRender?.clipNotes?.length ? (
            <div data-testid="clip-notes" role="status" className="ember-alert ember-alert-warning">
              <Info className="size-4 shrink-0 mt-0.5" />
              <ul className="space-y-1">{stage4.masterRender.clipNotes.map((note) => <li key={note}>{note}</li>)}</ul>
            </div>
          ) : null}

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

          {/* 4A. Audio & Voice Direction */}
          <section className="studio-voice ember-card p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  4A. Voice and soundtrack
                </h2>
                <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                  {voiceProvider ? PROVIDERS[voiceProvider].label : 'Configured voice provider'} · Target{' '}
                  <span className="ember-data">{stage4.audioDirection.targetLufs} LUFS</span>
                </p>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                  {narration && timing?.timingSource
                    ? `Captions use ${CAPTION_TIMINGS[timing.timingSource]}.`
                    : captionProvider && captionProvider !== 'studio'
                    ? `MP4 captions use ${PROVIDERS[captionProvider].label} transcription. The preview uses storyboard timing.`
                    : 'Captions use storyboard timing.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!voiceoverSkipped && voiceProvider === 'gemini' && (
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
                {voiceoverSkipped ? (
                  <button
                    type="button"
                    data-testid="voiceover-unskip"
                    onClick={() => setVoiceoverSkipped(false)}
                    className="btn btn-outline"
                  >
                    <Mic className="size-4" />
                    Use a voiceover
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="voiceover-skip"
                    onClick={() => setVoiceoverSkipped(true)}
                    disabled={voiceoverBusy || Boolean(lettering)}
                    className="btn btn-outline"
                  >
                    <SkipForward className="size-4" />
                    Skip voiceover
                  </button>
                )}
                {!voiceoverSkipped && <button
                  type="button"
                  onClick={() => void requestVoiceover().catch(() => {})}
                  disabled={voiceoverBusy || Boolean(lettering)}
                  aria-busy={voiceoverBusy}
                  className="btn btn-outline"
                >
                  {voiceoverBusy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Mic className="size-4 text-[var(--color-primary-strong)]" />
                  )}
                  {hasVoiceover ? 'Regenerate voiceover' : 'Generate voiceover'}
                </button>}
              </div>
            </div>

            {(voiceoverSkipped || usesUploadedAudio) && (
              <div role="status" data-testid="voiceover-skipped-note" className="ember-alert ember-alert-info">
                <Info className="size-4 shrink-0 mt-0.5" />
                <p>
                  {usesUploadedAudio
                    ? 'The uploaded video has its own audio, so no voiceover is needed.'
                    : voiceProvider && voiceProvider !== 'studio'
                      ? `Voiceover skipped. Upload a video that already has audio, or render here: a render with no up-to-date voiceover makes the narration with ${providerLabel(voiceProvider)} and uses its credits.`
                      : 'Voiceover skipped. Upload a video that already has audio, or render here: a render with no up-to-date voiceover makes the narration with the studio voice.'}
                </p>
              </div>
            )}

            {ttsJob && (
              <JobControlPanel
                job={ttsJob}
                testId="voiceover-job-panel"
                onNewTake={() => requestVoiceover({ force: true })}
              />
            )}

            {hasVoiceover && (
              <div className="space-y-2.5 p-3 rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] border border-[var(--color-outline-variant)]">
                <div className="rounded-[var(--radius-sm)] bg-[var(--color-surface)] border border-[var(--color-outline-variant)] px-2.5 py-1.5">
                  <Waveform
                    samples={96}
                    height={44}
                    amplitude={voiceoverPlaying || isPlaying ? 0.62 : 0.34}
                    speed={voiceoverPlaying || isPlaying ? 0.85 : 0.4}
                    color="var(--color-primary)"
                    showBars
                    showCenterline
                    paused={!voiceoverPlaying && !isPlaying}
                  />
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  {stage4.ttsProvider && (
                    <span className="ember-badge ember-badge-neutral">
                      {PROVIDERS[stage4.ttsProvider].label}
                    </span>
                  )}
                  <audio
                    key={voiceoverUrl}
                    controls
                    aria-label="Voiceover recording"
                    aria-busy={!voiceoverSrc}
                    src={voiceoverSrc}
                    onPlay={() => setVoiceoverPlaying(true)}
                    onPause={() => setVoiceoverPlaying(false)}
                    onEnded={() => setVoiceoverPlaying(false)}
                    className="h-9 flex-1"
                  />
                  <button
                    type="button"
                    onClick={handleDownloadWav}
                    className="btn btn-outline btn-sm shrink-0"
                  >
                    <Download className="size-3.5" />
                    WAV
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[var(--color-outline-variant)] text-sm">
              <label className="inline-flex items-center gap-2 text-[var(--color-on-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeBrandMark}
                  onChange={(e) =>
                    onUpdateStage4(setBrandMark(stage4, e.target.checked))
                  }
                  className="size-[18px]"
                />
                Include Verio corner emblem
              </label>
            </div>

            {run?.stage3 && scenes.length > 0 && (
              <WordTimingEditor
                topicId={topic.id}
                scenes={scenes}
                topicTitle={topic.title}
                masterAudioUrl={stage4.masterRender?.downloadUrl ?? null}
                onSaved={() => onRefreshProvenance?.()}
              />
            )}
          </section>

          {/* Automated QA Gate */}
          {run?.videoStyle?.id === 'campaign-artwork' && (
            <p className="ember-alert ember-alert-info">Review the opening shot, offer and required wording in the finished video. File checks cannot verify a product claim.</p>
          )}
          {qaResult && (
            <section ref={qaSectionRef} className="ember-card p-6 space-y-4 scroll-mt-20">
              <div className="space-y-1.5">
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  4B. Quality checks
                </h2>
                <span
                  className={`ember-badge ember-data ${
                    qaResult.readyToPublish ? 'ember-badge-success' : 'ember-badge-error'
                  }`}
                >
                  {qaResult.readyToPublish
                    ? `All ${qaResult.checks.length} checks passed`
                    : `${qaResult.hardFailedCount} ${qaResult.hardFailedCount === 1 ? 'check' : 'checks'} failed`}
                </span>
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
                    <p className="font-semibold">Before you can publish:</p>
                    <ul className="list-disc pl-5 text-sm">
                      {blockers.map((blocker) => (
                        <li key={blocker}>{blocker}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* Rewriting the script and storyboard cannot fix an uploaded file, and would reset the storyboard approval. */}
              {!qaResult.readyToPublish && !usesUploadedAudio && (
                <UndoDeleteButton
                  label="Rebuild this video from the script"
                  countingLabel="Undo rebuild"
                  doneLabel="Rebuilding"
                  onConfirm={onRegenerateFailedRun}
                />
              )}
              <QaCheckList checks={qaResult.checks.filter((c) => !c.passed)} />
              {qaResult.passedCount > 0 && (
                <details className="border-t border-[var(--color-outline-variant)] pt-3">
                  <summary className="cursor-pointer text-sm font-semibold text-[var(--color-primary-strong)]">
                    Show {qaResult.passedCount} passed {qaResult.passedCount === 1 ? 'check' : 'checks'}
                  </summary>
                  <QaCheckList checks={qaResult.checks.filter((c) => c.passed)} />
                </details>
              )}
            </section>
          )}

          {/* 4C. Finalized Output Manifest & Server Render Artifacts */}
          <section className="ember-card p-6 space-y-4">
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              4C. File and versions
            </h2>
            <details>
              <summary className="cursor-pointer text-sm font-semibold text-[var(--color-primary-strong)]">Show the raw manifest</summary>
              <pre tabIndex={0} className="ember-code mt-3">{JSON.stringify(stage4.manifest, null, 2)}</pre>
            </details>

            {binaryReport && (
              <div className="pt-4 border-t border-[var(--color-outline-variant)] space-y-3">
                {masterSources.length > 0 && (
                  <p data-testid="master-sources" className="text-xs text-[var(--color-on-surface-variant)]">{masterSources.join(' · ')}</p>
                )}
                <FileQaReport
                  topicId={topic.id}
                  report={binaryReport}
                  versionLabel={masterVersionLabel}
                  onRequalified={handleRequalified}
                />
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
                {versionsPanel}
              </div>
            )}
          </section>
        </div>
      </div>

      {actionBar}
    </div>
  );
}
