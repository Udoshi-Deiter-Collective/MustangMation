import { studioRequest } from './studioRequest';
import type {
  CriticFlag,
  FeedbackLoopAction,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  PublishingPackage,
  Stage2ScriptOutput,
  Stage3StoryboardOutput,
  StoryboardScene,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';

import type { MasterRenderResult, MediaProbeReport } from '../types/media';
export type { MediaProbeReport } from '../types/media';

export interface RenderArtifactInfo {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return studioRequest<T>(url, 'POST', body);
}

export async function fetchWorkspaceFromServer() {
  // Network and timeout failures carry browser-specific messages; keep the notice consistent.
  const res = await fetch('/api/workspace', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    .catch(() => { throw new Error('The server workspace is unavailable.'); });
  const revision = res.headers.get('ETag');
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const detail = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : '';
    throw new Error(detail || 'The server workspace is unavailable.');
  }
  if (!revision) throw new Error('The server workspace is unavailable.');
  const workspace: PipelineWorkspaceState = await res.json();
  if (!workspace.topics?.length) throw new Error('The server returned an empty workspace.');
  return { workspace, revision };
}

export async function saveWorkspaceToServer(workspace: PipelineWorkspaceState, revision: string) {
  const res = await fetch('/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': revision, 'X-Studio-Request': '1' },
    body: JSON.stringify(workspace),
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new Error('The server could not be reached.'); });
  if (res.status === 412) return { conflict: true as const };
  const newRevision = res.headers.get('ETag');
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const detail = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : '';
    throw new Error(detail || 'The server could not save the workspace.');
  }
  if (!newRevision) throw new Error('The server could not save the workspace.');
  return { conflict: false as const, revision: newRevision };
}

export function generateStage2Script(params: {
  topic: TopicItem;
  pillarName: string;
  format: VideoFormat;
  learnedHooks: { formula: string }[];
  banList: string[];
}) {
  return postJson<Stage2ScriptOutput>('/api/pipeline/script', params);
}

export function generateStage3Storyboard(params: {
  topic: TopicItem;
  script: Stage2ScriptOutput;
  learnedTemplates: { name: string; description: string }[];
}) {
  return postJson<Stage3StoryboardOutput>('/api/pipeline/storyboard', params);
}

export function runStage3CriticGate(params: {
  topic: TopicItem;
  scenes: StoryboardScene[];
  format: VideoFormat;
  banList: string[];
}) {
  return postJson<{
    criticFlags: CriticFlag[];
    refinedScenes: StoryboardScene[];
  }>('/api/pipeline/critic', params);
}

export function generateStage4Voiceover(params: {
  text: string;
  voice: string;
  style?: string;
  topicCode?: string;
}) {
  return postJson<{
    audioBase64: string;
    mimeType: string;
    generatedAt: string;
    savedFilename?: string;
    provider: 'studio' | 'gemini' | 'elevenlabs';
  }>('/api/pipeline/tts', params);
}

export function transcodeServerMp4Master(params: {
  topicCode: string;
  videoBase64: string;
  audioWavBase64?: string;
  format: VideoFormat;
}) {
  return postJson<{
    filename: string;
    downloadUrl: string;
    report: MediaProbeReport;
  }>('/api/media/transcode', params);
}

export async function fetchTopicArtifacts(topicCode: string): Promise<RenderArtifactInfo[]> {
  try {
    const res = await fetch(`/api/media/artifacts/${encodeURIComponent(topicCode)}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { artifacts?: RenderArtifactInfo[] };
    return data.artifacts ?? [];
  } catch {
    return [];
  }
}

export function generateStage5PublishPackage(params: {
  topic: TopicItem;
  pillarName: string;
  script: Stage2ScriptOutput;
}) {
  return postJson<{
    generatedAt: string;
    package: PublishingPackage;
  }>('/api/pipeline/publish-package', params);
}

export function generateStage5Feedback(params: {
  topic: TopicItem;
  telemetry: PlatformTelemetryRow[];
  candidateTopics: { id: number; title: string; learningPearl: string }[];
}) {
  return postJson<{
    feedbackActions: FeedbackLoopAction[];
  }>('/api/pipeline/feedback', params);
}

export function renderHeadlessMaster(params: {
  topicCode: string;
  title: string;
  format: VideoFormat;
  storyboard: Stage3StoryboardOutput;
  includeBrandMark: boolean;
  useSavedVoiceover: boolean;
  voiceoverProvider?: MasterRenderResult['voiceoverProvider'];
}) {
  return postJson<MasterRenderResult>('/api/media/render-headless', params);
}
