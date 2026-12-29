/**
 * Draws and encodes a master with the same composition the preview plays (D-05). Loaded only when RENDER_ENGINE asks
 * for it: server/masterEncoder.ts imports it lazily.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { makeCancelSignal, renderMedia, selectComposition, type ChromiumOptions } from '@remotion/renderer';
import { resolvedLayoutSchema, type MasterInput, type ResolvedLayout } from '../../src/video/props';
import { jobConfig } from '../jobs/config';
import { getLogger } from '../logger';
import { FPS, abortError, renderError, type PictureEncodeInput, type PictureEncodeResult } from '../masterEncoder';
import { inputFrom, pictureFor, stereoMix } from '../masterInput';
import { startAssetServer } from './assetServer';
import { bundlePath } from './bundlePath';
import { fontStatusFrom, layoutSamplesFrom } from './layoutSamples';

const AAC_PACKET_SEC = 1024 / 48_000;
const CACHE_BYTES = 512 * 1024 * 1024;
const CHROMIUM: ChromiumOptions = { gl: 'swangle' };
const NETWORK_LOST = 'The render browser lost its network connection twice. Render again; rendering is free.';

/** What tests replace; nothing else passes these. */
export interface RemotionEncoderDeps {
  selectCompositionImpl?: typeof selectComposition;
  renderMediaImpl?: typeof renderMedia;
  startAssetServerImpl?: typeof startAssetServer;
  /** Receives each line the page wrote to its console, without the token. */
  onBrowserLine?: (type: string, line: string) => void;
}

/** The token in a media address opens the listener until the render ends, so it never reaches a log. */
const redact = (text: string): string => text.replace(/(\/a\/|%2Fa%2F)[0-9a-f]{48}/gi, '$1<token>');

function redactedError(err: unknown): Error {
  if (!(err instanceof Error)) return new Error(redact(String(err)));
  const copy = new Error(redact(err.message));
  copy.name = err.name;
  if (err.stack) copy.stack = redact(err.stack);
  return copy;
}

function messagesOf(err: unknown): string {
  return err instanceof Error ? `${err.message}\n${err.cause === undefined ? '' : messagesOf(err.cause)}` : String(err);
}

/** Chrome drops its requests, loopback included, when any network interface of the host appears or goes away. */
export function isBrowserNetworkChange(err: unknown): boolean {
  return messagesOf(err).includes('ERR_NETWORK_CHANGED');
}

/**
 * Encoding holds the video at a constant 6 Mbps: a still scene would otherwise fall under the 5 Mbps the platforms need.
 * Joining stops one audio packet early. Whole packets are copied there, and the last one would make the file up to
 * 0.02 s longer than the narration, which file QA refuses for a narration that fills its format.
 */
function ffmpegArgs(durationSec: number) {
  return ({ type, args }: { type: 'pre-stitcher' | 'stitcher'; args: string[] }): string[] => [
    ...args.slice(0, -1),
    ...(type === 'stitcher' ? ['-t', (durationSec - AAC_PACKET_SEC).toFixed(6)] : ['-minrate', '6M', '-x264-params', 'nal-hrd=cbr:filler=1']),
    args[args.length - 1]!,
  ];
}

export async function remotionEncoder(input: PictureEncodeInput, deps: RemotionEncoderDeps = {}): Promise<PictureEncodeResult> {
  const { timeline, signal, timeoutMs } = input;
  const select = deps.selectCompositionImpl ?? selectComposition;
  const render = deps.renderMediaImpl ?? renderMedia;
  const onBrowserLine = deps.onBrowserLine ?? ((type, line) => {
    if (type === 'error' || type === 'warning') getLogger().warn({ type, line }, 'render browser message');
  });
  if (signal?.aborted) throw abortError();
  if (!timeline) throw renderError(400, 'The Remotion renderer needs a voiceover take with word timings.');
  const serveUrl = bundlePath();
  const masterPath = path.join(input.workDir, 'master.mp4');

  // Set when the render was stopped here, so its failure is reported as a cancel or a timeout.
  let stopped: Error | null = null;
  const { cancelSignal, cancel } = makeCancelSignal();
  const stop = (reason: Error): void => {
    stopped ??= reason;
    cancel();
  };
  const onAbort = (): void => stop(abortError());
  signal?.addEventListener('abort', onAbort, { once: true });
  // Remotion's own timeout is per step inside a frame, not for the whole render.
  const timer = setTimeout(() => stop(Object.assign(
    renderError(504, `The render took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Try again; if it keeps happening, raise RENDER_TIMEOUT_SECONDS.`),
    { code: 'TIMED_OUT', retryable: true },
  )), timeoutMs);

  let lastPct = -1;
  let networkChanged = false;
  const onBrowserLog = ({ text, type }: { text: string; type: string }): void => {
    if (text.includes('ERR_NETWORK_CHANGED')) networkChanged = true;
    onBrowserLine(type, redact(text));
  };

  const attempt = async (inputProps: MasterInput): Promise<ResolvedLayout> => {
    networkChanged = false;
    const composition = await select({
      serveUrl, id: 'Master', inputProps, chromiumOptions: CHROMIUM, cancelSignal, onBrowserLog, logLevel: 'warn',
    });
    if (composition.durationInFrames !== input.frameCount) {
      throw new Error(`The composition has ${composition.durationInFrames} frames and the master needs ${input.frameCount}.`);
    }
    const layout = resolvedLayoutSchema.parse(composition.props.layout);
    await render({
      composition, serveUrl, inputProps, outputLocation: masterPath, overwrite: true,
      codec: 'h264', pixelFormat: 'yuv420p', x264Preset: 'veryfast',
      videoBitrate: '6M', encodingMaxRate: '6M', encodingBufferSize: '6M', ffmpegOverride: ffmpegArgs(input.frameCount / FPS),
      audioCodec: 'aac', audioBitrate: '192k', sampleRate: 48000, enforceAudioTrack: true,
      concurrency: jobConfig().renderBrowserTabs,
      offthreadVideoCacheSizeInBytes: CACHE_BYTES, mediaCacheSizeInBytes: CACHE_BYTES,
      chromiumOptions: CHROMIUM, licenseKey: 'free-license', cancelSignal, onBrowserLog, logLevel: 'warn',
      onProgress: ({ progress }) => {
        const pct = Math.min(100, Math.floor(progress * 100));
        if (pct === lastPct) return;
        lastPct = pct;
        input.onProgress?.(pct);
      },
    });
    return layout;
  };
  const isNetworkChange = (err: unknown): boolean => (
    isBrowserNetworkChange(err) || (networkChanged && messagesOf(err).includes('write ECANCELED'))
  );

  let assets: Awaited<ReturnType<typeof startAssetServer>> | null = null;
  try {
    const picture = input.videoPath === null ? null : await pictureFor(input.videoPath, timeline.durationSec, signal);
    const audio = await stereoMix(input.audioPath, input.workDir, signal);
    const panels = picture ? [] : input.scenes.flatMap(scene => {
      if (!scene.panel) return [];
      if (!/^[0-9a-f]{64}$/.test(scene.panel.id)) throw renderError(400, 'Replace the invalid panel image.');
      return [path.join(path.dirname(input.workDir), 'panel-' + scene.panel.id + '.jpg')];
    });
    if (panels.length && panels.length !== input.scenes.length) throw renderError(400, 'Finish illustrating the storyboard before rendering.');
    assets = await (deps.startAssetServerImpl ?? startAssetServer)({ audio, picture: input.videoPath, ...(panels.length ? {panels} : {}) });
    const inputProps = inputFrom({ ...input, timeline }, picture, assets.urls, assets.panels);
    const layout = await attempt(inputProps).catch((err: unknown) => {
      if (stopped || !isNetworkChange(err)) throw err;
      getLogger().warn('the render browser lost its network connection; rendering once more');
      return attempt(inputProps).catch((again: unknown) => {
        if (stopped || !isNetworkChange(again)) throw again;
        throw Object.assign(renderError(503, NETWORK_LOST), { code: 'RENDER_NETWORK_LOST' });
      });
    });
    if (stopped) throw stopped;
    return { masterPath, layout: layoutSamplesFrom(layout, input.frameCount), fonts: fontStatusFrom(layout.fonts), captionLayout: layout };
  } catch (err) {
    await rm(masterPath, { force: true });
    if (stopped) throw stopped;
    throw (err as { safeMessage?: unknown } | null)?.safeMessage === true ? err : redactedError(err);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    await assets?.close();
  }
}
