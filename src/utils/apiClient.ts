import { studioRequest } from './studioRequest';
import { apiErrorFromResponse } from './apiError';
import type {
  AdminSettings,
  LlmProviderId,
  ProviderModelCheck,
  PublishPlatformId,
  PublishingAccountConfig,
  ServiceCheckId,
  ServiceConnectivityResult,
} from '../types/admin';
import type {
  CriticFlag,
  FeedbackLoopAction,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  PublishReceipt,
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
    throw apiErrorFromResponse(res.status, body, res.headers.get('X-Correlation-Id'), 'The server workspace is unavailable.');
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
    throw apiErrorFromResponse(res.status, body, res.headers.get('X-Correlation-Id'), 'The server could not save the workspace.');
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

export async function fetchAllTopicArtifacts(): Promise<Record<string, RenderArtifactInfo[]>> {
  try {
    const res = await fetch('/api/media/artifacts', { cache: 'no-store' });
    if (!res.ok) return {};
    const data = (await res.json()) as { artifactsByTopic?: Record<string, RenderArtifactInfo[]> };
    return data.artifactsByTopic ?? {};
  } catch {
    return {};
  }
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

export function deleteTopicArtifactsOnServer(topicCode: string): Promise<{
  ok: boolean;
  topicCode: string;
  removedFiles: number;
}> {
  return studioRequest<{ ok: boolean; topicCode: string; removedFiles: number }>(
    `/api/media/artifacts/${encodeURIComponent(topicCode)}`,
    'DELETE',
  );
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

export function uploadExternalVideo(params: {
  file: File;
  topicCode: string;
  format: VideoFormat | 'auto';
  normalize: boolean;
  sourceTool?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<{ masterRender: MasterRenderResult; detectedFormat: VideoFormat }> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({
      topicCode: params.topicCode,
      filename: params.file.name,
      format: params.format,
      normalize: params.normalize ? 'true' : 'false',
    });
    if (params.sourceTool?.trim()) {
      query.set('sourceTool', params.sourceTool.trim());
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/media/upload?${query.toString()}`, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Studio-Request', '1');
    xhr.setRequestHeader('Content-Type', params.file.type || 'application/octet-stream');

    const handleAbort = () => xhr.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        reject(new Error('Upload cancelled.'));
        return;
      }
      params.signal.addEventListener('abort', handleAbort, { once: true });
    }

    const cleanup = () => {
      params.signal?.removeEventListener('abort', handleAbort);
    };

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        params.onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      cleanup();
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Non-JSON response
      }
      if (xhr.status >= 200 && xhr.status < 300 && body && typeof body === 'object' && 'masterRender' in body) {
        resolve(body as { masterRender: MasterRenderResult; detectedFormat: VideoFormat });
        return;
      }
      reject(apiErrorFromResponse(xhr.status, body, xhr.getResponseHeader('X-Correlation-Id'), `Upload failed (HTTP ${xhr.status}).`));
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Could not reach the studio server while uploading this video.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new Error('Upload cancelled.'));
    };

    xhr.send(params.file);
  });
}

export function fetchAdminSettings(): Promise<AdminSettings> {
  return studioRequest<AdminSettings>('/api/admin/settings');
}

export function savePublishingConfig(publishing: Partial<PublishingAccountConfig>): Promise<AdminSettings> {
  return studioRequest<AdminSettings>('/api/admin/publishing', 'PUT', publishing);
}

export function saveProviderModel(provider: LlmProviderId, model: string): Promise<AdminSettings> {
  return studioRequest<AdminSettings>(`/api/admin/providers/${encodeURIComponent(provider)}/model`, 'PUT', { model });
}

export function fetchProviderModels(provider: LlmProviderId): Promise<{ models: string[] }> {
  return studioRequest<{ models: string[] }>(`/api/admin/providers/${encodeURIComponent(provider)}/models`);
}

export function checkProviderModelApi(provider: LlmProviderId, model: string): Promise<ProviderModelCheck> {
  return studioRequest<ProviderModelCheck>(`/api/admin/providers/${encodeURIComponent(provider)}/check`, 'POST', { model });
}

export function saveClaudeCliModel(model: string): Promise<AdminSettings> {
  return studioRequest<AdminSettings>('/api/admin/claude-cli/model', 'PUT', { model });
}

export function checkClaudeCliModelApi(model: string): Promise<ProviderModelCheck> {
  return studioRequest<ProviderModelCheck>('/api/admin/claude-cli/check', 'POST', { model });
}

export function checkServiceConnectivity(service: ServiceCheckId): Promise<ServiceConnectivityResult> {
  return studioRequest<ServiceConnectivityResult>(`/api/admin/connectivity/${encodeURIComponent(service)}`, 'POST', {});
}

export function checkServicesConnectivity(
  services?: ServiceCheckId[],
): Promise<{ results: ServiceConnectivityResult[] }> {
  return studioRequest<{ results: ServiceConnectivityResult[] }>('/api/admin/connectivity', 'POST', {
    ...(services ? { services } : {}),
  });
}

export interface PublishRequestPayload {
  topicCode: string;
  filename: string;
  package: PublishingPackage;
  durationSec?: number;
  mode?: 'default' | 'draft' | 'unlisted' | 'publish';
  platforms?: PublishPlatformId[];
}

export interface PublishAllResultItem {
  platformId: PublishPlatformId;
  ok: boolean;
  receipt?: PublishReceipt;
  error?: string;
  correlationId?: string;
}

export function publishToPlatform(
  platformId: PublishPlatformId,
  payload: PublishRequestPayload,
): Promise<{ receipt: PublishReceipt }> {
  return postJson<{ receipt: PublishReceipt }>(`/api/publish/${encodeURIComponent(platformId)}`, payload);
}

export function publishToAllPlatforms(
  payload: PublishRequestPayload,
): Promise<{ results: PublishAllResultItem[] }> {
  return postJson<{ results: PublishAllResultItem[] }>('/api/publish/all', payload);
}
