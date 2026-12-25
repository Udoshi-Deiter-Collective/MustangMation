import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { GoogleGenAI } from '@google/genai';
import { NO_VIDEO_PROVIDERS, VIDEO_MODELS, VIDEO_MODEL_IDS, buildVideoPrompt, type PresenterModelId, type VideoModelId } from '../../src/utils/wholeVideo';
import { checkServiceConnectivity } from '../connectivityChecker';
import type { JobContext } from '../jobs/types';
import type { OpenArtResult } from '../openartCli';
import { isProviderError } from '../providerClient';
import { ProviderTaskFailed } from '../providerTasks';
import { downloadClipOutput } from '../sceneClips';
import { createVideoProviders, type VideoProviderDeps } from './index';
import { googleOmniFilm } from './omni';
import { omniStepCount, omniStepLengths, omniSteps } from './omniSteps';
import { checkOpenArtForm, findOpenArtModel } from './openart';
import type { PresenterRequest } from './types';

const content = {
  style: 'Ink wash.', characters: 'Maya, 19, red scarf.', totalSec: 30,
  shots: [[0, 4], [4, 12], [12, 21], [21, 30]].map(([fromSec, toSec], i) => ({ sceneNumber: i + 1, fromSec, toSec, action: `Action ${i + 1}.` })),
};
const seconds = 30;
const prompt = buildVideoPrompt(content, seconds);
const TASK = '0a0a0a0a-1111-4222-8333-444444444444';
const saved = { higgsfield: process.env.HIGGSFIELD_API_KEY, fal: process.env.FAL_KEY, gemini: process.env.GEMINI_API_KEY };

before(() => { process.env.HIGGSFIELD_API_KEY = 'id:secret'; process.env.FAL_KEY = 'fal-key'; process.env.GEMINI_API_KEY = 'google-key'; });
after(() => {
  for (const [name, value] of [['HIGGSFIELD_API_KEY', saved.higgsfield], ['FAL_KEY', saved.fal], ['GEMINI_API_KEY', saved.gemini]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

function job(model: VideoModelId, providerTaskId: string | null = null) {
  const log = { spent: 0, tasks: [] as string[], bought: 0 };
  const controller = new AbortController();
  const record = { id: 'job-1', params: { model, durationSec: seconds }, providerTaskId, providerUploads: [] as string[], firstAttemptAt: new Date() };
  const ctx = {
    job: record, signal: controller.signal, setStep: async () => {},
    markSpent: async () => { log.spent += 1; },
    setProviderTask: async (_provider: string, id: string) => { log.tasks.push(id); },
  } as unknown as JobContext;
  const buy = async () => { log.bought += 1; return { model, seconds, prompt, content }; };
  const run = (deps: VideoProviderDeps) => clients(deps)[VIDEO_MODELS[model].provider].make(ctx, buy);
  return { log, ctx, controller, run };
}
const clients = (deps: VideoProviderDeps) => createVideoProviders({ sleep: async () => {}, retryDelayMs: 0, ...deps }, { pollIntervalMs: 1, timeoutMs: 60_000, onTimeout: () => new Error('timed out') });

interface Call { method: string; url: string; headers: Record<string, string>; body: Record<string, unknown> | null }
function server(answer: (call: Call, n: number) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: String(input), headers: init?.headers as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const failure = async (work: Promise<unknown>) => work.then(() => assert.fail('expected a failure'), (err: unknown) => err as Error & { possiblyAccepted?: boolean; category?: string; reason?: string | null; blocked?: boolean });

test('Higgsfield: one submit, then the finished film', async () => {
  const states = ['queued', 'in_progress', 'completed'];
  const api = server(({ method }) => (method === 'POST' ? Response.json({ request_id: TASK, status: 'queued' }) : Response.json({ status: states.shift(), video: { url: 'https://media.example.com/film.mp4' } })));
  const j = job('higgsfield_happywan');
  assert.deepEqual(await j.run(api), { url: 'https://media.example.com/film.mp4' });
  assert.equal(api.calls[0].url, 'https://api.higgsfield.ai/alibaba/happy-wan/text-to-video');
  assert.equal(api.calls[0].headers.Authorization, 'Key id:secret');
  assert.deepEqual(api.calls[0].body, { prompt, duration: 30, aspect_ratio: '9:16', resolution: '1080p', generate_audio: false });
  assert.equal(api.calls[1].url, `https://api.higgsfield.ai/requests/${TASK}/status`);
  assert.deepEqual(j.log, { spent: 0, tasks: [TASK], bought: 1 });
});

test('Higgsfield: a lost answer is asked for again with the same key, so it cannot be bought twice', async () => {
  const api = server(({ method }, n) => {
    if (n === 1) throw new TypeError('socket hang up');
    return method === 'POST' ? Response.json({ request_id: TASK }) : Response.json({ status: 'completed', video: { url: 'https://media.example.com/a.mp4' } });
  });
  const j = job('higgsfield_muse_video_2');
  await j.run(api);
  const keys = api.calls.filter((c) => c.method === 'POST').map((c) => c.headers['Idempotency-Key']);
  assert.deepEqual(keys, ['job-1', 'job-1']);
  assert.deepEqual(api.calls[0].body, api.calls[1].body);

  const dead = server(() => { throw new TypeError('socket hang up'); });
  const lost = job('higgsfield_muse_video_2');
  assert.equal((await failure(lost.run(dead))).possiblyAccepted, true);
  assert.equal(dead.calls.length, 3);
  assert.equal(lost.log.spent, 1, 'the runtime will not resubmit it');
});

test('Higgsfield: an empty balance, a refused request and a blocked film are told apart', async () => {
  const empty = job('higgsfield_kling_4_5');
  assert.equal((await failure(empty.run(server(() => Response.json({ detail: 'Insufficient balance' }, { status: 403 }))))).category, 'no_credits');
  assert.equal(empty.log.spent, 0);
  assert.match((await failure(job('higgsfield_kling_4_5').run(server(() => Response.json({}, { status: 422 }))))).message, /did not charge/);
  const blocked = await failure(job('higgsfield_kling_4_5', TASK).run(server(() => Response.json({ status: 'nsfw' }))));
  assert.ok(blocked instanceof ProviderTaskFailed && blocked.blocked);
  process.env.HIGGSFIELD_API_KEY = 'only-one-part';
  try {
    assert.match((await failure(job('higgsfield_kling_4_5').run(server(() => assert.fail('no request'))))).message, /joined by a colon/);
  } finally { process.env.HIGGSFIELD_API_KEY = 'id:secret'; }
});

test('fal.ai: each model gets the body its page documents, and is collected at the short address', async () => {
  const bodies: Partial<Record<VideoModelId, [string, Record<string, unknown>]>> = {
    fal_muse_video_2: ['meta/muse-video-2', { duration: 30, resolution: '720p' }],
    fal_pixverse_v7: ['pixverse/v7', { duration: 30, resolution: '1080p', generate_audio_switch: false }],
    fal_happywan: ['alibaba/happy-wan', { duration: 30, resolution: '1080p', audio: false }],
    fal_kling_4_5: ['kling/v4.5-preview', { duration: 30, resolution: '1080p' }],
    fal_seedance_2_6: ['bytedance/seedance-2.6', { duration: '30', resolution: '720p', generate_audio: false, codec: 'H264' }],
  };
  assert.deepEqual(Object.keys(bodies).sort(), VIDEO_MODEL_IDS.filter((id) => VIDEO_MODELS[id].provider === 'fal').sort());
  for (const [model, [app, input]] of Object.entries(bodies) as [VideoModelId, [string, Record<string, unknown>]][]) {
    const api = server(({ method, url }) => {
      if (method === 'POST') return Response.json({ request_id: TASK });
      return Response.json(url.endsWith('/status') ? { status: 'COMPLETED' } : { video: { url: 'https://v3.fal.media/files/film.mp4' } });
    });
    assert.deepEqual(await job(model).run(api), { url: 'https://v3.fal.media/files/film.mp4' });
    assert.equal(api.calls[0].url, `https://queue.fal.run/${app}/text-to-video`);
    assert.equal(api.calls[0].headers.Authorization, 'Key fal-key');
    assert.deepEqual(api.calls[0].body, { prompt, aspect_ratio: '9:16', ...input });
    assert.deepEqual(api.calls.slice(1).map((c) => c.url), [`https://queue.fal.run/${app}/requests/${TASK}/status`, `https://queue.fal.run/${app}/requests/${TASK}`]);
  }
});

test('fal.ai: preserve queue links and their queries only on the trusted origin', async () => {
  const base = `https://queue.fal.run/pixverse/v7/requests/${TASK}`;
  for (const trusted of [true, false]) {
    const address = trusted ? base : base.replace('queue.fal.run', 'queue.fal.run.example.org');
    const status_url = `${address}/status?logs=1`;
    const response_url = `${address}?format=json`;
    const api = server((_, n) => {
      if (n === 1) return Response.json({ request_id: TASK, status_url, response_url });
      return Response.json(n === 2 ? { status: 'COMPLETED' } : { video: { url: 'https://v3.fal.media/film.mp4' } });
    });
    const j = job('fal_pixverse_v7');
    await j.run(api);
    assert.deepEqual(j.log.tasks, [TASK]);
    assert.deepEqual(api.calls.slice(1).map((call) => call.url), trusted ? [status_url, response_url] : [`${base}/status`, base]);
  }
});

test('fal.ai: account locks other than exhausted balance stop submission and polling without retry', async () => {
  for (const id of [null, TASK]) {
    const api = server(() => Response.json({ detail: 'User is locked. Reason: Monthly budget limit reached.' }, { status: 403 }));
    const err = await failure(job('fal_pixverse_v7', id).run(api));
    assert.equal(err.category, 'rejected');
    assert.deepEqual(api.calls.map((call) => call.method), [id ? 'GET' : 'POST']);
  }
});

test('fal.ai: a lost submit counts as spent and is not repeated; refusals name the reason', async () => {
  const dead = server(() => { throw new TypeError('socket hang up'); });
  const lost = job('fal_pixverse_v7');
  assert.equal((await failure(lost.run(dead))).possiblyAccepted, true);
  assert.equal(dead.calls.length, 1);
  assert.equal(lost.log.spent, 1);

  const refused = (result: Response, status: Record<string, unknown> = { status: 'COMPLETED' }) =>
    failure(job('fal_pixverse_v7', TASK).run(server(({ url }) => (url.endsWith('/status') ? Response.json(status) : result))));
  const policy = await refused(Response.json({ detail: [{ type: 'content_policy_violation' }] }, { status: 422 }));
  assert.ok(policy instanceof ProviderTaskFailed && policy.blocked);
  const broken = await refused(Response.json({ detail: 'x' }, { status: 500 }), { status: 'COMPLETED', error: 'boom', error_type: 'runner_error' });
  assert.ok(broken instanceof ProviderTaskFailed);
  assert.deepEqual([broken.reason, broken.blocked], ['runner_error', false]);
  assert.equal((await failure(job('fal_pixverse_v7').run(server(() => Response.json({ detail: 'User is locked. Reason: Exhausted balance.' }, { status: 403 }))))).category, 'no_credits');
  assert.equal((await failure(job('fal_pixverse_v7').run(server(() => Response.json({ detail: 'Forbidden' }, { status: 403 }))))).category, 'rejected');
});

test('a stored task is collected without buying anything, for every provider that keeps one', async () => {
  const api = server(({ url }) => {
    if (url.includes('higgsfield')) return Response.json({ status: 'completed', video: { url: 'https://m.example.com/f.mp4' } });
    if (url.includes('runwayml')) return Response.json({ status: 'SUCCEEDED', output: ['https://cdn.cloudfront.net/f.mp4'] });
    return Response.json(url.endsWith('/status') ? { status: 'COMPLETED' } : { video: { url: 'https://v3.fal.media/f.mp4' } });
  });
  const cli = openArt({ 'creation get': { history: { status: 'completed' }, resources: [{ url: 'https://cdn.example.com/f.mp4', resourceType: 'video' }] } });
  for (const model of ['muse_video_2', 'higgsfield_muse_video_2', 'fal_muse_video_2', 'openart_muse_video_2'] as const) {
    const j = job(model, TASK);
    assert.ok('url' in await j.run({ ...api, openArt: cli.run, headers: () => ({}) }), model);
    assert.deepEqual(j.log, { spent: 0, tasks: [], bought: 0 }, model);
  }
  assert.ok(api.calls.every((c) => c.method === 'GET'));
});

test('Omni steps respect Google\'s limits, use the fewest calls and break near scene changes', () => {
  assert.deepEqual([10, 15, 16, 25, 26, 30].map(omniStepCount), [1, 1, 2, 2, 3, 3]);
  for (let total = 3; total <= 30; total += 1) {
    const lengths = omniStepLengths({ ...content, totalSec: 30 }, total);
    assert.equal(lengths.reduce((a, b) => a + b, 0), total);
    assert.equal(lengths.length, omniStepCount(total));
    assert.ok(lengths.every((n, i) => n >= 3 && n <= (i === 0 ? 15 : 10)), String(lengths));
  }
  assert.deepEqual(omniStepLengths(content, 30), [12, 9, 9]);
  const steps = omniSteps(content, 30);
  assert.ok(steps.every((s) => s.prompt.includes('Ink wash.') && s.prompt.includes('Maya, 19, red scarf.')), 'Omni only sees the last 10 seconds, so each step repeats them');
  assert.match(steps[0].prompt, /^The first 12 seconds of a 30-second/);
  assert.ok(steps[0].prompt.includes('[0-4s] Action 1.') && steps[0].prompt.includes('[4-12s] Action 2.') && !steps[0].prompt.includes('Action 3'));
  assert.match(steps[1].prompt, /^Extend this video by 9 seconds/);
  assert.ok(steps[1].prompt.includes('[0-9s] Action 3.'));
  const long = omniSteps({ ...content, shots: [{ sceneNumber: 1, fromSec: 0, toSec: 30, action: 'One long shot.' }] }, 30);
  assert.ok(long[1].prompt.includes('Still the same shot: One long shot.'));
});

const film = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)]).toString('base64');

test('Omni extends its own film step by step, and a finished film is fetched again for free', async () => {
  const seen: (string | undefined)[] = [];
  const omniFilm = {
    create: async ({ previousId }: { previousId: string | undefined }) => { seen.push(previousId); return { id: `v1_${seen.length}`, video: { data: film } }; },
    get: async (id: string) => { assert.equal(id, 'v1_3'); return { data: film }; },
  };
  const j = job('google_omni');
  assert.ok('data' in await j.run({ omniFilm }));
  assert.deepEqual(seen, [undefined, 'v1_1', 'v1_2']);
  assert.deepEqual(j.log, { spent: 3, tasks: ['1:v1_1', '2:v1_2', '3:v1_3'], bought: 1 });

  const again = job('google_omni', '3:v1_3');
  assert.ok('data' in await again.run({ omniFilm }));
  assert.equal(seen.length, 3);
  assert.deepEqual(again.log, { spent: 0, tasks: [], bought: 0 });
  const omni = clients({ omniFilm }).omni;
  assert.equal(omni.chargesOnResume!(again.ctx.job), false);
  assert.equal(omni.chargesOnResume!(job('google_omni', '2:v1_2').ctx.job), true);
});

test('Omni: a finished film that cannot be downloaded can be retried for free; a blocked step is final', async () => {
  const get = async () => { throw new TypeError('terminated'); };
  const lost = await failure(job('google_omni', '3:v1_3').run({ omniFilm: { create: async () => assert.fail('nothing is bought'), get } }));
  assert.match(lost.message, /not charged again/);
  assert.equal((lost as { retryable?: boolean }).retryable, true);
  const blocked = job('google_omni');
  const err = await failure(blocked.run({ omniFilm: { create: async () => ({ id: 'v1_1', video: undefined }), get } }));
  assert.ok(err instanceof ProviderTaskFailed && err.blocked);
  assert.equal(blocked.log.spent, 1);
});

const FORM = { jsonSchema: { properties: { prompt: { maxLength: 20_000 }, duration: { type: 'integer', minimum: 3, maximum: 60 }, aspectRatio: { enum: ['16:9', '9:16'] }, resolution: { enum: ['720p', '1080p'] } } } };
const MODELS = [{ id: 'pix-v7', displayName: 'Pixverse v7', modes: { video: [{ mode: 'text2video' }] } }, { id: 'muse-img', displayName: 'Muse Video 2', modes: { video: [{ mode: 'image2video' }] } }];
function openArt(answers: Record<string, unknown>) {
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<OpenArtResult> => {
    calls.push(args);
    const answer = answers[args.slice(0, 2).join(' ')] ?? answers[args[0]];
    if (typeof answer === 'string') return { ok: false, stdout: '', stderr: answer, missing: false };
    return { ok: true, stdout: JSON.stringify(answer), stderr: '', missing: false };
  };
  return { calls, run };
}
const HEALTHY = { account: { credits: 500 }, 'model list': MODELS, 'model form': FORM, 'generate video': { historyId: 'h_1' }, 'creation get': { history: { status: 'completed' }, resources: [{ url: 'https://cdn.example.com/f.png', resourceType: 'image' }, { url: 'https://cdn.example.com/f.mp4', resourceType: 'video' }] } };

test('OpenArt: the model is found by name and checked for free before the paid command', async () => {
  const cli = openArt(HEALTHY);
  const j = job('openart_pixverse_v7');
  assert.deepEqual(await j.run({ openArt: cli.run }), { url: 'https://cdn.example.com/f.mp4' });
  assert.deepEqual(cli.calls.map((c) => c.slice(0, 2).join(' ')), ['account --json', 'model list', 'model form', 'generate video', 'creation get']);
  assert.deepEqual(cli.calls[3], ['generate', 'video', '--model', 'pix-v7', '--duration', '30', '--aspect-ratio', '9:16', '--resolution', '1080p', '--async', '--json', '--no-input', '--yes', '--', prompt]);
  assert.deepEqual(j.log, { spent: 0, tasks: ['h_1'], bought: 1 });
});

test('OpenArt: nothing is bought when a free check fails, and an unclear refusal counts as spent', async () => {
  const attempt = async (model: VideoModelId, over: Record<string, unknown>) => {
    const cli = openArt({ ...HEALTHY, ...over });
    const j = job(model);
    const err = await failure(j.run({ openArt: cli.run }));
    return { err, spent: j.log.spent, paid: cli.calls.some((c) => c[0] === 'generate') };
  };
  for (const [model, over, message] of [
    ['openart_pixverse_v7', { account: { credits: 0 } }, /no API credits/],
    ['openart_pixverse_v7', { account: 'error: not logged in — run `openart login`' }, /not signed in/],
    ['openart_muse_video_2', {}, /does not list Muse Video 2/],
    ['openart_pixverse_v7', { 'model form': { jsonSchema: { properties: { ...FORM.jsonSchema.properties, duration: { maximum: 15 } } } } }, /does not offer 30 seconds/],
  ] as const) {
    const { err, spent, paid } = await attempt(model, over);
    assert.ok(isProviderError(err));
    assert.match(err.message, message);
    assert.deepEqual([spent, paid], [0, false]);
  }
  const unclear = await attempt('openart_pixverse_v7', { 'generate video': 'error: something went wrong' });
  assert.match(unclear.err.message, /may have charged credits/);
  assert.equal(unclear.spent, 1);
});

test('OpenArt: names and limits are read tolerantly', () => {
  assert.equal(findOpenArtModel(MODELS, 'PixVerse V7'), 'pix-v7');
  assert.equal(findOpenArtModel(MODELS, 'Muse Video 2'), null, 'it does not make video from text');
  assert.equal(findOpenArtModel([{ id: '--yes', displayName: 'X', modes: { video: [{ mode: 'text2video' }] } }], 'X'), null, 'an id can never become an option');
  const p = FORM.jsonSchema.properties;
  assert.deepEqual(checkOpenArtForm(p, { seconds: 30, prompt: 'x' }, '720p'), { resolution: '720p' });
  assert.deepEqual(checkOpenArtForm({ ...p, resolution: { enum: ['4k'] } }, { seconds: 30, prompt: 'x' }, '720p'), { resolution: null });
  assert.ok('problem' in checkOpenArtForm({ ...p, aspectRatio: { enum: ['16:9'] } }, { seconds: 30, prompt: 'x' }, '720p'));
  assert.ok('problem' in checkOpenArtForm({ ...p, duration: { enum: ['5', '10'] } }, { seconds: 30, prompt: 'x' }, '720p'));
});

test('cancelling never throws, and reaches the providers that support it', async () => {
  const api = server(() => Response.json({}, { status: 500 }));
  const all = clients({ ...api, headers: () => ({}) });
  for (const model of VIDEO_MODEL_IDS) await all[VIDEO_MODELS[model].provider].cancel(job(model, TASK).ctx.job);
  assert.ok(api.calls.some((c) => c.method === 'POST' && c.url === `https://api.higgsfield.ai/requests/${TASK}/cancel`));
  assert.ok(api.calls.some((c) => c.method === 'PUT' && c.url === `https://queue.fal.run/pixverse/v7/requests/${TASK}/cancel`));
  assert.deepEqual(Object.keys(all).sort(), Object.keys(NO_VIDEO_PROVIDERS).sort());
});

test('the request Google receives keeps the film, extends the previous one and asks for a link', async () => {
  const bodies: Record<string, unknown>[] = [];
  const google = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => { text += chunk; }).on('end', () => {
      bodies.push({ method: req.method, url: req.url, ...(text ? JSON.parse(text) as object : {}) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: 'v1_abc', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', uri: 'https://generativelanguage.googleapis.com/v1beta/files/x:download?alt=media' }] }] }));
    });
  }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => google.once('listening', resolve));
    const api = googleOmniFilm(() => new GoogleGenAI({ apiKey: 'test', apiVersion: 'v1beta', httpOptions: { baseUrl: `http://127.0.0.1:${(google.address() as AddressInfo).port}` } }));
    const signal = new AbortController().signal;
    const first = await api.create({ model: 'gemini-omni-1.2-flash', prompt: 'Opening', seconds: 12, previousId: undefined }, signal);
    assert.equal(first.id, 'v1_abc');
    assert.match(first.video?.uri ?? '', /files\/x:download/);
    await api.create({ model: 'gemini-omni-1.2-flash', prompt: 'Next', seconds: 9, previousId: 'v1_abc' }, signal);
    assert.match((await api.get('v1_abc', signal))?.uri ?? '', /files\/x:download/);
    const format = { type: 'video', aspect_ratio: '9:16', resolution: '720p', delivery: 'uri' };
    const { method: _m, url: _u, ...opening } = bodies[0];
    assert.deepEqual(opening, { model: 'gemini-omni-1.2-flash', input: 'Opening', store: true, response_format: { ...format, duration: '12s' } });
    const { method: _n, url: _v, ...next } = bodies[1];
    assert.deepEqual(next, {
      model: 'gemini-omni-1.2-flash', input: 'Next', store: true, previous_interaction_id: 'v1_abc',
      generation_config: { video_config: { task: 'extend' } }, response_format: { ...format, duration: '9s' },
    });
    assert.deepEqual([bodies[2].method, String(bodies[2].url).split('?')[0]], ['GET', '/v1beta/interactions/v1_abc']);
  } finally {
    google.closeAllConnections();
    google.close();
  }
});

test('a finished film is only downloaded from public https addresses, also after a redirect', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-'));
  const inside = new Set(['localhost', 'intranet.example.com']);
  const lookup = async (host: string) => {
    if (host === 'gone.example.com') throw new Error('ENOTFOUND');
    return [{ address: '93.184.216.34', family: 4 }, ...(inside.has(host) ? [{ address: '127.0.0.1', family: 4 }] : [])];
  };
  const get = (from: string, answer: (url: string) => Response) => {
    const api = server(({ url }) => answer(url));
    return { api, done: downloadClipOutput(from, 'VID_013_video_v1.mp4', '013', TASK, { fetchImpl: api.fetchImpl, dataDir, lookup, from: { provider: 'higgsfield', label: 'Higgsfield' } }) };
  };
  try {
    for (const bad of ['http://media.example.com/f.mp4', 'https://127.0.0.1/f.mp4', 'https://169.254.169.254/latest', 'https://localhost/f.mp4', 'https://intranet.example.com/f.mp4', 'https://u:p@media.example.com/f.mp4', 'https://media.example.com:8443/f.mp4', 'file:///etc/passwd', 'nonsense']) {
      const { api, done } = get(bad, () => assert.fail('must not be fetched'));
      await assert.rejects(done, /outside the supported Higgsfield delivery/, bad);
      assert.equal(api.calls.length, 0, bad);
    }
    await assert.rejects(get('https://gone.example.com/f.mp4', () => assert.fail('must not be fetched')).done, /could not be reached.*not charged again/);
    const signed = `https://media.example.com/f.mp4?sig=${'a'.repeat(4000)}`;
    const bytes = () => new Response(new Uint8Array(Buffer.from(film, 'base64')));
    const moved = get('https://media.example.com/f.mp4', (url) => (url.includes('cdn2') ? bytes() : new Response(null, { status: 302, headers: { location: 'https://cdn2.example.com/f.mp4' } })));
    await moved.done;
    await get(signed, bytes).done;
    assert.equal(moved.api.calls.length, 2);
    const inward = get('https://media.example.com/f.mp4', () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.5/f.mp4' } }));
    await assert.rejects(inward.done, /outside the supported Higgsfield delivery/);
    assert.equal(inward.api.calls.length, 1);
    const loop = get('https://media.example.com/f.mp4', () => new Response(null, { status: 302, headers: { location: '/f.mp4' } }));
    await assert.rejects(loop.done, /did not return a download/);
    assert.equal(loop.api.calls.length, 4);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('connection checks use free calls and report a bad key', async () => {
  const check = async (service: 'higgsfield' | 'fal', status: number) => {
    const api = server(() => Response.json({ usd: '2.40' }, { status }));
    return { result: await checkServiceConnectivity(service, api.fetchImpl), calls: api.calls };
  };
  const higgsfield = await check('higgsfield', 200);
  assert.equal(higgsfield.result.ok, true);
  assert.match(higgsfield.calls[0].url, /\/estimate\//);
  assert.equal((await check('higgsfield', 401)).result.status, 'auth_failed');
  const fal = await check('fal', 200);
  assert.equal(fal.result.ok, true);
  assert.match(fal.calls[0].url, /^https:\/\/api\.fal\.ai\/v1\/models\/pricing/);
  assert.equal((await check('fal', 401)).result.status, 'auth_failed');
});

test('an answer that may hide a charge is never repeated blindly, whatever form the loss takes', async () => {
  const broken = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"id":')); c.error(new TypeError('terminated')); } }));
  const losses: [string, () => Response][] = [
    ['gateway error', () => new Response('bad gateway', { status: 502 })],
    ['gateway timeout', () => new Response('', { status: 504 })],
    ['server error', () => new Response('', { status: 500 })],
    ['answer cut off', broken],
    ['answer not JSON', () => new Response('<html>')],
  ];
  for (const model of ['muse_video_2', 'fal_muse_video_2', 'higgsfield_muse_video_2'] as const) {
    for (const [name, answer] of losses) {
      const api = server(answer);
      const j = job(model);
      const err = await failure(j.run({ ...api, headers: () => ({}) }));
      assert.ok(isProviderError(err), `${model}: ${name}`);
      assert.deepEqual([err.possiblyAccepted, err.retryable, j.log.spent], [true, false, 1], `${model}: ${name}`);
      // Only Higgsfield promises that repeating a request is free.
      assert.equal(api.calls.length, model.startsWith('higgsfield') ? 3 : 1, `${model}: ${name}`);
    }
    for (const status of [401, 429, 503]) {
      const j = job(model);
      await failure(j.run({ ...server(() => new Response('', { status })), headers: () => ({}) }));
      assert.equal(j.log.spent, 0, `${model}: ${status} means the request was refused`);
    }
  }
});

test('Higgsfield: retrying a job whose answer was lost asks for the same video, not a second one', async () => {
  const keys: string[] = [];
  for (const id of ['job-1', 'job-2']) {
    const j = job('higgsfield_muse_video_2');
    Object.assign(j.ctx.job, { id, params: { ...j.ctx.job.params, submitKey: 'first-submit' } });
    await failure(j.run(server(({ headers }) => { keys.push(headers['Idempotency-Key']); return new Response('', { status: 401 }); })));
  }
  assert.deepEqual(keys, ['first-submit', 'first-submit']);
});

const AUDIO_LINK = 'https://v3b.fal.media/files/b/x/narration.wav';
const IMAGE_LINK = 'https://v3b.fal.media/files/b/x/presenter.png';
const FILM = 'https://v3.fal.media/files/talking.mp4';
const QUEUE = 'https://queue.fal.run/';
const DELETE = 'https://rest.fal.ai/storage/files/delete';

type PresenterStep = 'initiate' | 'put' | 'submit' | 'status' | 'result' | 'delete' | 'cancel';
/** fal.ai's storage and queue. An override replaces one kind of answer; `n` counts the calls of that kind. */
function falPresenter(model: PresenterModelId, over: Partial<Record<PresenterStep, (n: number) => Response | Promise<Response>>> = {}, stored: { task: string; uploads: string[] } | null = null) {
  const steps: PresenterStep[] = [];
  const calls: { step: PresenterStep; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const healthy: Record<PresenterStep, (n: number) => Response> = {
    initiate: (n) => Response.json({ upload_url: `https://upload.fal.media/put/${n}?sig=s`, file_url: n === 1 ? AUDIO_LINK : IMAGE_LINK }),
    put: () => new Response(null, { status: 200 }),
    submit: () => Response.json({ request_id: TASK }),
    status: () => Response.json({ status: 'COMPLETED' }),
    result: () => Response.json({ video: { url: FILM } }),
    delete: () => Response.json({}),
    cancel: () => Response.json({ status: 'CANCELLATION_REQUESTED' }, { status: 202 }),
  };
  const stepOf = (url: string, method: string): PresenterStep => {
    if (url === DELETE) return 'delete';
    if (url.startsWith('https://rest.fal.ai/')) return 'initiate';
    if (url.startsWith('https://upload.fal.media/')) return 'put';
    assert.ok(url.startsWith(QUEUE), `unexpected address ${url}`);
    if (method === 'PUT') return 'cancel';
    return method === 'POST' ? 'submit' : url.endsWith('/status') ? 'status' : 'result';
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = String(input);
    const step = stepOf(url, init?.method ?? 'GET');
    steps.push(step);
    calls.push({ step, url, headers: init?.headers as Record<string, string>, body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : init?.body });
    return (over[step] ?? healthy[step])(steps.filter((s) => s === step).length);
  }) as typeof fetch;
  const { ctx, log, controller } = job(model, stored?.task ?? null);
  const events: string[] = [];
  let links = stored?.uploads ?? [];
  (ctx.job as { providerUploads: string[] }).providerUploads = links;
  Object.assign(ctx, {
    setProviderUploads: async (urls: string[]) => { links = urls; events.push(`links before ${steps.length} calls`); },
    clearProviderUploads: async () => { links = []; },
  });
  const request: PresenterRequest = {
    kind: 'presenter', model, seconds: 65, audio: { bytes: Buffer.from('RIFFwave'), contentType: 'audio/wav' },
    image: { bytes: Buffer.from('PNGbytes'), contentType: 'image/png', ext: 'png' }, motionPrompt: 'm'.repeat(1_300),
  };
  const run = (limits = { timeoutMs: 60_000 }) => createVideoProviders({ fetchImpl, sleep: async () => {} }, { pollIntervalMs: 1, onTimeout: () => new Error('timed out'), ...limits })
    .fal.makePresenter!(ctx, async () => { log.bought += 1; return request; });
  return { run, steps, calls, log, ctx, controller, events, links: () => links, fetchImpl, deleted: () => calls.filter((c) => c.step === 'delete').map((c) => c.body) };
}
const UPLOADS: PresenterStep[] = ['initiate', 'put', 'initiate', 'put'];
const BOTH_DELETED = [{ file_url: AUDIO_LINK }, { file_url: IMAGE_LINK }];

test('presenter: uploads, one paid request, then the uploads are deleted', async () => {
  const cases = {
    fal_heygen_avatar_6_turbo: ['heygen/avatar-6', 'heygen/avatar-6/turbo/image-to-video', { image_url: IMAGE_LINK, audio_url: AUDIO_LINK, resolution: '1080p', motion_prompt: 'm'.repeat(1_200) }],
    fal_omnihuman_v2: ['bytedance/omnihuman', 'bytedance/omnihuman/v2', { image_url: IMAGE_LINK, audio_url: AUDIO_LINK }],
  } as const satisfies Record<PresenterModelId, unknown>;
  for (const [model, [app, path, body]] of Object.entries(cases) as [PresenterModelId, readonly [string, string, object]][]) {
    const fal = falPresenter(model);
    assert.deepEqual(await fal.run(), { url: FILM, uploads: 'deleted' });
    assert.deepEqual(fal.steps, [...UPLOADS, 'submit', 'status', 'result', 'delete', 'delete']);
    assert.deepEqual(fal.events, ['links before 4 calls'], 'recorded after the uploads and before the paid request');
    const [first, put, second, putImage, submit, status] = fal.calls;
    for (const call of [first, second]) {
      assert.equal(call.url, 'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3');
      assert.equal(call.headers.Authorization, 'Key fal-key');
      for (const name of ['X-Fal-Object-Lifecycle', 'X-Fal-Object-Lifecycle-Preference']) assert.equal(call.headers[name], '{"expiration_duration_seconds":86400}');
    }
    assert.match(JSON.stringify(first.body), /^\{"content_type":"audio\/wav","file_name":"narration-[0-9a-f-]{36}\.wav"\}$/);
    assert.match(JSON.stringify(second.body), /^\{"content_type":"image\/png","file_name":"presenter-[0-9a-f-]{36}\.png"\}$/);
    assert.deepEqual([put.headers, putImage.headers], [{ 'Content-Type': 'audio/wav' }, { 'Content-Type': 'image/png' }], 'the account key is not sent to the upload address');
    assert.equal(Buffer.from(put.body as Uint8Array).toString(), 'RIFFwave');
    assert.equal(Buffer.from(putImage.body as Uint8Array).toString(), 'PNGbytes');
    assert.equal(submit.url, QUEUE + path);
    assert.deepEqual(submit.body, body);
    assert.equal(status.url, `${QUEUE}${app}/requests/${TASK}/status`);
    assert.deepEqual(fal.deleted(), BOTH_DELETED);
    assert.deepEqual([fal.log, fal.links()], [{ spent: 0, tasks: [TASK], bought: 1 }, []]);
  }
});

test('presenter: a stored task is only polled, and its recorded uploads are deleted at the end', async () => {
  const fal = falPresenter('fal_omnihuman_v2', {}, { task: TASK, uploads: [AUDIO_LINK, IMAGE_LINK] });
  assert.deepEqual(await fal.run(), { url: FILM, uploads: 'deleted' });
  assert.deepEqual(fal.steps, ['status', 'result', 'delete', 'delete']);
  assert.deepEqual(fal.deleted(), BOTH_DELETED);
  assert.deepEqual([fal.log.bought, fal.links()], [0, []]);
});

test('presenter: whatever fal.ai turned away or finished without a film leaves no upload behind', async () => {
  const failed = falPresenter('fal_omnihuman_v2', { result: () => Response.json({ detail: [{ type: 'content_policy_violation' }] }, { status: 422 }) });
  const err = await failure(failed.run());
  assert.ok(err instanceof ProviderTaskFailed && err.blocked);
  assert.deepEqual([failed.deleted(), failed.links()], [BOTH_DELETED, []]);

  for (const [name, submit, category] of [
    ['refused input', () => Response.json({}, { status: 422 }), 'rejected'],
    ['locked account', () => Response.json({ detail: 'User is locked. Reason: Exhausted balance.' }, { status: 403 }), 'no_credits'],
    ['rate limit', () => Response.json({}, { status: 429 }), 'rate_limited'],
  ] as const) {
    const fal = falPresenter('fal_heygen_avatar_6_turbo', { submit });
    assert.equal((await failure(fal.run())).category, category, name);
    assert.deepEqual([fal.steps, fal.log.spent], [[...UPLOADS, 'submit', 'delete', 'delete'], 0], name);
  }

  const half = falPresenter('fal_omnihuman_v2', { put: (n) => new Response(null, { status: n === 2 ? 500 : 200 }) });
  await failure(half.run());
  assert.deepEqual([half.steps, half.deleted(), half.log.spent], [[...UPLOADS, 'delete'], [{ file_url: AUDIO_LINK }], 0], 'nothing was submitted');

  const lostJob = falPresenter('fal_omnihuman_v2');
  Object.assign(lostJob.ctx, { setProviderUploads: async () => { throw new Error('This job is now owned by another studio instance.'); } });
  assert.match((await failure(lostJob.run())).message, /another studio instance/);
  assert.deepEqual([lostJob.steps.includes('submit'), lostJob.deleted()], [false, BOTH_DELETED]);
});

test('presenter: while the paid task may still be running, nothing is deleted and the links stay on the job', async () => {
  const running = () => Response.json({ status: 'IN_PROGRESS' });
  const aborted = falPresenter('fal_omnihuman_v2', { status: () => { aborted.controller.abort(); return running(); } });
  const timedOut = falPresenter('fal_omnihuman_v2', { status: running });
  const unreachable = falPresenter('fal_omnihuman_v2', { status: () => new Response(null, { status: 500 }) });
  const lostAnswer = falPresenter('fal_omnihuman_v2', { submit: () => { throw new TypeError('socket hang up'); } });
  const unreadable = falPresenter('fal_omnihuman_v2', { submit: () => Response.json({}) });
  const gateway = falPresenter('fal_omnihuman_v2', { submit: () => new Response(null, { status: 502 }) });
  const stopped = falPresenter('fal_omnihuman_v2', { submit: () => { stopped.controller.abort(); throw new DOMException('stopped', 'AbortError'); } });
  const cases = { aborted, timedOut, unreachable, lostAnswer, unreadable, gateway, stopped };
  for (const [name, fal] of Object.entries(cases)) {
    await failure(fal.run(name === 'timedOut' ? { timeoutMs: -1 } : undefined));
    assert.deepEqual([fal.deleted(), fal.links()], [[], [AUDIO_LINK, IMAGE_LINK]], name);
    assert.equal(fal.steps.filter((s) => s === 'submit').length, 1, name);
    assert.equal(fal.log.spent + fal.log.tasks.length, 1, `${name}: recorded as paid`);
  }
});

test('presenter: a failed delete never costs the film, and the links are kept for another try', async () => {
  const fal = falPresenter('fal_omnihuman_v2', { delete: (n) => new Response(null, { status: n === 2 ? 403 : 200 }) });
  assert.deepEqual(await fal.run(), { url: FILM, uploads: 'expiring' });
  assert.deepEqual(fal.links(), [AUDIO_LINK, IMAGE_LINK]);
  const unsaved = falPresenter('fal_omnihuman_v2');
  Object.assign(unsaved.ctx, { clearProviderUploads: async () => { throw new Error('no database'); } });
  assert.deepEqual(await unsaved.run(), { url: FILM, uploads: 'deleted' });
});

test('presenter: cancelling deletes the uploads only once fal.ai answered that the task has ended', async () => {
  const stored = { task: TASK, uploads: [AUDIO_LINK, IMAGE_LINK] };
  for (const [name, cancel, deleted] of [
    ['accepted', undefined, 2],
    ['already finished', () => Response.json({ status: 'ALREADY_COMPLETED' }, { status: 400 }), 2],
    ['refused', () => Response.json({ detail: 'bad request' }, { status: 400 }), 0],
    ['failed', () => new Response(null, { status: 500 }), 0],
  ] as const) {
    const fal = falPresenter('fal_heygen_avatar_6_turbo', cancel ? { cancel } : {}, stored);
    await clients({ fetchImpl: fal.fetchImpl }).fal.cancel(fal.ctx.job);
    assert.equal(fal.calls[0].url, `${QUEUE}heygen/avatar-6/requests/${TASK}/cancel`);
    assert.equal(fal.deleted().length, deleted, name);
  }
});

test('presenter: an upload address that is not plain https is refused before any file is sent', async () => {
  for (const bad of ['http://upload.fal.media/x', 'https://user:pass@upload.fal.media/x', 'file:///etc/passwd', undefined]) {
    for (const answer of [{ upload_url: bad, file_url: AUDIO_LINK }, { upload_url: 'https://upload.fal.media/put/1', file_url: bad }]) {
      const fal = falPresenter('fal_omnihuman_v2', { initiate: () => Response.json(answer) });
      assert.match((await failure(fal.run())).message, /usable upload address/);
      assert.deepEqual(fal.steps, ['initiate']);
    }
  }
});
