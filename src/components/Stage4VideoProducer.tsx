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
} from 'lucide-react';
import type {
  AudioDirection,
  ProductionRun,
  Stage4ProducerOutput,
  Stage3StoryboardOutput,
  TopicItem,
} from '../types/pipeline';
import { PROVIDERS, type ProductionRouting } from '../types/admin';
import { canRecordPublication, recordMasterRender } from '../utils/productionRun';
import { evaluateQAGate } from '../utils/qaValidator';
import { renderVideoFrame, type OverlayTemplate } from '../utils/canvasRenderer';
import { ClaimFreeAudioEngine } from '../utils/audioEngine';
import {
  fetchTopicArtifacts,
  renderHeadlessMaster,
  type RenderArtifactInfo,
} from '../utils/apiClient';

interface Stage4VideoProducerProps {
  topic: TopicItem;
  run?: ProductionRun;
  banList: string[];
  isGeneratingTts: boolean;
  voiceProvider?: ProductionRouting['voiceover'];
  captionProvider?: ProductionRouting['captions'];
  error: string | null;
  onGenerateVoiceover: (voice: AudioDirection['voiceName']) => void;
  onUpdateStage4: (stage4: Stage4ProducerOutput, expectedStoryboard?: Stage3StoryboardOutput) => void;
  onRegenerateFailedRun: () => void;
  onProceedToStage5: () => void;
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
  onUpdateStage4,
  onRegenerateFailedRun,
  onProceedToStage5,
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
  const binaryReport = stage4.masterRender?.report;
  const voiceoverUrl = stage4.ttsGeneratedAt
    ? `/api/media/download/${encodeURIComponent(topic.topicCode)}/VID_${encodeURIComponent(topic.topicCode)}_voiceover.wav?v=${encodeURIComponent(stage4.ttsGeneratedAt)}`
    : undefined;
  const voiceoverSrc = stage4.ttsAudioBase64
    ? `data:${stage4.ttsMimeType || 'audio/wav'};base64,${stage4.ttsAudioBase64}`
    : voiceoverUrl;
  const [savedArtifacts, setSavedArtifacts] = useState<RenderArtifactInfo[]>([]);

  useEffect(() => {
    let active = true;
    void fetchTopicArtifacts(topic.topicCode).then((list) => {
      if (active) setSavedArtifacts(list);
    });
    return () => {
      active = false;
    };
  }, [topic.topicCode, stage4.ttsGeneratedAt]);

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const audioEngineRef = useRef<ClaimFreeAudioEngine | null>(null);
  const brandLogoRef = useRef<HTMLImageElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);

  // Load Mustangmation logo for optional own-brand mark on canvas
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
        ttsBase64: stage4.ttsAudioBase64,
        voiceoverUrl,
        startOffsetSec: currentTime,
        enableBed: enableMusicBed,
      });
    }
  };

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
    if (!stage4.ttsAudioBase64) {
      if (voiceoverUrl) window.location.assign(voiceoverUrl);
      return;
    }
    const binary = atob(stage4.ttsAudioBase64);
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
        ttsBase64: stage4.ttsAudioBase64,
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

  const handleExportMasterVideo = async (serverMaster: boolean) => {
    if (!scenes.length || isExportingVideo) return;
    if (!serverMaster && typeof MediaRecorder === 'undefined') {
      setExportNote('MediaRecorder is unavailable in this browser.');
      return;
    }
    const storyboard = run?.stage3;
    if (!storyboard) return;

    setIsPlaying(false);
    audioEngineRef.current?.stop();
    setIsExportingVideo(true);
    setExportProgressPct(0);
    setExportNote(serverMaster
      ? 'Rendering and verifying the MP4 on the server. This can take a minute.'
      : 'Recording the full timeline as WebM. Keep this tab in the foreground.');

    try {
      if (serverMaster) {
        const result = await renderHeadlessMaster({
          topicCode: topic.topicCode,
          title: topic.title,
          format: run.format,
          storyboard,
          includeBrandMark: stage4.audioDirection.includeBrandMark,
          useSavedVoiceover: Boolean(stage4.ttsGeneratedAt),
          voiceoverProvider: stage4.ttsProvider,
        });
        onUpdateStage4(recordMasterRender(stage4, result), storyboard);
        setSavedArtifacts(await fetchTopicArtifacts(topic.topicCode));
        const narration = result.narration === 'saved-voiceover' ? 'saved voiceover'
          : result.narration === 'generated-voiceover' ? 'new provider narration' : 'local narration';
        const timing = result.narrationTiming && result.narrationTiming.speed > 1
          ? ` The ${result.narrationTiming.sourceSec.toFixed(1)} s voiceover was sped up ${Math.round((result.narrationTiming.speed - 1) * 100)}% to fit; listen for rushed delivery.`
          : '';
        setExportNote((result.report.passedAllHardChecks
          ? `Master passed all six file checks using ${narration}.`
          : `Master failed file QA. See the measured results below. Audio source is ${narration}.`) + timing);
      } else {
        const blob = await captureCleanMasterBlob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${stage4.manifest.asset_id}_master.webm`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        setExportNote(`Exported WebM (${(blob.size / (1024 * 1024)).toFixed(2)} MB).`);
      }
    } catch (err) {
      setExportNote(err instanceof Error ? err.message : 'Failed to export video master.');
    } finally {
      setIsExportingVideo(false);
    }
  };

  if (!scenes.length) {
    return (
      <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center">
        <h1 className="text-lg font-semibold text-white">Stage 3 Storyboard Required</h1>
        <p className="mt-2 text-sm text-slate-400">
          Compile and approve the storyboard in Stage 3 before rendering video assets and running the QA Gate for Topic #{topic.topicCode}.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-white/[0.08]">
        <div>
          <p className="text-xs font-mono text-[#00F5A0]">
            Stage 4 · AI Video Producer & Automated QA Gate
          </p>
          <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
            #{topic.topicCode} 9:16 Master Assembly
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Preview the 2.5D motion graphics master against TikTok, Reels, and Shorts safe zones, generate narration, check file QA, and export a master.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleDownloadManifest}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.08] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Manifest JSON
          </button>
          <button
            type="button"
            onClick={() => void handleExportMasterVideo(false)}
            disabled={isExportingVideo}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.08] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            Export WebM
          </button>
          <button
            type="button"
            onClick={() => void handleExportMasterVideo(true)}
            disabled={isExportingVideo || run?.stage3?.verificationStatus !== 'approved'}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {isExportingVideo ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Film className="w-3.5 h-3.5" />
            )}
            {isExportingVideo ? 'Export in progress' : 'Master MP4 (FFmpeg)'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-[#FF4D6D]/10 border border-[#FF4D6D]/30 text-sm text-[#FF99AB] flex items-start gap-3"
        >
          <AlertTriangle className="w-4 h-4 text-[#FF4D6D] shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-white">Voiceover synthesis failed</p>
            <p className="text-xs mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {exportNote && (
        <div className="px-4 py-3 rounded-xl bg-[#141923] border border-[#00F5A0]/30 text-xs font-mono text-[#00F5A0]">
          {exportNote}
          {exportProgressPct > 0 && isExportingVideo && <span> {exportProgressPct}%</span>}
        </div>
      )}

      {/* Main Two-Column Workstation: Left 9:16 Live Preview, Right Audio/Voice + Automated QA Gate */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: 9:16 Motion Graphics Monitor */}
        <section
          aria-label="9:16 vertical video preview monitor"
          className="xl:col-span-5 bg-[#141923] border border-white/[0.08] rounded-xl p-5 flex flex-col items-center gap-4"
        >
          {/* Platform Overlay Template Switcher */}
          <div
            role="group"
            aria-label="Platform safe-zone overlay template"
            className="w-full flex flex-wrap items-center justify-center gap-1 p-1 bg-[#0E1117] border border-white/[0.08] rounded-lg"
          >
            {OVERLAY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setOverlay(opt.id)}
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  overlay === opt.id
                    ? 'bg-[#222B3D] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* 9:16 Canvas Viewport */}
          <div className="relative rounded-2xl overflow-hidden border border-white/[0.12] bg-[#0E1117] shadow-2xl">
            <canvas
              ref={previewCanvasRef}
              data-testid="video-preview-canvas"
              width={540}
              height={960}
              className="w-[270px] h-[480px] sm:w-[300px] sm:h-[533px] block"
            />
          </div>

          {/* Transport Controls */}
          <div className="w-full space-y-2.5">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-400">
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
              className="w-full accent-[#00F5A0] cursor-pointer"
            />
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlayback}
                  aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={handleRestart}
                  aria-label="Restart preview"
                  className="p-2 text-slate-300 bg-[#1B2231] hover:bg-[#242D40] rounded-lg cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setEnableMusicBed((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-slate-300 bg-[#1B2231] hover:bg-[#242D40] rounded-lg cursor-pointer"
              >
                {enableMusicBed ? <Volume2 className="w-3.5 h-3.5 text-[#00F5A0]" /> : <VolumeX className="w-3.5 h-3.5 text-slate-500" />}
                {enableMusicBed ? '112 BPM Bed On' : 'Bed Muted'}
              </button>
            </div>
          </div>
        </section>

        {/* Right: 4A Audio/Voice + Automated QA Gate + 4C Manifest */}
        <div className="xl:col-span-7 space-y-6">
          {/* 4A. Audio & Voice Direction + Gemini TTS */}
          <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">4A. Voiceover & Claim-Free Audio</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {voiceProvider ? PROVIDERS[voiceProvider].label : 'Configured voice provider'} · Target {stage4.audioDirection.targetLufs} LUFS
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  {captionProvider && captionProvider !== 'studio'
                    ? `MP4 captions use ${PROVIDERS[captionProvider].label} transcription. The preview uses storyboard timing.`
                    : 'Captions use storyboard timing.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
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
                  className="px-2.5 py-2 text-xs bg-[#0E1117] border border-white/[0.1] rounded-lg text-slate-200 focus:outline-none focus:border-[#00F5A0]"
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
                  onClick={() => onGenerateVoiceover(stage4.audioDirection.voiceName)}
                  disabled={isGeneratingTts}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1F293B] hover:bg-[#2A374F] border border-white/10 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {isGeneratingTts ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 text-[#00F5A0]" />
                  )}
                  {voiceoverSrc ? 'Regenerate voiceover' : 'Generate voiceover'}
                </button>
              </div>
            </div>

            {voiceoverSrc && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-lg bg-[#0E1117] border border-white/[0.08]">
                {stage4.ttsProvider && <span className="text-xs text-slate-400">{PROVIDERS[stage4.ttsProvider].label}</span>}
                <audio
                  controls
                  src={voiceoverSrc}
                  className="h-9 flex-1"
                />
                <button
                  type="button"
                  onClick={handleDownloadWav}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2231] hover:bg-[#242D40] rounded-md whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  WAV
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-white/[0.06] text-xs">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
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
                  className="accent-[#00F5A0]"
                />
                Include Mustangmation corner emblem (own brand logo permitted)
              </label>

              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stage4.youtubeUnlistedVerified}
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
                  className="accent-[#00F5A0]"
                />
                YouTube unlisted upload verified (0 copyright claims)
              </label>
            </div>
          </section>

          {/* Automated QA Gate (Checklist Section 6: Fail = Regenerate) */}
          {qaResult && (
            <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Automated QA Gate (Fail = Regenerate)
                  </h2>
                  <p className="text-xs font-mono tabular-nums mt-0.5">
                    <span className={qaResult.readyToPublish ? 'text-[#00F5A0]' : 'text-[#FF4D6D]'}>
                      {qaResult.readyToPublish
                        ? `PASS · ${qaResult.passedCount}/${qaResult.checks.length} checks verified`
                        : `BLOCKED · ${qaResult.hardFailedCount} hard check(s) failed`}
                    </span>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {!qaResult.readyToPublish && (
                    <button
                      type="button"
                      onClick={onRegenerateFailedRun}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#FF4D6D] hover:bg-[#F0385B] rounded-lg transition-colors cursor-pointer"
                    >
                      Auto-Regenerate Failed Run
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onProceedToStage5}
                    disabled={!canRecordPublication(run, banList)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                  >
                    Proceed to Stage 5 Publish
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="divide-y divide-white/[0.06] border-t border-white/[0.08]">
                {qaResult.checks.map((check) => (
                  <div
                    key={check.id}
                    className="py-2.5 flex items-start justify-between gap-4 text-xs"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {check.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-[#00F5A0] shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-[#FF4D6D] shrink-0 mt-0.5" />
                      )}
                      <div>
                        <p className="font-medium text-slate-100">{check.label}</p>
                        <p className="text-slate-400 mt-0.5">{check.requirement}</p>
                      </div>
                    </div>
                    <span
                      className={`font-mono tabular-nums text-[11px] whitespace-nowrap shrink-0 ${
                        check.passed ? 'text-[#00F5A0]' : 'text-[#FF4D6D]'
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
          <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">4C. Finalized Output Manifest</h2>
            <pre className="p-4 rounded-lg bg-[#0E1117] border border-white/[0.06] text-[12px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
              {JSON.stringify(stage4.manifest, null, 2)}
            </pre>

            {binaryReport && (
              <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
                <p className="text-xs font-semibold text-white">
                  FFprobe Binary QA Audit ({binaryReport.filename})
                </p>
                {stage4.masterRender?.captionProvider && (
                  <p className="text-xs text-slate-400">
                    Captions · {PROVIDERS[stage4.masterRender.captionProvider].label}
                    {stage4.masterRender.voiceoverProvider && ` · Voiceover · ${PROVIDERS[stage4.masterRender.voiceoverProvider].label}`}
                  </p>
                )}
                <div className="divide-y divide-white/[0.06]">
                  {binaryReport.qaChecks.map((chk) => (
                    <div key={chk.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <span className="text-slate-300">{chk.label}</span>
                      <span
                        className={`font-mono tabular-nums ${
                          chk.passed ? 'text-[#00F5A0]' : 'text-[#FF4D6D]'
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
              <details className="pt-3 border-t border-white/10">
                <summary className="cursor-pointer text-sm font-medium text-slate-200">Play rendered MP4</summary>
                <video
                  className="mx-auto mt-3 max-h-[560px] max-w-full rounded-lg"
                  controls playsInline preload="none"
                  src={stage4.masterRender.downloadUrl}
                />
              </details>
            )}

            {savedArtifacts.length > 0 && (
              <div className="pt-3 border-t border-white/[0.08] space-y-2">
                <p className="text-xs font-semibold text-white">Saved Disk Renders</p>
                <ul className="divide-y divide-white/[0.06]">
                  {savedArtifacts.map((art) => (
                    <li
                      key={art.filename}
                      className="py-2 flex items-center justify-between gap-3 text-xs font-mono"
                    >
                      <span className="text-slate-300 truncate">{art.filename}</span>
                      <a
                        href={art.downloadUrl}
                        download={art.filename}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1B2231] hover:bg-[#242D40] text-[#00F5A0] whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3 h-3" />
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
