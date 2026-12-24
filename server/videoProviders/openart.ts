/** OpenArt through its own CLI. Everything it can check for free is checked before the one command that spends credits. */
import { VIDEO_MODELS, type VideoModelOf } from '../../src/utils/wholeVideo';
import type { JobContext } from '../jobs/types';
import { noCreditsError, providerError } from '../providerClient';
import { trackProviderCall } from '../providerLog';
import { ProviderTaskFailed, pollTask, submitPaidTask, type Sleep } from '../providerTasks';
import { notSignedIn, openArtJson, runOpenArt, type OpenArtRunner } from '../openartCli';
import type { PollLimits, VideoProviderClient, VideoRequest } from './types';

const LABEL = 'OpenArt';
const MODE = 'text2video';
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const DONE = new Set(['completed', 'succeeded', 'success']);
const FAILED = new Set(['failed', 'error', 'cancelled', 'canceled', 'rejected', 'expired']);
const REFUSED_OR_LOST = 'OpenArt did not confirm this video, and may have charged credits for it, so it was not retried automatically. Check your OpenArt history before trying again.';

interface ListedModel { id?: unknown; displayName?: unknown; modes?: Record<string, Array<{ mode?: unknown }> | null> }
interface Field { type?: unknown; enum?: unknown[]; minimum?: number; maximum?: number; maxLength?: number }

const normal = (name: unknown): string => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');

/** OpenArt's ids are only listed to signed-in accounts, so a model is found by the name OpenArt shows for it. */
export function findOpenArtModel(models: readonly ListedModel[], label: string): string | null {
  const found = models.find((m) => normal(m.displayName) === normal(label) && Object.values(m.modes ?? {}).some((modes) => modes?.some(({ mode }) => mode === MODE)));
  return typeof found?.id === 'string' && MODEL_ID_RE.test(found.id) ? found.id : null;
}

/** The resolution to ask for (null = the model's default), or a refusal when OpenArt's own limits rule this film out. */
export function checkOpenArtForm(form: Record<string, Field>, request: Pick<VideoRequest, 'seconds' | 'prompt'>, quality: string): { resolution: string | null } | { problem: string } {
  const allows = (field: Field | undefined, value: string | number): boolean => field !== undefined && (!field.enum || field.enum.some((v) => String(v) === String(value)));
  const { duration, aspectRatio, prompt, resolution } = form;
  if (!allows(duration, request.seconds) || request.seconds > (duration.maximum ?? Infinity) || request.seconds < (duration.minimum ?? 0)) return { problem: `OpenArt does not offer ${request.seconds} seconds for this model.` };
  if (!allows(aspectRatio, '9:16')) return { problem: 'OpenArt does not offer vertical video for this model.' };
  if (request.prompt.length > (prompt?.maxLength ?? Infinity)) return { problem: `The scene descriptions are ${request.prompt.length - prompt.maxLength!} characters too long for this model on OpenArt.` };
  return { resolution: allows(resolution, quality) ? quality : null };
}

export function openArtVideo(client: { run?: OpenArtRunner; sleep?: Sleep }, limits: PollLimits): VideoProviderClient {
  const run = client.run ?? runOpenArt;

  async function command(ctx: JobContext, request: VideoRequest): Promise<string[]> {
    const { label, quality } = VIDEO_MODELS[request.model as VideoModelOf<'openart'>];
    const account = await openArtJson<{ credits?: unknown }>(run, ['account'], ctx.signal);
    if (typeof account.credits === 'number' && account.credits <= 0) throw noCreditsError(LABEL);
    const id = findOpenArtModel(await openArtJson<ListedModel[]>(run, ['model', 'list'], ctx.signal), label);
    if (!id) throw providerError(502, `Your OpenArt account does not list ${label}. Choose another model.`, { category: 'rejected', retryable: false });
    const form = await openArtJson<{ jsonSchema?: { properties?: Record<string, Field> } }>(run, ['model', 'form', id, MODE], ctx.signal);
    const checked = checkOpenArtForm(form.jsonSchema?.properties ?? {}, request, quality);
    if ('problem' in checked) throw providerError(502, `${checked.problem} Choose another model.`, { category: 'rejected', retryable: false });
    return [
      'generate', 'video', '--model', id, '--duration', String(request.seconds), '--aspect-ratio', '9:16',
      ...(checked.resolution ? ['--resolution', checked.resolution] : []),
      '--async', '--json', '--no-input', '--yes', '--', request.prompt,
    ];
  }

  async function submit(ctx: JobContext, args: string[]): Promise<unknown> {
    const result = await run(args, { signal: ctx.signal, timeoutMs: 90_000 });
    // The CLI does not say whether a refusal came before or after the charge, so anything else counts as spent.
    if (!result.ok && (result.missing || notSignedIn(result.stderr))) throw providerError(503, 'OpenArt is not signed in on the studio server. Run `openart login` there, then try again.', { category: 'rejected', retryable: false });
    if (!result.ok) throw providerError(502, REFUSED_OR_LOST, { category: 'failed', retryable: false, possiblyAccepted: true });
    try {
      return (JSON.parse(result.stdout) as { historyId?: unknown }).historyId;
    } catch {
      return null;
    }
  }

  async function check(ctx: JobContext, id: string): Promise<string | null> {
    const answer = await trackProviderCall({ provider: 'openart', operation: 'task_status' }, () =>
      openArtJson<{ history?: { status?: unknown; failed_reason?: unknown }; resources?: Array<{ url?: unknown; resourceType?: unknown }> }>(run, ['creation', 'get', id], ctx.signal), () => ({ taskId: id }));
    const status = String(answer.history?.status ?? '').toLowerCase();
    if (FAILED.has(status)) throw new ProviderTaskFailed(String(answer.history?.failed_reason ?? status).slice(0, 80));
    if (!DONE.has(status)) return null;
    const files = (answer.resources ?? []).filter((r): r is { url: string; resourceType?: unknown } => typeof r.url === 'string');
    const file = files.find((r) => /video/i.test(String(r.resourceType))) ?? files.find((r) => /\.mp4(?:$|\?)/i.test(r.url)) ?? files[0];
    if (!file) throw new ProviderTaskFailed('no_video');
    return file.url;
  }

  return {
    async make(ctx, buy) {
      let id = ctx.job.providerTaskId;
      if (!id) {
        const request = await buy();
        const args = await command(ctx, request);
        id = await submitPaidTask(ctx, 'openart', LABEL, ID_RE, () => trackProviderCall({ provider: 'openart', operation: 'text_to_video', model: request.model }, () => submit(ctx, args)));
      }
      const taskId = id;
      await ctx.setStep('processing');
      return { url: await pollTask(ctx, () => check(ctx, taskId), { ...limits, sleep: client.sleep }) };
    },
    // The CLI cannot stop a generation.
    cancel: async () => {},
  };
}
