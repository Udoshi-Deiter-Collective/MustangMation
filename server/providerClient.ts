import { GoogleGenAI } from '@google/genai';
import {
  GEMINI_MODEL_ID_RE,
  isValidLlmModelId,
  LLM_PROVIDERS,
  PROVIDERS,
  type CredentialId,
  type GeminiModelCheck,
  type GeminiModelKind,
  type LlmProviderId,
  type ProviderModelCheck,
} from '../src/types/admin';
import { z } from 'zod';
import type { CaptionWord } from '../src/types/media';
import { getCredential, getProductionSettings, resolveClaudeCliModel, resolveProviderModel } from './adminSettings';
import { checkClaudeCliModel as runCheckClaudeCliModel, runClaudeCliPrompt, type ClaudeCliExecutor } from './claudeCli';
import { classifyGeminiFailure, geminiRequestOptions, geminiRetryAttempts, type GeminiFailureCategory } from './geminiPolicy';
import { markIdempotencySpent } from './idempotencySpend';
import { logProviderCall, trackProviderCall } from './providerLog';
import { wordsFromCharacterAlignment } from './wordTimings';
import { extractGrounding, type GroundingAnnotation } from './groundingMap';
import { getLogger } from './logger';

const PROVIDER_ERROR = Symbol('providerError');

export type ProviderFailureCategory = GeminiFailureCategory | 'unreachable' | 'no_credits';

export type ProviderError = Error & {
  statusCode: number; category?: ProviderFailureCategory; retryable?: boolean; retryAfterMs?: number;
  /** A paid request failed after it may have reached the provider: treat it as charged and never resubmit it automatically. */
  possiblyAccepted?: boolean;
  /** The HTTP status the provider answered with, when it was not one with a message of its own. */
  upstreamStatus?: number;
};

export function providerError(
  statusCode: number, message: string,
  detail?: { category: ProviderFailureCategory; retryable: boolean; retryAfterMs?: number; possiblyAccepted?: boolean; upstreamStatus?: number },
): ProviderError {
  return Object.assign(new Error(message), { statusCode, [PROVIDER_ERROR]: true }, detail ?? {});
}

/**
 * True only for errors built by providerError, whose message is safe to show. Wrapped SDK errors also carry a
 * numeric statusCode, so that field alone must not mark an error as safe.
 */
export function isProviderError(error: unknown): error is ProviderError {
  return Boolean(error && typeof error === 'object' && (error as Record<symbol, unknown>)[PROVIDER_ERROR]);
}

export function requireCredential(provider: CredentialId, label: string) {
  const key = getCredential(provider);
  if (!key) throw providerError(503, `Add a ${label} API key in Admin to use this provider.`);
  return key;
}

export function geminiClient() {
  return new GoogleGenAI({
    apiKey: requireCredential('gemini', 'Google Gemini'),
    apiVersion: 'v1beta',
    // Applies to models.list; Interactions calls take geminiRequestOptions() per request instead.
    httpOptions: { timeout: 90000, retryOptions: { attempts: 3, initialDelay: 2, maxDelay: 8, httpStatusCodes: [500, 502, 503, 504] } },
  });
}

/** Admin checks fail fast: one attempt, short timeout, so an overloaded model reports in seconds. */
function geminiCheckClient() {
  return new GoogleGenAI({
    apiKey: requireCredential('gemini', 'Google Gemini'),
    apiVersion: 'v1beta',
    httpOptions: { timeout: 45000, retryOptions: { attempts: 1 } },
  });
}

export interface GeminiModelListing {
  id: string;
  kind: GeminiModelKind;
}

/** Lists the Gemini models this key can see. Listing does not prove quota or capacity; use the check. */
export async function listGeminiModels(): Promise<GeminiModelListing[]> {
  const models: GeminiModelListing[] = [];
  try {
    await trackProviderCall({ provider: 'gemini', operation: 'models.list' }, async () => {
      const pager = await geminiCheckClient().models.list({ config: { pageSize: 200 } });
      for await (const model of pager) {
        const id = (model.name ?? '').replace(/^models\//, '');
        if (!id.startsWith('gemini-') || !GEMINI_MODEL_ID_RE.test(id)) continue;
        models.push({ id, kind: id.includes('tts') ? 'tts' : 'text' });
      }
    });
  } catch (error) {
    if (isProviderError(error)) throw error;
    throw geminiError(error);
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

function describeGeminiFailure(error: unknown): string {
  return classifyGeminiFailure(error).summary;
}

/**
 * Sends a minimal request (a one-word prompt, or one spoken word for voice models). It uses a few tokens on
 * the account; the result reports the provider condition without exposing raw provider messages.
 */
export async function checkGeminiModel(kind: GeminiModelKind, model: string): Promise<GeminiModelCheck> {
  if (!GEMINI_MODEL_ID_RE.test(model)) throw providerError(400, 'Enter a valid Gemini model ID.');
  const client = geminiCheckClient();
  const started = Date.now();
  const logCheck = (category: Parameters<typeof logProviderCall>[0]['category']) =>
    logProviderCall({ provider: 'gemini', operation: 'model_check', model, category, latencyMs: Date.now() - started });
  try {
    if (kind === 'tts') {
      const answer = await client.interactions.create({
        model, store: false, input: [{ type: 'text', text: 'OK' }], response_format: { type: 'audio' },
        generation_config: { speech_config: [{ language: 'en-US', voice: 'Kore' }] },
      }, geminiRequestOptions('check'));
      if (!answer.output_audio?.data) { logCheck('failed'); return { model, ok: false, latencyMs: Date.now() - started, message: 'Responded without audio. Choose a TTS model.' }; }
    } else {
      const answer = await client.interactions.create({ model, store: false, input: 'Reply with the single word OK.' }, geminiRequestOptions('check'));
      if (!answer.output_text?.trim()) { logCheck('failed'); return { model, ok: false, latencyMs: Date.now() - started, message: 'Responded without text. Choose a text model.' }; }
    }
    logCheck('ok');
    return { model, ok: true, latencyMs: Date.now() - started, message: 'Responded.' };
  } catch (error) {
    logCheck(classifyGeminiFailure(error).category);
    return { model, ok: false, latencyMs: Date.now() - started, message: describeGeminiFailure(error) };
  }
}

export interface LlmEndpointSpec {
  protocol: 'anthropic' | 'openai-compatible';
  baseUrl: string;
  modelsUrl: string;
  chatUrl: string;
  supportsStoreFalse?: boolean;
  supportsJsonObject?: boolean;
  extraHeaders?: Record<string, string>;
}

const ANTHROPIC_VERSION = '2023-06-01';

export const LLM_API_CONFIG: Record<LlmProviderId, LlmEndpointSpec> = {
  anthropic: {
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    modelsUrl: 'https://api.anthropic.com/v1/models',
    chatUrl: 'https://api.anthropic.com/v1/messages',
    extraHeaders: { 'anthropic-version': ANTHROPIC_VERSION },
  },
  openai: {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    modelsUrl: 'https://api.openai.com/v1/models',
    chatUrl: 'https://api.openai.com/v1/chat/completions',
    supportsStoreFalse: true,
    supportsJsonObject: true,
  },
  openrouter: {
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    chatUrl: 'https://openrouter.ai/api/v1/chat/completions',
    extraHeaders: {
      'HTTP-Referer': 'https://mustangmation.studio',
      'X-Title': 'MustangMation Studio',
    },
  },
  deepseek: {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    modelsUrl: 'https://api.deepseek.com/v1/models',
    chatUrl: 'https://api.deepseek.com/v1/chat/completions',
    supportsJsonObject: true,
  },
  qwen: {
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    modelsUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models',
    chatUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    supportsJsonObject: true,
  },
  moonshot: {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.moonshot.ai/v1',
    modelsUrl: 'https://api.moonshot.ai/v1/models',
    chatUrl: 'https://api.moonshot.ai/v1/chat/completions',
    supportsJsonObject: true,
  },
  zhipu: {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    modelsUrl: 'https://api.z.ai/api/paas/v4/models',
    chatUrl: 'https://api.z.ai/api/paas/v4/chat/completions',
    supportsJsonObject: true,
  },
  minimax: {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.minimax.io/v1',
    modelsUrl: 'https://api.minimax.io/v1/models',
    chatUrl: 'https://api.minimax.io/v1/chat/completions',
  },
};

function llmAuthHeaders(provider: LlmProviderId, key: string): Record<string, string> {
  const spec = LLM_API_CONFIG[provider];
  if (spec.protocol === 'anthropic') {
    return {
      'x-api-key': key,
      ...(spec.extraHeaders ?? {}),
    };
  }
  return {
    Authorization: `Bearer ${key}`,
    ...(spec.extraHeaders ?? {}),
  };
}

/** Lists visible models for an API-based LLM provider. Listing does not guarantee account quota. */
export async function listProviderModels(provider: LlmProviderId): Promise<string[]> {
  const label = LLM_PROVIDERS[provider].label;
  const spec = LLM_API_CONFIG[provider];
  const key = requireCredential(provider, label);
  const payload = await trackProviderCall({ provider, operation: 'models.list' }, async () => {
    const response = await providerFetch(label, spec.modelsUrl, {
      method: 'GET',
      headers: llmAuthHeaders(provider, key),
    });
    return await response.json() as { data?: Array<{ id?: string }> };
  });
  const ids = new Set<string>();
  for (const entry of Array.isArray(payload.data) ? payload.data : []) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (id && isValidLlmModelId(id)) ids.add(id);
  }
  return Array.from(ids).sort((a, b) => a.localeCompare(b)).slice(0, 500);
}

function extractChatContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

/** Strips optional reasoning tags (`<think>...</think>`) and markdown JSON fences before parsing. */
function cleanModelJsonText(raw: string | undefined): string {
  const stripped = (raw ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return stripped;
}

/**
 * Sends a minimal one-word prompt to verify a configured model on any API-based LLM provider.
 * Makes a single request and never leaks raw provider error text.
 */
export async function checkProviderModel(provider: LlmProviderId, model: string): Promise<ProviderModelCheck> {
  const label = LLM_PROVIDERS[provider].label;
  if (!isValidLlmModelId(model)) {
    throw providerError(400, `Enter a valid ${label} model ID.`);
  }
  const key = requireCredential(provider, label);
  const spec = LLM_API_CONFIG[provider];
  const started = Date.now();
  const logCheck = (category: Parameters<typeof logProviderCall>[0]['category']) =>
    logProviderCall({ provider, operation: 'model_check', model, category, latencyMs: Date.now() - started });

  try {
    let text = '';
    if (spec.protocol === 'anthropic') {
      const response = await providerFetch(label, spec.chatUrl, {
        method: 'POST',
        headers: { ...llmAuthHeaders(provider, key), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        }),
      });
      const data = await response.json() as { content?: Array<{ type?: string; text?: string }> };
      text = (data.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('')
        .trim();
    } else {
      const body: Record<string, unknown> = {
        model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
      };
      if (spec.supportsStoreFalse) body.store = false;
      const response = await providerFetch(label, spec.chatUrl, {
        method: 'POST',
        headers: { ...llmAuthHeaders(provider, key), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
      text = extractChatContent(data.choices?.[0]?.message?.content).trim();
    }

    if (!text) {
      logCheck('failed');
      return { model, ok: false, latencyMs: Date.now() - started, message: 'Responded without text. Choose a text chat model.' };
    }
    logCheck('ok');
    return { model, ok: true, latencyMs: Date.now() - started, message: 'Responded.' };
  } catch (error) {
    const status = isProviderError(error) ? error.statusCode : 502;
    const category = status === 429 ? 'rate_limited' : status === 402 ? 'no_quota' : 'failed';
    logCheck(category);
  return {
    model,
    ok: false,
    latencyMs: Date.now() - started,
    message: isProviderError(error) ? error.message : `${label} could not be reached. Try again.`,
  };
  }
}

/** Verifies the local Claude Code CLI (`claude -p`) with a minimal prompt and safe error mapping. */
export function checkClaudeCliModel(model: string, executor?: ClaudeCliExecutor): Promise<ProviderModelCheck> {
  return runCheckClaudeCliModel(model, providerError, executor);
}

/** Parses a Retry-After header (seconds or HTTP date) into milliseconds, capped so a hostile hint cannot stall a worker. */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | null {
  const text = header?.trim();
  if (!text) return null;
  const MAX = 300_000;
  if (/^\d+$/.test(text)) return Math.min(MAX, Number(text) * 1000);
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.min(MAX, Math.max(0, at - now));
}

export type ProviderFetchOptions = RequestInit & {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /**
   * The request starts paid provider work (a Runway submit, a synthesis or transcription POST). Only a failure before
   * the request could have been sent (DNS, refused connection, TLS handshake) is then retryable; a timeout, reset or
   * cancel after that may have been accepted and billed, so it counts as spent and is never retried automatically (D-07).
   */
  paid?: boolean;
  /** Overall time limit; 90 s by default. */
  timeoutMs?: number;
  /** Error statuses this provider gives a meaning of its own; they are returned to the caller instead of being thrown. */
  passStatuses?: readonly number[];
};

// Failures that happen before any request byte reaches the provider: nothing can have been accepted or charged.
const CONNECT_PHASE_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** True when a fetch rejection (or its cause chain) is a connect-phase failure. */
export function isConnectPhaseFailure(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && CONNECT_PHASE_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export function noCreditsError(label: string): ProviderError {
  return providerError(402, `${label} has no API credits left. Add credits to the ${label} developer account, then try again.`, { category: 'no_credits', retryable: false });
}

export async function providerFetch(label: string, url: string, options: ProviderFetchOptions) {
  const { signal, fetchImpl, paid = false, timeoutMs = 90_000, passStatuses, ...init } = options;
  const doFetch = fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await doFetch(url, { ...init, redirect: init.redirect ?? 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
  } catch (err) {
    const cancelled = Boolean(signal?.aborted);
    const timedOut = !cancelled && timeout.aborted;
    // WR-08 / P2 WR-05: once a paid request may have been sent, the provider may have accepted (and billed) it. Mark the
    // spend so neither the job runtime nor the idempotency layer resubmits it; a person retries after checking.
    if (paid && (cancelled || timedOut || !isConnectPhaseFailure(err))) markIdempotencySpent();
    if (cancelled) throw Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
    if (paid && (timedOut || !isConnectPhaseFailure(err))) {
      throw providerError(
        timedOut ? 504 : 502,
        `${label} may have accepted this request before the connection ${timedOut ? 'timed out' : 'was lost'}, so it was not retried automatically. Check for the result before trying again.`,
        { category: timedOut ? 'timed_out' : 'failed', retryable: false, possiblyAccepted: true },
      );
    }
    if (timedOut) throw providerError(504, `${label} did not answer in time. Try again.`, { category: 'timed_out', retryable: true });
    throw providerError(502, `${label} could not be reached. Try again.`, { category: 'unreachable', retryable: true });
  }
  if (passStatuses?.includes(response.status)) return response;
  if (response.status === 401 || response.status === 403) {
    throw providerError(403, `${label} rejected the credential or account permissions. Check Admin.`, { category: 'rejected', retryable: false });
  }
  if (response.status === 429) {
    throw providerError(429, `${label} reached its quota or rate limit.`, {
      category: 'rate_limited', retryable: true, retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')) ?? undefined,
    });
  }
  if (!response.ok) {
    // Read a bounded slice only to recognize known conditions; provider text is never passed on.
    const detail = (await response.text().catch(() => '')).slice(0, 2_000);
    if (response.status === 402 || /not have enough credits|insufficient (?:credits|balance|funds)|credit balance/i.test(detail)) {
      throw noCreditsError(label);
    }
    throw providerError(502, `${label} returned HTTP ${response.status}.`, {
      category: response.status === 503 ? 'overloaded' : 'failed', retryable: true, upstreamStatus: response.status,
    });
  }
  return response;
}

interface Schema {
  type: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

function matchesSchema(value: unknown, schema: Schema): boolean {
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const object = value as Record<string, unknown>;
      return (schema.required ?? []).every((key) => Object.hasOwn(object, key)) &&
        Object.entries(schema.properties ?? {}).every(([key, field]) => !Object.hasOwn(object, key) || matchesSchema(object[key], field));
    }
    case 'array': return Array.isArray(value) && (!schema.items || value.every((entry) => matchesSchema(entry, schema.items!)));
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    default: return typeof value === schema.type;
  }
}

function isToolRejection(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as { status?: unknown; code?: unknown; message?: unknown; cause?: unknown };
  const nested = typeof record.cause === 'object' && record.cause !== null ? (record.cause as { status?: unknown; message?: unknown }) : null;
  const status = record.status ?? record.code ?? nested?.status;
  const message = `${typeof record.message === 'string' ? record.message : ''} ${typeof nested?.message === 'string' ? nested.message : ''}`;
  return Number(status) === 400 && /tool|google_search/i.test(message);
}

export async function createTextInteraction(
  task: 'parser' | 'script' | 'storyboard' | 'publishing',
  request: {
    model: string;
    input: string;
    media?: import('../src/utils/scriptReferences').StyleMedia[];
    videoUris?: string[];
    system_instruction: string;
    store: boolean;
    generation_config: { thinking_level: 'low' };
    response_format: { type: 'text'; mime_type: string; schema: Schema };
  },
  options?: { claudeCliExecutor?: ClaudeCliExecutor; grounding?: boolean; signal?: AbortSignal; maxTokens?: number },
): Promise<{ output_text: string; grounding: { rawText: string; annotations: GroundingAnnotation[] } | null }> {
  const choice = getProductionSettings().routing[task];
  let output: string | undefined;
  let grounding: { rawText: string; annotations: GroundingAnnotation[] } | null = null;
  const { media = [], videoUris = [], ...textRequest } = request;
  if (options?.signal?.aborted) {
    throw Object.assign(new Error('Request cancelled.'), { name: 'AbortError', statusCode: 499 });
  }
  if (media.length && choice === 'claude-cli') {
    throw providerError(
      400,
      task === 'parser'
        ? 'Choose an API parser provider in Admin for image-based PDFs, or upload a text-based PDF, .md, .xls, or .doc file.'
        : 'Choose an API script provider for image references, or remove the media samples.',
    );
  }
  if (choice !== 'gemini' && media.some(item => item.mime.startsWith('video/'))) throw providerError(400, 'Choose Gemini for video styling references, or remove the videos.');
  if (choice === 'gemini') {
    try {
      const hasParts = media.length > 0 || videoUris.length > 0;
      const input = hasParts ? [
        { type: 'text' as const, text: request.input },
        ...media.map(item => item.mime.startsWith('video/') ? { type: 'video' as const, mime_type: item.mime, data: item.data } : { type: 'image' as const, mime_type: item.mime, data: item.data }),
        ...videoUris.map(uri => ({ type: 'video' as const, uri })),
      ] : request.input;
      const reqOpts = geminiRequestOptions('generate');
      const create = (withTools: boolean) => trackProviderCall(
        { provider: 'gemini', operation: `interactions.create:${task}`, model: request.model, maxAttempts: geminiRetryAttempts() },
        () => geminiClient().interactions.create({
          ...textRequest, input, store: false,
          ...(withTools ? { tools: [{ type: 'google_search' as const }] } : {}),
        }, options?.signal ? { ...reqOpts, fetchOptions: { signal: options.signal } } : reqOpts),
      );
      let answer: Awaited<ReturnType<typeof create>>;
      if (options?.grounding) {
        try {
          answer = await create(true);
          grounding = extractGrounding(answer);
        } catch (error) {
          // A 400 that rejects the tool is not billed, so one retry without tools is not a duplicate paid call.
          if (!isToolRejection(error)) throw error;
          getLogger().warn({ task }, 'Gemini rejected the google_search tool; retrying once without grounding');
          answer = await create(false);
          grounding = null;
        }
      } else {
        answer = await create(false);
      }
      output = answer.output_text;
    } catch (error) {
      if (isProviderError(error)) throw error;
      throw geminiError(error, request.model);
    }
  } else if (choice === 'claude-cli') {
    const model = resolveClaudeCliModel().effective;
    const systemPrompt = `${request.system_instruction}\nReturn only valid JSON matching the requested schema (no markdown fences or commentary).`;
    const answer = await trackProviderCall({ provider: 'claude-cli', operation: `cli:${task}`, model }, () =>
      runClaudeCliPrompt({
        model,
        systemPrompt,
        prompt: request.input,
        jsonSchema: request.response_format.schema,
        executor: options?.claudeCliExecutor,
        makeError: providerError,
      }),
    );
    output = answer.text;
  } else {
    const spec = LLM_API_CONFIG[choice];
    const label = LLM_PROVIDERS[choice].label;
    const model = resolveProviderModel(choice).effective;
    const key = requireCredential(choice, label);
    const systemPrompt = `${request.system_instruction}\nReturn only valid JSON matching this schema (no markdown fences or commentary): ${JSON.stringify(request.response_format.schema)}`;

    if (spec.protocol === 'anthropic') {
      const answer = await trackProviderCall({ provider: choice, operation: `messages:${task}`, model }, async () => {
        const response = await providerFetch(label, spec.chatUrl, {
          method: 'POST',
          headers: { ...llmAuthHeaders(choice, key), 'Content-Type': 'application/json' },
          signal: options?.signal,
          body: JSON.stringify({
            model,
            max_tokens: options?.maxTokens ?? 8192,
            system: systemPrompt,
            messages: [{ role: 'user', content: media.length ? [
              { type: 'text', text: request.input },
              ...media.map(item => ({ type: 'image', source: { type: 'base64', media_type: item.mime, data: item.data } })),
            ] : request.input }],
          }),
        });
        return await response.json() as { content?: Array<{ type?: string; text?: string }> };
      });
      output = (answer.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('');
    } else {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: media.length ? [
            { type: 'text', text: request.input },
            ...media.map(item => ({ type: 'image_url', image_url: { url: 'data:' + item.mime + ';base64,' + item.data } })),
          ] : request.input },
        ],
      };
      if (spec.supportsStoreFalse) payload.store = false;
      if (spec.supportsJsonObject && !/reasoner/i.test(model)) {
        payload.response_format = { type: 'json_object' };
      }
      const answer = await trackProviderCall({ provider: choice, operation: `chat.completions:${task}`, model }, async () => {
        const response = await providerFetch(label, spec.chatUrl, {
          method: 'POST',
          headers: { ...llmAuthHeaders(choice, key), 'Content-Type': 'application/json' },
          signal: options?.signal,
          body: JSON.stringify(payload),
        });
        return await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
      });
      output = extractChatContent(answer.choices?.[0]?.message?.content);
    }
  }

  try {
    const cleaned = cleanModelJsonText(output);
    if (!matchesSchema(JSON.parse(cleaned), request.response_format.schema)) throw new Error('Invalid schema');
    return { output_text: cleaned, grounding };
  } catch {
    throw providerError(502, `${PROVIDERS[choice].label} returned an incomplete production response. Try again.`);
  }
}

/** Converts a Gemini SDK failure into a safe, categorized error that says what to do next. */
export function geminiError(error: unknown, model?: string): ProviderError {
  if (isProviderError(error)) return error;
  const failure = classifyGeminiFailure(error);
  const subject = model ? `Google Gemini (${model})` : 'Google Gemini';
  return providerError(failure.status, `${subject}: ${failure.summary} ${failure.action}`, {
    category: failure.category,
    retryable: failure.retryable,
  });
}

/**
 * geminiError for a paid Gemini call (TTS). Once the request was sent, a timeout or a mid-request cancel may follow a
 * call Google already accepted and billed, so this applies providerFetch's paid-POST rule (WR-08) to the SDK path:
 * record the spend and refuse automatic retry; a person retries after checking. Failures that came back with an answer
 * (quota, rejection, 5xx) keep their normal classification.
 */
export function paidGeminiError(error: unknown, model?: string, signal?: AbortSignal, timedOut = false): Error {
  if (signal?.aborted) {
    markIdempotencySpent();
    return Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
  }
  // When the caller's own deadline fired, the SDK reports the abort as a generic user abort, so trust timedOut.
  if (!timedOut) {
    const failure = geminiError(error, model);
    if (failure.category !== 'timed_out') return failure;
  }
  markIdempotencySpent();
  const subject = model ? `Google Gemini (${model})` : 'Google Gemini';
  return providerError(
    504,
    `${subject} may have accepted this request before it timed out, so it was not retried automatically. Check for the result before trying again.`,
    { category: 'timed_out', retryable: false, possiblyAccepted: true },
  );
}

/** Wraps 16-bit little-endian PCM in a RIFF/WAVE header. */
export function pcmToWav(pcm: Buffer, sampleRate: number, channels = 1) {
  const wav = Buffer.allocUnsafe(44 + pcm.length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2 * channels, 28);
  wav.writeUInt16LE(2 * channels, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return wav;
}

export async function elevenLabsVoiceover(text: string, voiceId: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}) {
  const pcm = await trackProviderCall({ provider: 'elevenlabs', operation: 'text_to_speech', model: 'eleven_multilingual_v2' }, async () => {
    const response = await providerFetch('ElevenLabs', `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`, {
      method: 'POST',
      headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
      signal: opts.signal, fetchImpl: opts.fetchImpl, paid: true,
    });
    return Buffer.from(await response.arrayBuffer());
  });
  if (!pcm.length || pcm.length % 2) throw providerError(502, 'ElevenLabs returned incomplete narration.');
  return pcmToWav(pcm, 24000);
}

const timedSpeechSchema = z.object({ audio_base64: z.string(), alignment: z.unknown() });
const alignmentSchema = z.object({
  characters: z.array(z.string()),
  character_start_times_seconds: z.array(z.number()),
  character_end_times_seconds: z.array(z.number()),
});

/**
 * The narration plus the word times ElevenLabs returns with it, at no second call (D-16). `alignment` follows the text
 * as written, so "26,000" stays one word. A malformed alignment only loses the timings, never the paid audio.
 */
export async function elevenLabsTimedVoiceover(
  text: string, voiceId: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<{ wav: Buffer; words: CaptionWord[] | null }> {
  const body = await trackProviderCall({ provider: 'elevenlabs', operation: 'text_to_speech', model: 'eleven_multilingual_v2' }, async () => {
    const response = await providerFetch('ElevenLabs', `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=pcm_24000`, {
      method: 'POST',
      headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
      signal: opts.signal, fetchImpl: opts.fetchImpl, paid: true,
    });
    try {
      return timedSpeechSchema.parse(await response.json());
    } catch {
      // ElevenLabs accepted and billed the request: an unreadable answer must not be bought again automatically.
      markIdempotencySpent();
      throw providerError(502, 'ElevenLabs returned incomplete narration. It was not retried automatically.', {
        category: 'failed', retryable: false, possiblyAccepted: true,
      });
    }
  });
  const pcm = Buffer.from(body.audio_base64, 'base64');
  if (!pcm.length || pcm.length % 2) {
    markIdempotencySpent();
    throw providerError(502, 'ElevenLabs returned incomplete narration.', { category: 'failed', retryable: false, possiblyAccepted: true });
  }
  const alignment = alignmentSchema.safeParse(body.alignment);
  return { wav: pcmToWav(pcm, 24000), words: alignment.success ? wordsFromCharacterAlignment(text, alignment.data) : null };
}

export async function transcribeCaptions(provider: 'deepgram' | 'elevenlabs', wav: Buffer, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<CaptionWord[]> {
  type Transcribed = { word?: string; punctuated_word?: string; text?: string; type?: string; start?: number; end?: number };
  let words: Transcribed[] | undefined;
  if (provider === 'deepgram') {
    const transcript = await trackProviderCall({ provider: 'deepgram', operation: 'listen', model: 'nova-3' }, async () => {
      const response = await providerFetch('Deepgram', 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true', {
        method: 'POST',
        headers: { Authorization: `Token ${requireCredential('deepgram', 'Deepgram')}`, 'Content-Type': 'audio/wav' },
        body: new Uint8Array(wav), signal: opts.signal, fetchImpl: opts.fetchImpl, paid: true,
      });
      return await response.json() as { results?: { channels?: Array<{ alternatives?: Array<{ words?: Transcribed[] }> }> } };
    });
    words = transcript.results?.channels?.[0]?.alternatives?.[0]?.words;
  } else {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'narration.wav');
    form.set('model_id', 'scribe_v2');
    form.set('timestamps_granularity', 'word');
    form.set('tag_audio_events', 'false');
    const transcript = await trackProviderCall({ provider: 'elevenlabs', operation: 'speech_to_text', model: 'scribe_v2' }, async () => {
      const response = await providerFetch('ElevenLabs', 'https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST', headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs') }, body: form,
        signal: opts.signal, fetchImpl: opts.fetchImpl, paid: true,
      });
      return await response.json() as { words?: Transcribed[] };
    });
    words = transcript.words?.filter((entry) => entry.type === 'word');
  }

  const timed = (Array.isArray(words) ? words : []).flatMap((word) => {
    const text = word.punctuated_word ?? word.word ?? word.text;
    const { start, end } = word;
    return text?.trim() && Number.isFinite(start) && Number.isFinite(end) && start! >= 0 && end! > start!
      ? [{ text: text.trim(), start: start!, end: end! }] : [];
  }).sort((a, b) => a.start - b.start);
  if (!timed.length) throw providerError(502, 'The caption provider returned no timed words.');
  return timed;
}
