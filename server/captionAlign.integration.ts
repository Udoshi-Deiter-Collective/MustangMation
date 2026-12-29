import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { CaptionWord } from '../src/types/media';
import type { CaptionTimings } from '../src/types/pipeline';
import { alignWithFlite, fliteAvailable } from './captionAlign';
import { renderCaptionBasis } from './captionTimings';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase } from './db/testDb';
import { readSnapshot } from './db/workspaceRepository';
import { measureSpeechOnset } from './fileQa';
import { renderHeadlessMaster } from './headlessRenderer';
import { resolveArtifactFilePath } from './storage';

const run = promisify(execFile);

test('alignWithFlite times multi-sentence narration on the same clock as the mixed audio', async (t) => {
  if (!(await fliteAvailable())) return t.skip('flite CLI not installed');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-align-it-'));
  try {
    // Two sentences and a colon: `flite -f` would split these into three utterances with their own pauses and clocks.
    const text = 'Simple: the ice floats. Water expands by about 9% as it freezes.';
    await writeFile(path.join(dir, 'narration.txt'), text);
    // The renderer's own synthesis path (headlessAudio synthesizePcm).
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'flite=textfile=narration.txt:voice=slt', 'narration.wav'], { cwd: dir });
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(dir, 'narration.wav')]);
    const duration = Number(stdout.trim());
    const aligned = await alignWithFlite(text);
    assert.ok(aligned, 'flite alignment returned');
    assert.equal(aligned.source, 'flite');
    assert.equal(aligned.words.length, text.split(' ').length);
    for (let i = 1; i < aligned.words.length; i += 1) assert.ok(aligned.words[i].start >= aligned.words[i - 1].start, `word ${i} out of order`);
    // The last word ends before flite's closing pause (about 0.2-0.3 s), never past the end of the audio.
    const lastEnd = aligned.words[aligned.words.length - 1].end;
    assert.ok(lastEnd <= duration && lastEnd >= duration - 0.4, `last end ${lastEnd} vs mixed duration ${duration}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function withSample(body: (ctx: { dataDir: string; storyboard: NonNullable<Awaited<ReturnType<typeof readSnapshot>>['workspace']['runs'][13]['stage3']> }) => Promise<void>) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-caption-it-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapFixture(db.sql, { dataDir });
    const seed = (await readSnapshot(db.sql)).workspace.runs[13];
    await body({ dataDir, storyboard: seed.stage3! });
  } finally {
    setSqlForTests(null);
    await db.drop();
    await rm(dataDir, { force: true, recursive: true });
  }
}

const studio = { voiceover: 'studio', captions: 'studio' } as const;
const renderOptions = (dataDir: string, storyboard: Parameters<typeof renderHeadlessMaster>[0]['storyboard']) => ({
  topicCode: '013', title: 'Caption alignment fixture', format: 'rapid-30s' as const, storyboard, includeBrandMark: false, dataDir,
  engine: 'canvas' as const, voiceoverPath: null, routing: studio,
});

test('studio captions follow the narration and editor edits are drawn on the next render', async (t) => {
  const flite = await fliteAvailable();
  await withSample(async ({ dataDir, storyboard }) => {
    const first = await renderHeadlessMaster(renderOptions(dataDir, storyboard));
    const words = first.captionWordsUsed as CaptionWord[];
    assert.ok(words.length > 0);
    assert.equal(first.captionTimings?.baselineSource, flite ? 'flite' : 'estimated');
    for (let i = 1; i < words.length; i += 1) assert.ok(words[i].start >= words[i - 1].start, `word ${i} out of order`);
    if (flite) {
      const onset = await measureSpeechOnset(resolveArtifactFilePath('013', first.filename, dataDir));
      assert.ok(onset !== null && Math.abs(words[0].start - onset) <= 0.1, `first word ${words[0].start} vs speech onset ${onset}`);
    }

    const basis = first.captionTimings!.basis;
    const edited = words.map((word, i) => (i === 1 ? { ...word, start: Math.round((word.start + 0.05) * 1000) / 1000 } : word));
    const timings: CaptionTimings = { basis, baselineSource: first.captionTimings!.baselineSource, edited: { basis, words: edited, by: 'test', at: '2026-01-01T00:00:00Z' } };
    const second = await renderHeadlessMaster({ ...renderOptions(dataDir, storyboard), captionTimings: timings });
    assert.deepEqual(second.captionWordsUsed, edited);

    const stale = await renderHeadlessMaster({ ...renderOptions(dataDir, storyboard), captionTimings: { ...timings, edited: { ...timings.edited!, basis: 'old' } } });
    assert.deepEqual(stale.captionWordsUsed, words);
  });
  void t;
});

test('a current provider baseline is reused without credentials or a paid call', async () => {
  await withSample(async ({ dataDir, storyboard }) => {
    const routing = { voiceover: 'studio', captions: 'deepgram' } as const;
    const basis = renderCaptionBasis({ scenes: storyboard.scenes, voiceover: null, routing });
    const baseline: CaptionWord[] = [{ text: 'Reused', start: 0.4, end: 0.8 }, { text: 'words', start: 0.8, end: 1.2 }];
    const stored: CaptionTimings = { basis, baselineSource: 'provider', provider: 'deepgram', baseline };
    // No Deepgram credential exists in the test environment: any transcription attempt would throw before rendering.
    const result = await renderHeadlessMaster({ ...renderOptions(dataDir, storyboard), routing, captionTimings: stored });
    assert.equal(result.captionTimings?.baselineSource, 'provider');
    assert.deepEqual(result.captionTimings?.baseline, baseline);
    assert.deepEqual(result.captionWordsUsed, baseline);
  });
});
