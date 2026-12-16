import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAdminSettings, getProductionSettings, updateProductionSettings } from './adminSettings';
import { formatApiError, geminiTextModel, geminiTtsModel, sanitizeScenes } from './pipelineService';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';

const ENV_NAMES = ['DATA_DIR', 'GEMINI_TEXT_MODEL', 'GEMINI_TTS_MODEL'] as const;

function withIsolatedSettings(run: () => void) {
  const saved = ENV_NAMES.map((name) => process.env[name]);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-models-'));
  process.env.DATA_DIR = directory;
  delete process.env.GEMINI_TEXT_MODEL;
  delete process.env.GEMINI_TTS_MODEL;
  try {
    run();
  } finally {
    ENV_NAMES.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    });
    rmSync(directory, { recursive: true, force: true });
  }
}

function saveModels(geminiModels: unknown) {
  const { routing, elevenLabsVoiceId } = getProductionSettings();
  return updateProductionSettings(routing, elevenLabsVoiceId, geminiModels);
}

test('Gemini models resolve as Admin value, then environment, then built-in default', () => {
  withIsolatedSettings(() => {
    assert.equal(geminiTextModel(), 'gemini-4-carbon');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-lite-tts');
    assert.deepEqual(getAdminSettings().geminiModels.text, { saved: '', effective: 'gemini-4-carbon', source: 'default' });

    process.env.GEMINI_TEXT_MODEL = ' gemini-3.8-flash ';
    process.env.GEMINI_TTS_MODEL = '   ';
    assert.equal(geminiTextModel(), 'gemini-3.8-flash');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-lite-tts');
    assert.equal(getAdminSettings().geminiModels.text.source, 'environment');

    assert.equal(saveModels({ text: ' gemini-4-hydrogen ', tts: 'gemini-3.8-flash-tts' }), true);
    assert.equal(geminiTextModel(), 'gemini-4-hydrogen');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-tts');
    assert.deepEqual(getAdminSettings().geminiModels.text, { saved: 'gemini-4-hydrogen', effective: 'gemini-4-hydrogen', source: 'saved' });

    assert.equal(saveModels({ text: '', tts: '' }), true);
    assert.equal(geminiTextModel(), 'gemini-3.8-flash');
    assert.equal(getAdminSettings().geminiModels.tts.source, 'default');
  });
});

test('Admin rejects malformed Gemini model IDs and leaves saved models unchanged', () => {
  withIsolatedSettings(() => {
    assert.equal(saveModels({ text: 'gemini-4-neon', tts: '' }), true);
    for (const invalid of [
      { text: '../models/secret', tts: '' },
      { text: 'Gemini 4', tts: '' },
      { text: 42, tts: '' },
      'gemini-4-hydrogen',
      null,
    ]) {
      assert.equal(saveModels(invalid), false, JSON.stringify(invalid));
    }
    assert.equal(geminiTextModel(), 'gemini-4-neon');

    const { routing, elevenLabsVoiceId } = getProductionSettings();
    assert.equal(updateProductionSettings(routing, elevenLabsVoiceId), true, 'omitting geminiModels keeps older clients working');
    assert.equal(geminiTextModel(), 'gemini-4-neon');
  });
});

test('critic scenes keep audited labels when the critic omits them, and drop only invalid slots', () => {
  const audited = SAMPLE_RUN_TOPIC_13.stage3!.scenes;
  const refined = audited.map(({ graphicLabels: _omitted, ...scene }, index) =>
    index === 1 ? { ...scene, graphicLabels: { ...audited[1].graphicLabels, compareNote: 'X'.repeat(35) } } : scene);
  const result = sanitizeScenes(refined, audited);
  assert.deepEqual(result[0].graphicLabels, audited[0].graphicLabels);
  const { compareNote: _dropped, ...rest } = audited[1].graphicLabels!;
  assert.deepEqual(result[1].graphicLabels, rest);
});

test('unclassified errors return a fixed message and keep paths and model text in the server log', (context) => {
  const logged = context.mock.method(console, 'error', () => undefined);
  const leaky = new Error("ENOENT: no such file or directory, open '/srv/studio/data/renders/topic_001/tmp-91/frame.raw'");
  const body = formatApiError(leaky);
  assert.equal(body.status, 500);
  assert.ok(!body.error.includes('/srv/studio'), body.error);
  assert.equal(logged.mock.callCount(), 1);

  const editorSafe = Object.assign(new Error('Approve a storyboard before rendering a master.'), { statusCode: 400 });
  assert.deepEqual(formatApiError(editorSafe), { status: 400, error: 'Approve a storyboard before rendering a master.' });
});
