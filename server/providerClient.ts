import { GoogleGenAI } from '@google/genai';
import type { CredentialId } from '../src/types/admin';
import type { CaptionWord } from '../src/types/media';
import { getCredential, getProductionSettings } from './adminSettings';

export function providerError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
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
    httpOptions: { timeout: 90000 },
  });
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
  if (!response.ok) throw providerError(502, `${label} returned HTTP ${response.status}.`);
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
      const answer = await geminiClient().interactions.create({ ...request, store: false });
      output = answer.output_text;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode) throw error;
      throw geminiError(error);
    }
  } else {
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
    const answer = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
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

export function geminiError(error: unknown) {
  const status = (error as { status?: number }).status;
  if (status === 401 || status === 403 || status === 429) {
    return providerError(status, 'Google Gemini could not authorize the request or reached its quota. Check the key and account in Admin.');
  }
  return providerError(502, 'Google Gemini did not complete the request. Check model access and try again.');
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
  const response = await providerFetch('ElevenLabs', `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`, {
    method: 'POST',
    headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
  });
  const pcm = Buffer.from(await response.arrayBuffer());
  if (!pcm.length || pcm.length % 2) throw providerError(502, 'ElevenLabs returned incomplete narration.');
  return pcmToWav(pcm, 24000);
}

export async function transcribeCaptions(provider: 'deepgram' | 'elevenlabs', wav: Buffer): Promise<CaptionWord[]> {
  type Transcribed = { word?: string; punctuated_word?: string; text?: string; type?: string; start?: number; end?: number };
  let words: Transcribed[] | undefined;
  if (provider === 'deepgram') {
    const response = await providerFetch('Deepgram', 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true', {
      method: 'POST',
      headers: { Authorization: `Token ${requireCredential('deepgram', 'Deepgram')}`, 'Content-Type': 'audio/wav' },
      body: new Uint8Array(wav),
    });
    const transcript = await response.json() as { results?: { channels?: Array<{ alternatives?: Array<{ words?: Transcribed[] }> }> } };
    words = transcript.results?.channels?.[0]?.alternatives?.[0]?.words;
  } else {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'narration.wav');
    form.set('model_id', 'scribe_v2');
    form.set('timestamps_granularity', 'word');
    form.set('tag_audio_events', 'false');
    const response = await providerFetch('ElevenLabs', 'https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST', headers: { 'xi-api-key': requireCredential('elevenlabs', 'ElevenLabs') }, body: form,
    });
    const transcript = await response.json() as { words?: Transcribed[] };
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
