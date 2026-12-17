import { GoogleGenAI } from '@google/genai';
import { GEMINI_MODEL_ID_RE, type CredentialId, type GeminiModelCheck, type GeminiModelKind } from '../src/types/admin';
import type { CaptionWord } from '../src/types/media';
import { getCredential, getProductionSettings } from './adminSettings';
import { classifyGeminiFailure, geminiRequestOptions, geminiRetryAttempts, type GeminiFailureCategory } from './geminiPolicy';
import { logProviderCall, trackProviderCall } from './providerLog';

const PROVIDER_ERROR = Symbol('providerError');

export type ProviderError = Error & { statusCode: number; category?: GeminiFailureCategory; retryable?: boolean };

export function providerError(statusCode: number, message: string, detail?: { category: GeminiFailureCategory; retryable: boolean }): ProviderError {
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

export async function providerFetch(label: string, url: string, options: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(90000) });
  } catch {
    throw providerError(502, `${label} could not be reached. Try again.`);
  }
  if (response.status === 401 || response.status === 403) {
    throw providerError(403, `${label} rejected the credential or account permissions. Check Admin.`);
  }
  if (response.status === 429) throw providerError(429, `${label} reached its quota or rate limit.`);
  if (!response.ok) {
    // Read a bounded slice only to recognize known conditions; provider text is never passed on.
    const detail = (await response.text().catch(() => '')).slice(0, 2_000);
    if (response.status === 402 || /not have enough credits|insufficient (?:credits|balance|funds)|credit balance/i.test(detail)) {
      throw providerError(402, `${label} has no API credits left. Add credits to the ${label} developer account, then try again.`);
    }
    throw providerError(502, `${label} returned HTTP ${response.status}.`);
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

export async function createTextInteraction(task: 'script' | 'storyboard' | 'publishing', request: {
  model: string;
  input: string;
  system_instruction: string;
  store: boolean;
  generation_config: { thinking_level: 'low' };
  response_format: { type: 'text'; mime_type: string; schema: Schema };
}) {
  const choice = getProductionSettings().routing[task];
  let output: string | undefined;
  if (choice === 'gemini') {
    try {
      const answer = await trackProviderCall(
        { provider: 'gemini', operation: `interactions.create:${task}`, model: request.model, maxAttempts: geminiRetryAttempts() },
        () => geminiClient().interactions.create({ ...request, store: false }, geminiRequestOptions('generate')),
      );
      output = answer.output_text;
    } catch (error) {
      if (isProviderError(error)) throw error;
      throw geminiError(error, request.model);
    }
  } else {
    const answer = await trackProviderCall({ provider: 'openai', operation: 'chat.completions', model: 'gpt-4.1-mini' }, async () => {
      const response = await providerFetch('OpenAI', 'https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${requireCredential('openai', 'OpenAI')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4.1-mini',
          store: false,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${request.system_instruction}\nReturn only JSON matching this schema: ${JSON.stringify(request.response_format.schema)}` },
            { role: 'user', content: request.input },
          ],
        }),
      });
      return await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    });
    output = answer.choices?.[0]?.message?.content;
  }

  try {
    const cleaned = output?.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim() ?? '';
    if (!matchesSchema(JSON.parse(cleaned), request.response_format.schema)) throw new Error('Invalid schema');
    return { output_text: cleaned };
  } catch {
    throw providerError(502, `${choice === 'gemini' ? 'Google Gemini' : 'OpenAI'} returned an incomplete production response. Try again.`);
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

export function pcmToWav(pcm: Buffer, sampleRate: number) {
  const wav = Buffer.allocUnsafe(44 + pcm.length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return wav;
}

export async function elevenLabsVoiceover(text: string, voiceId: string) {
  const pcm = await trackProviderCall({ provider: 'elevenlabs', operation: 'text_to_speech', model: 'eleven_multilingual_v2' }, async () => {
    const response = await providerFetch('ElevenLabs', `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`, {
      method: 'POST',
      headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    });
    return Buffer.from(await response.arrayBuffer());
  });
  if (!pcm.length || pcm.length % 2) throw providerError(502, 'ElevenLabs returned incomplete narration.');
  return pcmToWav(pcm, 24000);
}

export async function transcribeCaptions(provider: 'deepgram' | 'elevenlabs', wav: Buffer): Promise<CaptionWord[]> {
  type Transcribed = { word?: string; punctuated_word?: string; text?: string; type?: string; start?: number; end?: number };
  let words: Transcribed[] | undefined;
  if (provider === 'deepgram') {
    const transcript = await trackProviderCall({ provider: 'deepgram', operation: 'listen', model: 'nova-3' }, async () => {
      const response = await providerFetch('Deepgram', 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true', {
        method: 'POST',
        headers: { Authorization: `Token ${requireCredential('deepgram', 'Deepgram')}`, 'Content-Type': 'audio/wav' },
        body: new Uint8Array(wav),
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
