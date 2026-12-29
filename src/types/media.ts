import type { TimingSource } from '../utils/narrationTimeline';
export type QaCheckStatus = 'pass' | 'fail' | 'not_measured' | 'not_assessed';
export const MEASURED_QA_SCHEMA = 'measured-1';

export interface QaCheck {
  id: string;
  label: string;
  passed: boolean;
  measured: string;
  requirement: string;
  group?: 'format' | 'measured';
  status?: QaCheckStatus;
  detail?: string;
  secondary?: string;
}

export interface CreativeMaster {
  disclosure?: string;
  id: string;
  revision: number;
  duration: number;
}

export interface MediaProbeReport {
  /** Measured against the approved ad length on the server. */
  campaign?: CreativeMaster;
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
  qaChecks: QaCheck[];
  /** Present on reports produced by the measured QA engine. Reports without it fail closed for publishing. */
  qaSchema?: typeof MEASURED_QA_SCHEMA;
  passedAllHardChecks: boolean;
}

export interface MasterRenderResult {
  filename: string;
  downloadUrl: string;
  report: MediaProbeReport;
  narration: 'saved-voiceover' | 'local-synthesis' | 'generated-voiceover' | 'generated-clips' | 'external-upload';
  source?: 'studio-render' | 'external-upload' | 'browser-transcode';
  originalFilename?: string;
  externalSourceTool?: string;
  uploadedAt?: string;
  captionProvider?: 'studio' | 'deepgram' | 'elevenlabs';
  /** What timed the captions and cuts, when the voiceover take did. */
  timingSource?: TimingSource;
  voiceoverProvider?: 'studio' | 'gemini' | 'elevenlabs';
  /** Present when a saved or generated voiceover was used. speed above 1 means it was sped up to fit; below 1, slowed down. */
  narrationTiming?: { sourceSec: number; speed: number; leadTrimSec?: number };
  /** Things the editor should check by ear or eye in a master made from generated clips. */
  clipNotes?: string[];
}

export interface RequalifyResult {
  report: MediaProbeReport;
  versionId: number | null;
}

export interface CaptionWord { text: string; start: number; end: number; }

export interface SceneClip {
  sceneNumber: number;
  provider: 'omni' | 'runway' | 'veo';
  status: 'pending' | 'ready' | 'failed';
  downloadUrl?: string;
}
