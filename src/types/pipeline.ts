import type { CaptionWord, MasterRenderResult } from './media';
import type { VisualStyleSnapshot } from './visualStyle';

export type PipelineStage = 'home' | 1 | 2 | 3 | 4 | 5 | 'calendar' | 'catalogue' | 'analytics' | 'playbook';

export type TopicStatus = 'queued' | 'scripting' | 'storyboard' | 'producing' | 'published';

export type VideoFormat = 'crosspost-65s' | 'rapid-30s';

export type SceneVisualTemplate =
  | 'reveal-card'
  | 'stacked-comparison'
  | 'four-parts'
  | 'calendar-highlight'
  | 'replay-loop'
  | 'growth-curve'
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

/** D-02: a citation is a grounding result or editor input, never model free text (D-01). */
export interface ResearchCitation {
  url: string; // http(s) only, <= 2048 chars
  title: string; // publisher or page title, 1..200 chars
  date: string; // ISO calendar date YYYY-MM-DD
  dateKind: 'published' | 'accessed';
  origin: 'grounding' | 'editor';
  addedByLabel?: string; // display name of the editor who added it, <= 120 chars
  resolvedFrom?: string; // the grounding redirect URL this was resolved from, <= 2048 chars
}

export interface GroundingSource {
  url: string;
  title: string;
}

export interface ResearchGrounding {
  status: 'grounded' | 'no_sources' | 'not_available';
  provider: string; // e.g. 'gemini', 'claude-cli', 'openai'
  queriedAt: string; // ISO timestamp
  /** Deduplicated pool an editor can attach from (never auto-attached beyond the mapped ones). */
  sources: GroundingSource[];
}

export interface ResearchStat {
  value: string;
  label: string;
  citations?: ResearchCitation[];
}

export type ClaimLocationKind = 'stat' | 'script' | 'beat' | 'scene' | 'label' | 'package';

/**
 * Ref grammar: stat `stat:<index>`; script `payoff` | `sendTrigger` | `bullet:<index>` | `pearl:<index>`;
 * beat `beat:<beatId>:voiceover` | `beat:<beatId>:headline`; scene `scene:<sceneNumber>:voiceover` |
 * `scene:<sceneNumber>:kineticText`; label `scene:<sceneNumber>:labels`; package `tiktok.caption` |
 * `tiktok.pinnedComment` | `youtubeShorts.title` | `youtubeShorts.description` | `instagramReels.caption` |
 * `facebookReels.caption`.
 */
export interface ClaimLocation {
  kind: ClaimLocationKind;
  ref: string;
}

export type ClaimFlagSource = 'lint' | 'critic' | 'package';

export interface ClaimFlag {
  key: string;
  source: ClaimFlagSource;
  location: ClaimLocation;
  quote: string;
  issue: string;
  suggestion?: string;
}

export interface ClaimAcknowledgement {
  reason: string;
  quote: string;
  locationLabel: string;
  byUserId: string;
  byLabel: string;
  at: string;
}

export type CaptionTimingSource = 'flite' | 'provider' | 'estimated' | 'editor';

export interface CaptionTimings {
  /** sha256 hex of what the timings were aligned to (narration, voiceover take, scene timing). */
  basis: string;
  baselineSource: 'flite' | 'provider' | 'estimated';
  provider?: 'deepgram' | 'elevenlabs';
  /** Stored only when baselineSource is 'provider' (not recomputable for free). */
  baseline?: CaptionWord[];
  /** basis = the baseline basis the edits were made against. */
  edited?: { basis: string; words: CaptionWord[]; by: string; at: string };
}

export interface CaptionTimingsView {
  topicId: number;
  basis: string;
  available: boolean;
  /** provider_pending: captions routed to Deepgram/ElevenLabs and no render has produced their words yet. */
  unavailableReason: 'no_storyboard' | 'no_narration' | 'provider_pending' | null;
  /** Source of `words`; 'editor' when edits are current. */
  source: CaptionTimingSource;
  baselineSource: 'flite' | 'provider' | 'estimated';
  provider: 'deepgram' | 'elevenlabs' | null;
  words: CaptionWord[];
  baseline: CaptionWord[];
  /** Upper bound for start/end validation. */
  durationSec: number;
}

export type CaptionTimingsSaveRequest =
  | { basis: string; words: { start: number; end: number }[] }
  | { basis: string; reset: true };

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
  grounding?: ResearchGrounding;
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
  motionDirection?: string;
  motionVersion?: number;
  comicEffect?: string;
  pictorial?: boolean;
  panel?: { id: string; model: string; elapsedMs: number };
  locked?: boolean;
  camera?: 'push' | 'pull' | 'still';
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
  /** Critic claim flags, kept apart from criticFlags so storyboard approval never resolves them. */
  claimFlags?: ClaimFlag[];
  /** Who appears in the video; repeated in every clip prompt so characters look the same in each scene. */
  characters?: string;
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
  claim_free_audio: boolean;
  youtube_unlisted_verified: boolean;
  compliance_check: string;
}

export const PICTURE_KINDS = ['illustrated', 'presenter', 'drawn'] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];

export interface PresenterImage {
  versionId: number;
  filename: string;
  sha256: string;
  width: number;
  height: number;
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
  /** The editor chose to go without a separate voiceover take: the video or the render supplies the audio. */
  voiceoverSkipped?: boolean;
  /** `studio` renders the drawn graphics even though generated video exists. Absent or `clips` = use the generated video. */
  visualSource?: 'clips' | 'studio';
  /** Of the generated video, join the scene clips even though a video of the whole storyboard exists. */
  useSceneClips?: boolean;
  /** The editor accepted this film with this voiceover take although the two are out of sync. Another film or take needs its own. */
  videoSyncAccepted?: { videoVersionId: number; voiceoverVersionId: number };
  /**
   * The picture the editor chose for this video: a generated film, a talking presenter, or the drawn graphics. It decides
   * what a master shows; `visualSource` is read only for runs without it.
   */
  pictureKind?: PictureKind;
  /** The image a presenter video is made from; the bytes are the `presenter_image` version of the same id. */
  presenterImage?: PresenterImage;
  /** Style the video is generated in; absent = the account's default. The storyboard and its clips share this direction. */
  videoStyle?: VisualStyleSnapshot;
  youtubeUnlistedVerified: boolean;
  exportedVideoUrl?: string;
  masterRender?: MasterRenderResult;
  captionTimings?: CaptionTimings;
  manifest: OutputManifest;
}

export type TelemetryMetric = 'views48h' | 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct' | 'saves' | 'shares' | 'likes';

/** `null` means the platform does not report the metric (or not yet); it is never a stand-in for 0. */
export interface PlatformTelemetryRow {
  platform: 'TikTok' | 'IG Reels' | 'YT Shorts' | 'FB Reels';
  views48h: number;
  holdRate3sPct: number | null;
  passRate5sPct: number | null;
  avgViewedPct: number | null;
  saves: number | null;
  shares: number | null;
  likes: number;
  topCommentTheme: string;
  simulated?: boolean;
  /** Metrics typed in by a person; automatic collection never overwrites them. */
  manualFields?: TelemetryMetric[];
  /** Publish receipt the collected figures belong to. */
  sourceReceiptId?: string;
  countsCollectedAt?: string;
  retentionCollectedAt?: string;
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
  /** Zernio's own post id, used to read the post's analytics. */
  zernioPostId?: string;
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
  claimFlags?: ClaimFlag[];
}

export interface ProductionRun {
  topicId: number;
  format: VideoFormat;
  updatedAt: string;
  origin?: 'pipeline' | 'external';
  externalSourceTool?: string;
  externalNotes?: string;
  /** Video style chosen for this run (selected in Stage 2D); absent = the account's default. */
  videoStyle?: VisualStyleSnapshot;
  stage2?: Stage2ScriptOutput;
  stage3?: Stage3StoryboardOutput;
  stage4?: Stage4ProducerOutput;
  stage5?: Stage5PublishOutput;
  /** Server-owned; keyed by claim flag key. */
  claimAcknowledgements?: Record<string, ClaimAcknowledgement>;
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
