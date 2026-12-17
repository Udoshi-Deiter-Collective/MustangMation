export interface MediaProbeReport {
  filename: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  videoBitrateMbps: number;
  maxSilenceSec: number;
  qaChecks: {
    id: string;
    label: string;
    passed: boolean;
    measured: string;
    requirement: string;
  }[];
  passedAllHardChecks: boolean;
}

export interface MasterRenderResult {
  filename: string;
  downloadUrl: string;
  report: MediaProbeReport;
  narration: 'saved-voiceover' | 'local-synthesis' | 'generated-voiceover' | 'external-upload';
  source?: 'studio-render' | 'external-upload';
  originalFilename?: string;
  externalSourceTool?: string;
  uploadedAt?: string;
  captionProvider?: 'studio' | 'deepgram' | 'elevenlabs';
  voiceoverProvider?: 'studio' | 'gemini' | 'elevenlabs';
  /** Present when a saved or generated voiceover was used. speed > 1 means it was sped up to fit. */
  narrationTiming?: { sourceSec: number; speed: number };
}

export interface CaptionWord { text: string; start: number; end: number; }

export interface SceneClip {
  sceneNumber: number;
  provider: 'runway' | 'veo';
  status: 'pending' | 'ready' | 'failed';
  downloadUrl?: string;
}
