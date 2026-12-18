import type { MasterRenderResult } from './media';

export type PipelineStage = 1 | 2 | 3 | 4 | 5 | 'catalogue' | 'playbook';

export type TopicStatus = 'queued' | 'scripting' | 'storyboard' | 'producing' | 'published';

export type VideoFormat = 'crosspost-65s' | 'rapid-30s';

export type SceneVisualTemplate =
  | 'checkout-vault'
  | 'stacked-fee-comparison'
  | 'price-tag-slice'
  | 'calendar-late-fee'
  | 'checkout-loop'
  | 'compound-curve'
  | 'split-comparison'
  | 'metric-callout';

export interface ContentPillar {
  id: number;
  code: string;
  name: string;
  topicRange: string;
  weight: number; // 1.0 baseline, bumped by Stage 5 telemetry
  archived?: boolean;
  archivedAt?: string;
}

export interface TopicItem {
  id: number;
  topicCode: string; // e.g. "013"
  pillarId: number;
  title: string;
  learningPearl: string;
  status: TopicStatus;
  priority: number; // Lower number = higher in queue (1 = Next Up)
  isSampleRun?: boolean;
  bumpedReason?: string;
  archived?: boolean;
  archivedAt?: string;
}

export interface ResearchStat {
  value: string;
  label: string;
}

export interface HookVariant {
  id: 'a' | 'b' | 'c';
  label: string;
  mechanic: string;
  line: string;
  visualCue: string;
}

export interface ScriptBeat {
  id: string;
  startSec: number;
  endSec: number;
  beatLabel: string;
  voiceover: string;
  onScreenHeadline?: string;
  isProofShot?: boolean;
  opensLoop?: boolean;
  closesLoop?: boolean;
}

export interface Stage2ScriptOutput {
  format: VideoFormat;
  generatedAt: string;
  topicKeyword: string;
  payoffStatement: string;
  sendTriggerLine: string;
  selectedHookId: 'a' | 'b' | 'c';
  hookVariants: HookVariant[];
  researchStats: ResearchStat[];
  researchBullets: string[];
  learningPearls: {
    kind: string;
    text: string;
  }[];
  beats: ScriptBeat[];
  targetWpm: number;
}

/** Text slots a visual template can draw. Slot meaning is defined per template in src/data/visualTemplates.ts. */
export type GraphicLabelSlot = 'label' | 'value' | 'note' | 'compareLabel' | 'compareValue' | 'compareNote' | 'unit' | 'footer';
export type SceneGraphicLabels = Partial<Record<GraphicLabelSlot, string>>;

export interface StoryboardScene {
  sceneNumber: number;
  startSec: number;
  endSec: number;
  voiceover: string;
  visualAction: string;
  kineticText: string;
  audioSfx: string;
  visualTemplate: SceneVisualTemplate;
  hasFace: boolean;
  highlightWords: string[];
  assetPrompt: string;
  /** Topic-specific on-screen text for the chosen template. Scenes without required slots render as metric-callout. */
  graphicLabels?: SceneGraphicLabels;
  revisionNote?: string;
}

export interface CriticFlag {
  id: string;
  category: 'Pacing & Clutter' | 'Global Neutrality' | 'Safe Zone' | 'Negative Prompt' | 'Retention Rule';
  sceneNumber: number;
  issue: string;
  refinement: string;
  resolved: boolean;
}

export interface Stage3StoryboardOutput {
  generatedAt: string;
  verificationStatus: 'draft' | 'revision_requested' | 'approved';
  scenes: StoryboardScene[];
  criticFlags: CriticFlag[];
}

export interface AudioDirection {
  voicePersona: string;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  musicBedDescription: string;
  musicBpm: number;
  duckingDb: number;
  targetLufs: number;
  captionStyle: string;
  captionYBand: string;
  includeBrandMark: boolean;
}

export interface QAGateCheck {
  id: string;
  label: string;
  requirement: string;
  measured: string;
  passed: boolean;
  severity: 'hard' | 'test';
}

export interface OutputManifest {
  asset_id: string;
  file_path: string;
  duration_sec: number;
  resolution: '1080x1920';
  fps: number;
  bitrate_mbps: number;
  audio_loudness_lufs: number;
  subtitles_burned: boolean;
  loop_seamless: boolean;
  claim_free_audio: boolean;
  youtube_unlisted_verified: boolean;
  compliance_check: string;
}

export interface Stage4ProducerOutput {
  audioDirection: AudioDirection;
  ttsAudioBase64?: string;
  ttsMimeType?: string;
  ttsGeneratedAt?: string;
  ttsProvider?: 'studio' | 'gemini' | 'elevenlabs';
  /** Set by the voiceover job; the WAV file is `renders/topic_<code>/<ttsFilename>`. */
  ttsFilename?: string;
  /** Id of the artifact_versions row for the voiceover. */
  ttsVersionId?: number;
  /** Fingerprint of the narration and voice settings the voiceover was made from. */
  ttsFingerprint?: string;
  youtubeUnlistedVerified: boolean;
  exportedVideoUrl?: string;
  masterRender?: MasterRenderResult;
  manifest: OutputManifest;
}

export interface PlatformTelemetryRow {
  platform: 'TikTok' | 'IG Reels' | 'YT Shorts' | 'FB Reels';
  views48h: number;
  holdRate3sPct: number;
  passRate5sPct: number;
  avgViewedPct: number;
  saves: number | null;
  shares: number;
  likes: number;
  topCommentTheme: string;
  simulated?: boolean;
}

export interface FeedbackLoopAction {
  id: string;
  title: string;
  signalAndResponse: string;
  routedTo: 'Stage 1' | 'Stage 2' | 'Stage 3';
  applied: boolean;
  bumpTopicIds?: number[];
  newVisualTemplate?: {
    id: string;
    name: string;
    description: string;
  };
  newHookFormula?: {
    id: string;
    formula: string;
    bestPillars: string;
  };
}

export interface PublishingPackage {
  tiktok: {
    caption: string;
    pinnedComment: string;
  };
  youtubeShorts: {
    title: string;
    description: string;
    relatedVideoLink: string;
  };
  instagramReels: {
    caption: string;
    coverFrameSpec: string;
  };
  facebookReels: {
    caption: string;
    fastTrackSlotDay: number;
  };
}

export interface PublishReceipt {
  id: string;
  platform: 'YouTube Shorts' | 'TikTok' | 'Instagram Reels' | 'Facebook Reels';
  platformId: 'youtube' | 'tiktok' | 'instagram' | 'facebook';
  externalPostId: string;
  status: 'unlisted_checking' | 'private' | 'draft' | 'published' | 'failed';
  url?: string;
  message?: string;
  publishedAt: string;
}

export interface Stage5PublishOutput {
  generatedAt: string;
  publishedAt?: string;
  package: PublishingPackage;
  telemetry: PlatformTelemetryRow[];
  feedbackActions: FeedbackLoopAction[];
  receipts?: PublishReceipt[];
}

export interface ProductionRun {
  topicId: number;
  format: VideoFormat;
  updatedAt: string;
  origin?: 'pipeline' | 'external';
  externalSourceTool?: string;
  externalNotes?: string;
  stage2?: Stage2ScriptOutput;
  stage3?: Stage3StoryboardOutput;
  stage4?: Stage4ProducerOutput;
  stage5?: Stage5PublishOutput;
}

export interface LearnedHookFormula {
  id: string;
  formula: string;
  bestPillars: string;
  sourceTopicId: number;
  winMetric: string;
}

export interface LearnedVisualTemplate {
  id: string;
  name: string;
  description: string;
  sourceTopicId: number;
}

export interface ABHypothesis {
  id: string;
  tag: string;
  hypothesis: string;
  metric: string;
  status: 'testing' | 'validated' | 'rejected' | 'queued';
  notes: string;
}

export interface MonetizationProfile {
  tiktokFollowers: number;
  tiktokViews30d: number;
  tiktokPersonalAccount: boolean;
  youtubeShortsViews90d: number;
  youtubeTermsAccepted: boolean;
  igAccountStatusChecked: string;
  fbReelsPosted30d: number;
  fbDistinctDays30d: number;
}

export interface PipelineWorkspaceState {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  activeTopicId: number;
  activeStage: PipelineStage;
  learnedHooks: LearnedHookFormula[];
  learnedTemplates: LearnedVisualTemplate[];
  banList: string[];
  abHypotheses: ABHypothesis[];
  monetization: MonetizationProfile;
}
