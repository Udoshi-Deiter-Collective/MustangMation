import { notifySessionEvents, studioRequest, studioUserHeaders, newIdempotencyKey } from './studioRequest';
import { IDEMPOTENCY_HEADER } from '../types/storage';
import type {
  BatchResponse, ChangeFeed, IdReservation, ImportResponse, ItemWrite, ViewState, WorkspaceSnapshot,
} from '../types/storage';

export { newIdempotencyKey };

export interface IdempotencyOptions {
  idempotencyKey?: string;
}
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
  ClaimFlag,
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
import type {
  CommitTopicImportRequest,
  CommitTopicImportResponse,
  TopicParseProgressEvent,
  TopicParseResult,
  TopicParseStreamEvent,
  TopicTemplateFormat,
} from '../types/topicImport';
export type { MediaProbeReport } from '../types/media';

export interface RenderArtifactInfo {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

function postJson<T>(url: string, body: unknown, idempotencyKey: string = newIdempotencyKey()): Promise<T> {
  return studioRequest<T>(url, 'POST', body, { idempotencyKey });
}

export function fetchWorkspaceSnapshot(signal?: AbortSignal): Promise<WorkspaceSnapshot> {
  return studioRequest<WorkspaceSnapshot>('/api/workspace', 'GET', undefined, { signal });
}

export function fetchWorkspaceChanges(since: string, signal?: AbortSignal): Promise<ChangeFeed> {
  return studioRequest<ChangeFeed>(`/api/workspace/changes?since=${encodeURIComponent(since)}`, 'GET', undefined, { signal });
}

export function postWorkspaceBatch(writes: ItemWrite[], idempotencyKey: string): Promise<BatchResponse> {
  return studioRequest<BatchResponse>('/api/workspace/batch', 'POST', { writes }, { idempotencyKey });
}

export function reserveWorkspaceId(kind: 'topic' | 'pillar', idempotencyKey: string = newIdempotencyKey()): Promise<IdReservation> {
  return studioRequest<IdReservation>('/api/workspace/ids', 'POST', { kind }, { idempotencyKey });
}

export function fetchWorkspaceExport(view: ViewState): Promise<PipelineWorkspaceState> {
  const query = new URLSearchParams();
  if (view.activeTopicId !== null) query.set('activeTopicId', String(view.activeTopicId));
  if (view.activeStage !== null) query.set('activeStage', String(view.activeStage));
  const qs = query.toString();
  return studioRequest<PipelineWorkspaceState>(`/api/workspace/export${qs ? `?${qs}` : ''}`);
}

export function importWorkspaceOnServer(workspace: unknown, idempotencyKey: string = newIdempotencyKey()): Promise<ImportResponse> {
  return studioRequest<ImportResponse>('/api/workspace/import', 'POST', { confirm: 'replace-all', workspace }, { idempotencyKey });
}

export function generateStage2Script(params: {
  references?: import('./scriptReferences').UploadedReferences;
  topic: TopicItem;
  pillarName: string;
  format: VideoFormat;
  learnedHooks: { formula: string }[];
  banList: string[];
}, options?: IdempotencyOptions) {
  return postJson<Stage2ScriptOutput>('/api/pipeline/script', params, options?.idempotencyKey);
}

export function generateStage3Storyboard(params: {
  panelCount?: number;
  style?: import('../types/visualStyle').VisualStyleSnapshot;
  topic: TopicItem;
  script: Stage2ScriptOutput;
  learnedTemplates: { name: string; description: string }[];
}, options?: IdempotencyOptions) {
  return postJson<Stage3StoryboardOutput>('/api/pipeline/storyboard', params, options?.idempotencyKey);
}

export function runStage3CriticGate(params: {
  topic: TopicItem;
  scenes: StoryboardScene[];
  format: VideoFormat;
  banList: string[];
  characters?: string;
}, options?: IdempotencyOptions) {
  return postJson<{
    criticFlags: CriticFlag[];
    claimFlags?: ClaimFlag[];
    refinedScenes: StoryboardScene[];
  }>('/api/pipeline/critic', params, options?.idempotencyKey);
}

export function transcodeServerMp4Master(params: {
  topicCode: string;
  videoBase64: string;
  audioWavBase64?: string;
  format: VideoFormat;
}, options?: IdempotencyOptions) {
  return postJson<{
    filename: string;
    downloadUrl: string;
    report: MediaProbeReport;
  }>('/api/media/transcode', params, options?.idempotencyKey);
}

export async function fetchAllTopicArtifacts(): Promise<Record<string, RenderArtifactInfo[]>> {
  try {
    const res = await fetch('/api/media/artifacts', { cache: 'no-store', headers: studioUserHeaders('/api/media/artifacts') });
    if (!res.ok) return {};
    const data = (await res.json()) as { artifactsByTopic?: Record<string, RenderArtifactInfo[]> };
    return data.artifactsByTopic ?? {};
  } catch {
    return {};
  }
}

export async function fetchTopicArtifacts(topicCode: string): Promise<RenderArtifactInfo[]> {
  try {
    const url = `/api/media/artifacts/${encodeURIComponent(topicCode)}`;
    const res = await fetch(url, { headers: studioUserHeaders(url) });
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
}, options?: IdempotencyOptions) {
  return postJson<{
    generatedAt: string;
    package: PublishingPackage;
    claimFlags?: ClaimFlag[];
  }>('/api/pipeline/publish-package', params, options?.idempotencyKey);
}

export function generateStage5Feedback(params: {
  topic: TopicItem;
  telemetry: PlatformTelemetryRow[];
  candidateTopics: { id: number; title: string; learningPearl: string }[];
}, options?: IdempotencyOptions) {
  return postJson<{
    feedbackActions: FeedbackLoopAction[];
  }>('/api/pipeline/feedback', params, options?.idempotencyKey);
}

export function uploadExternalVideo(params: {
  file: File;
  topicCode: string;
  format: VideoFormat | 'auto';
  normalize: boolean;
  campaign?: { id:string;revision:number };
  sourceTool?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  idempotencyKey?: string;
}): Promise<{ masterRender: MasterRenderResult; detectedFormat: VideoFormat }> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({
      topicCode: params.topicCode,
      filename: params.file.name,
      format: params.format,
      normalize: params.normalize ? 'true' : 'false',
    });
    if (params.campaign) {
      query.set('campaign', params.campaign.id);
      query.set('revision', String(params.campaign.revision));
    }
    if (params.sourceTool?.trim()) {
      query.set('sourceTool', params.sourceTool.trim());
    }

    const uploadUrl = `/api/media/upload?${query.toString()}`;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Studio-Request', '1');
    for (const [name, value] of Object.entries(studioUserHeaders(uploadUrl))) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader(IDEMPOTENCY_HEADER, params.idempotencyKey ?? newIdempotencyKey());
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
      const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
      notifySessionEvents(uploadUrl, xhr.status, code, xhr.getResponseHeader('X-Correlation-Id'));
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

export function topicImportTemplateUrl(format: TopicTemplateFormat): string {
  return `/api/topics/import/templates/${encodeURIComponent(format)}`;
}

/**
 * Streams a PDF, Markdown, Excel, or Word file to the server and yields live NDJSON
 * progress updates as the configured AI parser extracts pillars, topics, and learning pearls.
 */
export function parseTopicTemplateFile(params: {
  file: File;
  onUploadProgress?: (percent: number) => void;
  onProgress?: (event: TopicParseProgressEvent) => void;
  signal?: AbortSignal;
}): Promise<TopicParseResult> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({ filename: params.file.name });
    const parseUrl = `/api/topics/import/parse?${query.toString()}`;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', parseUrl, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Studio-Request', '1');
    for (const [name, value] of Object.entries(studioUserHeaders(parseUrl))) {
      xhr.setRequestHeader(name, value);
    }
    xhr.setRequestHeader('Content-Type', params.file.type || 'application/octet-stream');

    let processedLength = 0;
    let lineBuffer = '';
    let finalResult: TopicParseResult | null = null;
    let streamError: Extract<TopicParseStreamEvent, { type: 'error' }> | null = null;

    const consumeText = (fullText: string, flushTrailing: boolean) => {
      if (fullText.length > processedLength) {
        lineBuffer += fullText.slice(processedLength);
        processedLength = fullText.length;
      }
      const lines = lineBuffer.split('\n');
      lineBuffer = flushTrailing ? '' : (lines.pop() ?? '');
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const event = JSON.parse(line) as TopicParseStreamEvent;
          if (event.type === 'progress') {
            params.onProgress?.(event);
          } else if (event.type === 'result') {
            finalResult = event.data;
          } else if (event.type === 'error') {
            streamError = event;
          }
        } catch {
          // Ignore malformed chunk fragments; non-NDJSON errors are handled on load.
        }
      }
    };

    const handleAbort = () => xhr.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        reject(new Error('Parsing cancelled.'));
        return;
      }
      params.signal.addEventListener('abort', handleAbort, { once: true });
    }

    const cleanup = () => {
      params.signal?.removeEventListener('abort', handleAbort);
    };

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        params.onUploadProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onprogress = () => {
      if (xhr.status === 200) {
        consumeText(xhr.responseText, false);
      }
    };

    xhr.onload = () => {
      cleanup();
      const correlationId = xhr.getResponseHeader('X-Correlation-Id');
      if (xhr.status >= 200 && xhr.status < 300) {
        consumeText(xhr.responseText, true);
        if (finalResult) {
          resolve(finalResult);
          return;
        }
        if (streamError) {
          reject(
            apiErrorFromResponse(
              502,
              {
                error: streamError.error,
                category: streamError.category,
                retryable: streamError.retryable,
                correlationId: streamError.correlationId ?? correlationId ?? undefined,
              },
              streamError.correlationId ?? correlationId,
              streamError.error,
            ),
          );
          return;
        }
        reject(
          apiErrorFromResponse(
            502,
            null,
            correlationId,
            'The AI parser closed the stream without returning parsed topics. Try again.',
          ),
        );
        return;
      }
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Non-JSON response
      }
      const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
      notifySessionEvents(parseUrl, xhr.status, code, correlationId);
      reject(
        apiErrorFromResponse(
          xhr.status,
          body,
          correlationId,
          `Could not parse this file (HTTP ${xhr.status}).`,
        ),
      );
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Could not reach the studio server while parsing this file.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new Error('Parsing cancelled.'));
    };

    xhr.send(params.file);
  });
}

export function commitTopicImport(
  payload: CommitTopicImportRequest,
  options?: IdempotencyOptions,
): Promise<CommitTopicImportResponse> {
  return postJson<CommitTopicImportResponse>(
    '/api/topics/import/commit',
    payload,
    options?.idempotencyKey,
  );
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
  topicId?: number;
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
  options?: IdempotencyOptions,
): Promise<{ receipt: PublishReceipt; receiptsRecorded?: boolean }> {
  return postJson<{ receipt: PublishReceipt; receiptsRecorded?: boolean }>(`/api/publish/${encodeURIComponent(platformId)}`, payload, options?.idempotencyKey);
}

export function publishToAllPlatforms(
  payload: PublishRequestPayload,
  options?: IdempotencyOptions,
): Promise<{ results: PublishAllResultItem[]; receiptsRecorded?: boolean }> {
  return postJson<{ results: PublishAllResultItem[]; receiptsRecorded?: boolean }>('/api/publish/all', payload, options?.idempotencyKey);
}

/** Loads a confined artifact download (editor-authorized route) as base64 for local preview. */
export async function fetchArtifactBase64(downloadUrl: string): Promise<string> {
  const res = await fetch(downloadUrl, { cache: 'no-store', headers: studioUserHeaders(downloadUrl) });
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw apiErrorFromResponse(res.status, body, res.headers.get('X-Correlation-Id'), `Could not load the audio (HTTP ${res.status}).`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const CHUNK = 32 * 1024;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
