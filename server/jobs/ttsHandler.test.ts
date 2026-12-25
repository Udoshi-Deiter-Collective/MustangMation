import assert from 'node:assert/strict';
import { LEGACY_WORKSPACE_ID } from '../db/workspaceScope';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CaptionWord } from '../../src/types/media';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { readItem } from '../db/workspaceRepository';
import { captionTokens, type alignWithFlite } from '../captionAlign';
import { markIdempotencySpent } from '../idempotencySpend';
import { normalizeTtsAudio, type runStage4TtsSynthesis } from '../pipelineService';
import { pcmToWav, providerError, type transcribeCaptions } from '../providerClient';
import { listVersions, activeVersion } from '../provenance/artifacts';
import { jobFingerprint, sceneNarrationHashes, storyboardApprovalRevision, voiceoverFingerprint, type VoiceoverSettings } from '../provenance/revisions';
import { createSeedWorkspace, getTopicRenderDir } from '../storage';
import { jobConfig, type JobConfig } from './config';
import { createTtsHandler, wavDurationSec } from './handlers/tts';
import { enqueueJob, getJobById, requestCancel, type JobRecord } from './repository';
import { createJobRuntime } from './runtime';
import { ttsJobFingerprint } from './ttsFingerprint';
import type { JobHandler, JobPrincipal } from './types';

const config: JobConfig = {
  ...jobConfig({}),
  pollIntervalMs: 30,
  heartbeatSeconds: 1,
  leaseSeconds: 3,
  retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50, totalCapMs: 5000 },
};

const principal: JobPrincipal = { userId: null, label: 'Ana', role: 'editor', via: 'api' };
const WAV = pcmToWav(Buffer.alloc(24000 * 2 * 2), 24000);
type Synth = typeof runStage4TtsSynthesis;
type SynthResult = Awaited<ReturnType<Synth>>;

const okResult = (): SynthResult => ({ audioBase64: WAV.toString('base64'), mimeType: 'audio/wav', generatedAt: new Date().toISOString(), provider: 'studio' });

interface F { db: TestDatabase; dataDir: string; handler: JobHandler; calls: { n: number }; transcribed: string[]; route: { captions: string } }

type Transcribe = typeof transcribeCaptions;
type Align = typeof alignWithFlite;

const timed = (text: string): CaptionWord[] => captionTokens(text).map((word, i) => ({ text: word, start: i * 0.01, end: (i + 1) * 0.01 }));
const fliteAlign: Align = async (text) => ({ words: timed(text), source: 'flite', costRatio: 0 });

async function fixture(opts: {
  provider?: VoiceoverSettings['provider']; synth?: (n: number, signal?: AbortSignal) => Promise<SynthResult>;
  captions?: string; transcribe?: Transcribe; align?: Align;
} = {}): Promise<F> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-'));
  const calls = { n: 0 };
  const synthesize: Synth = async (params) => {
    calls.n += 1;
    return opts.synth ? opts.synth(calls.n, params.signal) : okResult();
  };
  const provider = opts.provider ?? 'studio';
  const transcribed: string[] = [];
  const route = { captions: opts.captions ?? 'studio' };
  const transcribe: Transcribe = async (chosen, wav, options) => {
    transcribed.push(chosen);
    if (!opts.transcribe) throw new Error('unexpected transcription call');
    return opts.transcribe(chosen, wav, options);
  };
  const handler = createTtsHandler({
    sql: db.sql, dataDir, config, synthesize, transcribe, align: opts.align ?? fliteAlign,
    captionsRoute: () => route.captions,
    settings: () => ({ provider, voice: 'Kore', style: '', model: provider === 'gemini' ? 'm' : null, elevenLabsVoiceId: provider === 'elevenlabs' ? 'voice123' : null }),
  });
  return { db, dataDir, handler, calls, transcribed, route };
}

const storedRun = async (f: F): Promise<ProductionRun> => (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
const narration = async (f: F): Promise<string> => (await storedRun(f)).stage3!.scenes.map((s) => s.voiceover).join(' ').trim();

async function cleanup(f: F): Promise<void> {
  fs.rmSync(f.dataDir, { recursive: true, force: true });
  await f.db.drop();
}

async function submit(f: F, forced = false): Promise<JobRecord> {
  const p = await f.handler.prepare({ kind: 'tts', topicId: 13 }, principal);
  const fingerprint = jobFingerprint('tts', p.topicCode, p.fingerprintInputs);
  const res = await enqueueJob(f.db.sql, {
    workspaceId: LEGACY_WORKSPACE_ID, kind: 'tts', topicId: p.topicId, topicCode: p.topicCode, sceneNumber: null, fingerprint, serialKey: p.serialKey, forced,
    paid: p.paid, provider: p.provider, params: p.params, steps: p.steps, maxAttempts: 3, dependsOn: null, createdBy: null,
    createdByLabel: 'Ana', createdVia: 'api', correlationId: null,
  }, { reuseSucceeded: () => false });
  return res.job;
}

async function settle(f: F, id: string, states = ['succeeded', 'failed', 'cancelled', 'interrupted']): Promise<JobRecord> {
  const end = Date.now() + 10_000;
  for (;;) {
    const j = await getJobById(f.db.sql, id);
    if (j && states.includes(j.state)) return j;
    if (Date.now() > end) throw new Error(`job stuck in ${j?.state}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function withRuntime(f: F, fn: () => Promise<void>): Promise<void> {
  const rt = createJobRuntime({ sql: f.db.sql, handlers: { tts: f.handler }, config, dataDir: f.dataDir });
  rt.start();
  try { await fn(); } finally { await rt.stop(1000); }
}

const renderFile = (f: F, name: string): string => path.join(getTopicRenderDir('013', f.dataDir), name);

test('prepare: studio is free, elevenlabs is paid, serial key and steps', async () => {
  const f = await fixture();
  try {
    const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
    const p = await f.handler.prepare({ kind: 'tts', topicId: 13 }, principal);
    assert.equal(p.paid, false);
    assert.equal(p.provider, null);
    assert.equal(p.serialKey, 'tts:013');
    assert.deepEqual(p.steps, ['queued', 'synthesizing', 'fitting', 'saving']);
    const scenes = run.stage3!.scenes;
    assert.equal((p.params as { durationSec: number }).durationSec, Math.max(...scenes.map((s) => s.endSec)));
    const settings: VoiceoverSettings = { provider: 'studio', voice: 'Kore', style: '', model: null, elevenLabsVoiceId: null };
    assert.deepEqual(p.fingerprintInputs, { fingerprint: voiceoverFingerprint(scenes, settings) });
  } finally { await cleanup(f); }
  const g = await fixture({ provider: 'elevenlabs' });
  try {
    const p = await g.handler.prepare({ kind: 'tts', topicId: 13 }, principal);
    assert.equal(p.paid, true);
    assert.equal(p.provider, 'elevenlabs');
  } finally { await cleanup(g); }
});

test('prepare rejects an empty narration', async () => {
  const f = await fixture();
  try {
    const [{ value }] = await f.db.sql<{ value: ProductionRun }[]>`select value from studio.runs where topic_id = 13`;
    const next = structuredClone(value);
    for (const s of next.stage3!.scenes) s.voiceover = '';
    await f.db.sql`update studio.runs set value = ${f.db.sql.json(next as never)}, version = version + 1 where topic_id = 13`;
    await assert.rejects(() => f.handler.prepare({ kind: 'tts', topicId: 13 }, principal), /Add narration to the storyboard before generating a voiceover\./);
  } finally { await cleanup(f); }
});

test('runs to success, versions the WAV, records the run, leaves the master alone, and a second take supersedes', async () => {
  const f = await fixture();
  try {
    const [{ value }] = await f.db.sql<{ value: ProductionRun }[]>`select value from studio.runs where topic_id = 13`;
    const before = (value.stage4 as { masterRender?: unknown } | undefined)?.masterRender;
    await withRuntime(f, async () => {
      const job = await settle(f, (await submit(f)).id);
      assert.equal(job.state, 'succeeded');
      const v1 = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
      assert.equal(v1.filename, 'VID_013_voiceover_v1.wav');
      assert.deepEqual(fs.readFileSync(renderFile(f, v1.filename)), WAV);
      const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
      assert.deepEqual(v1.details.sceneNarration, sceneNarrationHashes(run.stage3!.scenes));
      assert.equal(v1.details.durationSec, 2);
      assert.equal(run.stage4?.ttsFilename, v1.filename);
      assert.equal(run.stage4?.ttsVersionId, v1.id);
      assert.equal(run.stage4?.ttsFingerprint, v1.fingerprint);
      assert.equal(run.stage4?.ttsProvider, 'studio');
      assert.equal(run.stage4?.ttsMimeType, 'audio/wav');
      assert.ok(run.stage4?.ttsGeneratedAt);
      assert.deepEqual((run.stage4 as { masterRender?: unknown }).masterRender, before);
      const { timelineProblem, ...result } = job.result as Record<string, unknown>;
      assert.match(String(timelineProblem), /Add about \d+ words/, 'a 2 s take is saved and reports why it is unusable');
      assert.deepEqual(result, {
        kind: 'tts', filename: v1.filename, downloadUrl: `/api/media/download/013/${v1.filename}`,
        generatedAt: run.stage4?.ttsGeneratedAt, provider: 'studio', mimeType: 'audio/wav', fingerprint: v1.fingerprint,
        durationSec: 2, artifactVersionId: v1.id,
      });

      const second = await settle(f, (await submit(f, true)).id);
      assert.equal(second.state, 'succeeded');
      const all = await listVersions(f.db.sql, '013', { kind: 'voiceover' });
      assert.equal(all.length, 2);
      assert.equal((await activeVersion(f.db.sql, '013', 'voiceover'))?.version, 2);
      assert.equal(all.find((v) => v.version === 1)?.status, 'superseded');
      assert.ok(fs.existsSync(renderFile(f, 'VID_013_voiceover_v1.wav')));
      assert.ok(fs.existsSync(renderFile(f, 'VID_013_voiceover_v2.wav')));
    });
  } finally { await cleanup(f); }
});

test('a failure after the paid call returned is never retried', async () => {
  const f = await fixture({
    provider: 'elevenlabs',
    synth: async () => { markIdempotencySpent(); throw providerError(503, 'busy', { category: 'overloaded', retryable: true }); },
  });
  try {
    await withRuntime(f, async () => {
      const job = await settle(f, (await submit(f)).id);
      assert.equal(job.state, 'failed');
      assert.equal(f.calls.n, 1);
    });
  } finally { await cleanup(f); }
});

test('a transient failure before any spend is retried up to 3 attempts', async () => {
  const f = await fixture({ synth: async () => { throw providerError(503, 'busy', { category: 'overloaded', retryable: true }); } });
  try {
    await withRuntime(f, async () => {
      const job = await settle(f, (await submit(f)).id);
      assert.equal(job.state, 'failed');
      assert.equal(f.calls.n, 3);
      assert.equal((await listVersions(f.db.sql, '013', { kind: 'voiceover' })).length, 0);
    });
  } finally { await cleanup(f); }
});

test('cancelling during synthesis cancels the job and leaves no WAV', async () => {
  let started!: () => void;
  const running = new Promise<void>((r) => { started = r; });
  const f = await fixture({
    synth: (_n, signal) => new Promise((_, reject) => {
      started();
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
  });
  try {
    await withRuntime(f, async () => {
      const queued = await submit(f);
      await running;
      await requestCancel(f.db.sql, queued.id, LEGACY_WORKSPACE_ID, 'Ana');
      const job = await settle(f, queued.id);
      assert.equal(job.state, 'cancelled');
      assert.equal(fs.readdirSync(getTopicRenderDir('013', f.dataDir)).filter((n) => n.endsWith('.wav') || n.endsWith('.tmp')).length, 0);
      assert.equal(await activeVersion(f.db.sql, '013', 'voiceover'), null);
    });
  } finally { await cleanup(f); }
});

test('a queued voiceover whose narration or routing changed is refused before any provider call (WR-02)', async () => {
  const f = await fixture();
  try {
    const queued = await submit(f);
    const [{ value }] = await f.db.sql<{ value: ProductionRun }[]>`select value from studio.runs where topic_id = 13`;
    const next = structuredClone(value);
    next.stage3!.scenes[1].voiceover = `${next.stage3!.scenes[1].voiceover} Edited.`;
    await f.db.sql`update studio.runs set value = ${f.db.sql.json(next as never)}, version = version + 1 where topic_id = 13`;
    await withRuntime(f, async () => {
      const job = await settle(f, queued.id);
      assert.equal(job.state, 'failed');
      assert.equal(job.errorCode, 'NARRATION_STALE');
      assert.equal(f.calls.n, 0, 'no provider call for inputs another job now owns');
      assert.equal((await listVersions(f.db.sql, '013', { kind: 'voiceover' })).length, 0);
    });
  } finally { await cleanup(f); }

  // Admin switches voiceover routing from the free local voice to a paid provider while the job waits.
  const g = await fixture();
  const routing = { provider: 'studio' as VoiceoverSettings['provider'] };
  const seen: Array<string | undefined> = [];
  const handler = createTtsHandler({
    sql: g.db.sql, dataDir: g.dataDir, config,
    synthesize: async (params) => { seen.push(params.provider); return okResult(); },
    settings: () => ({ provider: routing.provider, voice: 'Kore', style: '', model: null, elevenLabsVoiceId: routing.provider === 'elevenlabs' ? 'v' : null }),
  });
  try {
    const h: F = { ...g, handler };
    const free = await submit(h);
    assert.equal(free.paid, false);
    routing.provider = 'elevenlabs';
    const rt = createJobRuntime({ sql: g.db.sql, handlers: { tts: handler }, config, dataDir: g.dataDir });
    rt.start();
    try {
      const job = await settle(h, free.id);
      assert.equal(job.state, 'failed');
      assert.equal(job.errorCode, 'NARRATION_STALE');
      assert.deepEqual(seen, [], 'a free job never makes the paid call');
      // A job queued under the current routing synthesizes with exactly the provider it froze.
      const paid = await submit(h);
      assert.equal(paid.paid, true);
      assert.equal((await settle(h, paid.id)).state, 'succeeded');
      assert.deepEqual(seen, ['elevenlabs']);
    } finally { await rt.stop(1000); }
  } finally { await cleanup(g); }
});

test('reusing a superseded take makes it the current voiceover again (WR-07)', async () => {
  const f = await fixture();
  try {
    await withRuntime(f, async () => {
      const first = await settle(f, (await submit(f)).id);
      const second = await settle(f, (await submit(f, true)).id);
      assert.equal(first.state, 'succeeded');
      assert.equal(second.state, 'succeeded');
    });
    const v1 = (await listVersions(f.db.sql, '013', { kind: 'voiceover' })).find((v) => v.version === 1)!;
    assert.equal(v1.status, 'superseded');
    const firstJob = (await f.db.sql<{ id: string }[]>`select id from studio.jobs where artifact_version_id = ${v1.id}`)[0];
    const job = (await getJobById(f.db.sql, firstJob.id))!;
    assert.equal(await f.handler.reuseSucceeded(job), true);
    assert.equal((await activeVersion(f.db.sql, '013', 'voiceover'))?.id, v1.id);
    const run = (await readItem(f.db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.stage4?.ttsVersionId, v1.id);
    assert.equal(run.stage4?.ttsFilename, v1.filename);
    assert.equal(f.calls.n, 2, 'reuse makes no provider call');
  } finally { await cleanup(f); }
});

test('recover: paid in-flight work is interrupted, early or free work reruns', async () => {
  const f = await fixture();
  try {
    const base = await submit(f);
    const rec = f.handler.recover!;
    assert.equal(rec({ ...base, paid: true, step: 'synthesizing', spentAt: null }), 'interrupt');
    assert.equal(rec({ ...base, paid: true, step: 'queued', spentAt: null }), 'rerun');
    assert.equal(rec({ ...base, paid: false, step: 'synthesizing', spentAt: null }), 'rerun');
  } finally { await cleanup(f); }
});

test('wavDurationSec reads RIFF headers and rejects non-WAV bytes', () => {
  assert.equal(wavDurationSec(WAV), 2);
  assert.equal(wavDurationSec(Buffer.alloc(4800)), null);
  assert.equal(wavDurationSec(Buffer.from('RIFFxxxxWAVE')), null);
});

test('a voiceover that is not a readable WAV is never saved or activated, and the paid call is not retried (P2 WR-07)', async () => {
  const f = await fixture({
    provider: 'gemini',
    synth: async () => ({ audioBase64: Buffer.from('ID3 not a wav at all').toString('base64'), mimeType: 'audio/mpeg', generatedAt: new Date().toISOString(), provider: 'gemini' }),
  });
  try {
    await withRuntime(f, async () => {
      const job = await settle(f, (await submit(f)).id);
      assert.equal(job.state, 'failed');
      assert.equal(f.calls.n, 1, 'the paid call is not repeated');
      assert.match(job.errorMessage ?? '', /cannot use \(audio\/mpeg\)/);
      assert.equal(job.errorRetryable, false);
      assert.equal((await listVersions(f.db.sql, '013', { kind: 'voiceover' })).length, 0, 'no version was saved or activated');
    });
  } finally { await cleanup(f); }
});

test('normalizeTtsAudio wraps Gemini PCM in a WAV header with its rate and channels (P2 WR-07)', () => {
  const pcm = Buffer.alloc(24000 * 2); // one second of 24 kHz mono 16-bit silence
  const l16 = normalizeTtsAudio(pcm.toString('base64'), 'audio/L16;codec=pcm;rate=24000');
  assert.equal(l16.mimeType, 'audio/wav');
  assert.equal(wavDurationSec(Buffer.from(l16.audioBase64, 'base64')), 1);
  const stereo = normalizeTtsAudio(Buffer.alloc(16000 * 2 * 2).toString('base64'), 'audio/pcm;rate=16000;channels=2');
  const stereoWav = Buffer.from(stereo.audioBase64, 'base64');
  assert.equal(stereoWav.readUInt16LE(22), 2);
  assert.equal(stereoWav.readUInt32LE(24), 16000);
  assert.equal(wavDurationSec(stereoWav), 1);
  // No MIME type: Gemini's documented 24 kHz mono PCM.
  assert.equal(wavDurationSec(Buffer.from(normalizeTtsAudio(pcm.toString('base64'), undefined).audioBase64, 'base64')), 1);
  // A real WAV is kept byte for byte; another declared type is passed through for the caller to refuse.
  assert.equal(normalizeTtsAudio(WAV.toString('base64'), 'audio/wav').audioBase64, WAV.toString('base64'));
  assert.deepEqual(normalizeTtsAudio('AAAA', 'audio/mpeg'), { audioBase64: 'AAAA', mimeType: 'audio/mpeg' });
});

/** 0.5 s of silence, 1 s of tone, 0.5 s of silence: a take with a lead to trim and a known voiced span. */
const SPOKEN_WAV = ((): Buffer => {
  const pcm = Buffer.alloc(24000 * 2 * 2);
  for (let i = 12000; i < 36000; i += 1) pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / 24000)), i * 2);
  return pcmToWav(pcm, 24000);
})();
const near = (actual: unknown, expected: number): void => assert.ok(Math.abs((actual as number) - expected) < 0.05, `${actual} is not ${expected}`);

/** Submits, runs to the end and returns the job with the version that is now current. */
async function take(f: F): Promise<{ job: JobRecord; details: Record<string, unknown> }> {
  let job!: JobRecord;
  await withRuntime(f, async () => { job = await settle(f, (await submit(f, true)).id); });
  assert.equal(job.state, 'succeeded', job.errorMessage ?? '');
  const version = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
  assert.ok(fs.existsSync(renderFile(f, version.filename)));
  return { job, details: version.details };
}

test('a studio take is aligned with flite, and the approved storyboard is left as it was', async () => {
  const f = await fixture({ captions: 'deepgram', synth: async () => ({ ...okResult(), audioBase64: SPOKEN_WAV.toString('base64') }) });
  try {
    const before = await storedRun(f);
    const revision = storyboardApprovalRevision(before.format, before.stage3!.scenes);
    const { job, details } = await take(f);
    assert.equal(details.timingSource, 'flite');
    assert.deepEqual(details.words, timed(await narration(f)));
    near(details.leadTrimSec, 0.4); // the silence less a breath of pre-roll
    assert.equal(details.takeDurationSec, 2);
    assert.equal(details.captionsRoute, 'deepgram');
    assert.equal((job.result as { timingWarning?: string }).timingWarning, undefined);
    assert.deepEqual(f.transcribed, []);
    const after = await storedRun(f);
    assert.equal(storyboardApprovalRevision(after.format, after.stage3!.scenes), revision);
    assert.deepEqual(after.stage3!.scenes, before.stage3!.scenes);
  } finally { await cleanup(f); }
});

test('an aligner that falls back or fails leaves the take estimated', async () => {
  const fallbacks: Align[] = [
    async (text) => ({ words: timed(text), source: 'estimated', costRatio: 1 }),
    async () => null,
    async () => { throw new Error('flite died'); },
  ];
  for (const align of fallbacks) {
    const f = await fixture({ align });
    try {
      const { details } = await take(f);
      assert.equal(details.timingSource, 'estimated');
      assert.equal((details.words as CaptionWord[]).length, captionTokens(await narration(f)).length);
    } finally { await cleanup(f); }
  }
});

test('an ElevenLabs take keeps the provider\'s words and is never transcribed', async () => {
  let words: CaptionWord[] = [];
  const f = await fixture({ provider: 'elevenlabs', captions: 'deepgram', synth: async () => ({ ...okResult(), provider: 'elevenlabs', words }) });
  try {
    words = timed(await narration(f));
    const { details } = await take(f);
    assert.equal(details.timingSource, 'provider');
    assert.deepEqual(details.words, words);
    assert.deepEqual(f.transcribed, []);
  } finally { await cleanup(f); }
});

const geminiSynth = async (): Promise<SynthResult> => ({ ...okResult(), provider: 'gemini' });

test('a Gemini take on a paid captions route is transcribed once, marked spent and mapped onto the script', async () => {
  let spoken = '';
  const f = await fixture({ provider: 'gemini', captions: 'elevenlabs', synth: geminiSynth, transcribe: async () => timed(spoken.toLowerCase()) });
  try {
    spoken = await narration(f);
    const { job, details } = await take(f);
    assert.equal(details.timingSource, 'transcript');
    assert.deepEqual((details.words as CaptionWord[]).map((w) => w.text), captionTokens(spoken));
    assert.deepEqual(f.transcribed, ['elevenlabs']);
    assert.ok(job.spentAt);
  } finally { await cleanup(f); }
});

test('a Gemini take with studio captions is estimated over the voiced span with no paid call and no warning', async () => {
  const f = await fixture({ provider: 'gemini', synth: async () => ({ ...await geminiSynth(), audioBase64: SPOKEN_WAV.toString('base64') }) });
  try {
    const { job, details } = await take(f);
    assert.equal(details.timingSource, 'estimated');
    const words = details.words as CaptionWord[];
    near(words[0].start, 0.5);
    near(words.at(-1)!.end, 1.5);
    assert.deepEqual(f.transcribed, []);
    assert.equal((job.result as { timingWarning?: string }).timingWarning, undefined);
  } finally { await cleanup(f); }
});

test('a transcription that throws or answers nonsense keeps the paid take, estimated, without a second call', async () => {
  const failures: Transcribe[] = [
    async () => { markIdempotencySpent(); throw providerError(503, 'busy', { category: 'overloaded', retryable: true }); },
    async () => [{ text: 'unrelated', start: 0, end: 1 }],
    async () => null as unknown as CaptionWord[],
  ];
  for (const transcribe of failures) {
    const f = await fixture({ provider: 'gemini', captions: 'deepgram', synth: geminiSynth, transcribe });
    try {
      const { job, details } = await take(f);
      assert.equal(details.timingSource, 'estimated');
      assert.ok((details.words as CaptionWord[]).length > 0);
      assert.equal(f.calls.n, 1);
      assert.equal(f.transcribed.length, 1);
      assert.match((job.result as { timingWarning: string }).timingWarning, /captions are estimated/);
      assert.equal((await listVersions(f.db.sql, '013', { kind: 'voiceover' })).length, 1);
      // Once the spend is recorded, a restart interrupts the job instead of buying either call again.
      assert.equal(f.handler.recover!({ ...job, step: 'saving' }), 'interrupt');
    } finally { await cleanup(f); }
  }
});

test('cancelling during transcription keeps the take that was already saved', async () => {
  let started!: () => void;
  const running = new Promise<void>((r) => { started = r; });
  const f = await fixture({
    provider: 'gemini', captions: 'deepgram', synth: geminiSynth,
    transcribe: (_route, _wav, options) => new Promise((_, reject) => {
      started();
      options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
  });
  try {
    await withRuntime(f, async () => {
      const queued = await submit(f);
      await running;
      await requestCancel(f.db.sql, queued.id, LEGACY_WORKSPACE_ID, 'Ana');
      await settle(f, queued.id);
    });
    const version = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
    assert.equal(version.details.timingSource, 'estimated');
    assert.ok(fs.existsSync(renderFile(f, version.filename)));
    assert.equal(f.calls.n, 1);
  } finally { await cleanup(f); }
});

test('a Gemini job keeps the captions route it was queued with, and its take rebuilds the same fingerprint', async () => {
  let spoken = '';
  const f = await fixture({ provider: 'gemini', captions: 'deepgram', synth: geminiSynth, transcribe: async () => timed(spoken) });
  try {
    spoken = await narration(f);
    const queued = await submit(f);
    f.route.captions = 'studio';
    let job!: JobRecord;
    await withRuntime(f, async () => { job = await settle(f, queued.id); });
    assert.equal(job.state, 'succeeded', job.errorMessage ?? '');
    assert.deepEqual(f.transcribed, ['deepgram']);
    const version = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
    assert.equal(ttsJobFingerprint('013', version.fingerprint!, 'gemini', version.details.captionsRoute as string), job.fingerprint);
    assert.notEqual(jobFingerprint('tts', '013', { fingerprint: version.fingerprint }), job.fingerprint);
  } finally { await cleanup(f); }
});

test('a take with no stored timing source is made again once, then deduplicated', async () => {
  const f = await fixture();
  const resubmit = async () => {
    const p = await f.handler.prepare({ kind: 'tts', topicId: 13 }, principal);
    return enqueueJob(f.db.sql, {
      workspaceId: LEGACY_WORKSPACE_ID, kind: 'tts', topicId: p.topicId, topicCode: p.topicCode, sceneNumber: null,
      fingerprint: jobFingerprint('tts', p.topicCode, p.fingerprintInputs), serialKey: p.serialKey, forced: false,
      paid: p.paid, provider: p.provider, params: p.params, steps: p.steps, maxAttempts: 3, dependsOn: null, createdBy: null,
      createdByLabel: 'Ana', createdVia: 'api', correlationId: null,
    }, f.handler);
  };
  try {
    await take(f);
    await f.db.sql`update studio.artifact_versions set details = details - 'timingSource' - 'words' where kind = 'voiceover'`;
    await withRuntime(f, async () => {
      const second = await resubmit();
      assert.equal((await settle(f, second.job.id)).state, 'succeeded');
      assert.equal(f.calls.n, 2);
      const version = (await activeVersion(f.db.sql, '013', 'voiceover'))!;
      assert.equal(version.version, 2);
      assert.ok(Array.isArray(version.details.words));
      assert.equal((await resubmit()).job.id, second.job.id);
      assert.equal(f.calls.n, 2);
    });
  } finally { await cleanup(f); }
});
