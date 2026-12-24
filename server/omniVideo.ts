/** Google Omni text-to-video: one scene, one paid synchronous call that returns the picture and the spoken narration. */
import { isProviderError, geminiClient, geminiError, providerError, providerFetch, requireCredential } from './providerClient';
import { VIDEO_TIMEOUT_MS, geminiRequestOptions } from './geminiPolicy';
import { trackProviderCall } from './providerLog';
import { plainColours } from '../src/utils/videoClips';
import type { clipContent } from './provenance/clips';

export const DEFAULT_VIDEO_MODEL = 'gemini-omni-1.2-flash';
export const MAX_VIDEO_BYTES = 48 * 1024 * 1024;
const DOWNLOAD_ATTEMPTS = 4;
const DOWNLOAD_HOST = 'generativelanguage.googleapis.com';
const REFUSED = 'Google Omni refused this request and may have charged for it, so it was not retried automatically. Generate it again to retry, or reword the visual action first.';
const NO_VIDEO = 'Google Omni finished without returning a video, usually because the scene was blocked by its safety rules. It may still have been charged. Reword the scene\'s visual action and try again.';

export function omniVideoModel(): string {
  const configured = process.env.GEMINI_VIDEO_MODEL?.trim();
  return configured && /^[A-Za-z0-9._-]{1,100}$/.test(configured) ? configured : DEFAULT_VIDEO_MODEL;
}

type ClipContent = ReturnType<typeof clipContent>;

/** Double quotes delimit the spoken line, so quotes inside it become single ones. */
const spoken = (text: string): string => text.replace(/["“”]/g, "'");

export function buildOmniPrompt(content: ClipContent): string {
  const lines = [
    `Visual style: ${plainColours(content.style)} Keep this style throughout, even where the scene description mentions another one.`,
    `In a single unbroken scene, vertical 9:16: ${plainColours(content.action)}`,
    ...(content.characters ? [`Characters, drawn exactly like this whenever they appear: ${plainColours(content.characters)}`] : []),
    ...(content.narration
      ? [
        `An off-screen narrator speaks this line word for word, starting immediately and finishing before the clip ends: "${spoken(content.narration)}"`,
        `Narrator voice, the same in every scene: ${content.narrator} Nobody on screen speaks or moves their lips to the narration.`,
      ]
      : ['No one speaks.']),
    `Sound: ${content.sound ? `${content.sound}, kept quiet under the voice, with` : ''} soft continuous background ambience and no silent gaps. No music.`,
    'One continuous picture fills the whole frame, edge to edge and down to the bottom: no blank strip, border, split screen or repeated image. Do not show any text, captions, subtitles, numbers, logos, brand names or watermarks.',
  ];
  return lines.join('\n');
}

export interface OmniVideo { data?: string; uri?: string }
export type OmniCreate = (request: { model: string; prompt: string; seconds: number }, signal: AbortSignal) => Promise<OmniVideo | undefined>;

/** The SDK ignores its own timeout once a signal is passed, so the limit is part of the signal; without it a stalled call never ends. */
export const createWithGoogle = (opts: { client?: ReturnType<typeof geminiClient>; timeoutMs?: number } = {}): OmniCreate => async ({ model, prompt, seconds }, signal) => {
  const interaction = await (opts.client ?? geminiClient()).interactions.create({
    model,
    input: prompt,
    store: false,
    response_format: { type: 'video', aspect_ratio: '9:16', resolution: '1080p', duration: `${seconds}s` },
  }, { ...geminiRequestOptions('video'), fetchOptions: { signal: AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs ?? VIDEO_TIMEOUT_MS)]) } });
  const video = interaction.output_video;
  return video ? { ...(video.data ? { data: video.data } : {}), ...(video.uri ? { uri: video.uri } : {}) } : undefined;
};

/** Google normally returns the video inline; a link is only followed to Google's own API host, because it carries our key. */
async function downloadVideo(uri: string, signal: AbortSignal, fetchImpl?: typeof fetch, retryDelayMs = 2_000): Promise<Buffer> {
  const url = new URL(uri);
  if (url.protocol !== 'https:' || url.hostname !== DOWNLOAD_HOST || url.username || url.password || url.port) {
    throw providerError(502, 'Google returned a video link outside its own API, so it was not downloaded.', { category: 'failed', retryable: false });
  }
  // The clip is already paid for, and fetching it again is free.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await providerFetch('Google Omni', url.href, { headers: { 'x-goog-api-key': requireCredential('gemini', 'Google Gemini') }, signal, fetchImpl });
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (signal.aborted) throw error;
      if (attempt >= DOWNLOAD_ATTEMPTS) {
        throw providerError(502, 'Google made this clip, and probably charged for it, but it could not be downloaded. Generating it again is a new charge.', { category: 'failed', retryable: false });
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
}

function httpStatusOf(error: unknown): number | undefined {
  const e = error as { status?: unknown; statusCode?: unknown; httpMeta?: { response?: { status?: unknown } } } | null;
  return [e?.status, e?.statusCode, e?.httpMeta?.response?.status].find((v): v is number => typeof v === 'number');
}

/**
 * Refused before any work: a bad key, no access, an unknown model, a rate limit, or no capacity. Anything else may have
 * been billed, including a 400: Google has answered 400 after 48 seconds of work on a scene.
 */
function refusedUnbilled(error: unknown): boolean {
  const status = httpStatusOf(error);
  // Google answers 400 to an invalid key.
  if (status === 400 && /api key/i.test(error instanceof Error ? error.message : '')) return true;
  return status !== undefined && [401, 403, 404, 429, 503].includes(status);
}

/**
 * Runs one paid call. `markSpent` is awaited before returning, and before any failure after which Google may have
 * charged, so the job runtime never submits the same work twice on its own.
 */
export async function paidOmniCall<T>(model: string, opts: { signal: AbortSignal; markSpent: () => Promise<void> }, call: () => Promise<T>): Promise<T> {
  const { signal, markSpent } = opts;
  let result: T;
  try {
    result = await trackProviderCall({ provider: 'omni', operation: 'interactions.create:video', model }, call);
  } catch (error) {
    if (isProviderError(error)) throw error;
    if (!signal.aborted && refusedUnbilled(error)) throw geminiError(error, model);
    await markSpent();
    if (signal.aborted) throw Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
    if (httpStatusOf(error) === 400) throw providerError(502, REFUSED, { category: 'rejected', retryable: false, possiblyAccepted: true });
    throw providerError(504, 'Google Omni did not answer, and may have charged for this work, so it was not retried automatically. Try again when you are ready.', {
      category: 'timed_out', retryable: false, possiblyAccepted: true,
    });
  }
  await markSpent();
  return result;
}

/** The file itself, from an inline answer or Google's link. Null when Google finished without a video. */
export async function omniVideoFile(video: OmniVideo | undefined, opts: { signal: AbortSignal; fetchImpl?: typeof fetch; retryDelayMs?: number }): Promise<Buffer | null> {
  if (!video?.data && !video?.uri) return null;
  const body = video.data ? Buffer.from(video.data, 'base64') : await downloadVideo(video.uri!, opts.signal, opts.fetchImpl, opts.retryDelayMs);
  if (body.length > MAX_VIDEO_BYTES) throw providerError(502, 'The clip is larger than the studio accepts.', { category: 'failed', retryable: false });
  if (body.subarray(4, 8).toString('latin1') !== 'ftyp') throw providerError(502, 'Google Omni did not return an MP4 video.', { category: 'failed', retryable: false });
  return body;
}

/** Makes one scene clip. */
export async function generateOmniVideo(
  request: { model: string; prompt: string; seconds: number },
  opts: { signal: AbortSignal; markSpent: () => Promise<void>; create?: OmniCreate; fetchImpl?: typeof fetch; retryDelayMs?: number },
): Promise<Buffer> {
  const video = await paidOmniCall(request.model, opts, () => (opts.create ?? createWithGoogle())(request, opts.signal));
  const body = await omniVideoFile(video, opts);
  if (!body) throw providerError(502, NO_VIDEO, { category: 'rejected', retryable: false });
  return body;
}
