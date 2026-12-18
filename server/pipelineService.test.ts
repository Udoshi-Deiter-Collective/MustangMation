import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAdminSettings, getProductionSettings, updateProductionSettings } from './adminSettings';
import { CLAIM_FLAG_SCHEMAS, formatApiError, geminiTextModel, groundingEnabled, geminiTtsModel, sanitizeScenes } from './pipelineService';
import { setLogDestination } from './logger';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import { providerError } from './providerClient';
import { runWithContext } from './requestContext';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';

const ENV_NAMES = ['DATA_DIR', 'GEMINI_TEXT_MODEL', 'GEMINI_TTS_MODEL'] as const;

async function withIsolatedSettings(t: { after(fn: () => Promise<void> | void): void }, run: () => Promise<void>) {
  await useAdminSettingsTestDatabase(t);
  const saved = ENV_NAMES.map((name) => process.env[name]);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mustangmation-models-'));
  process.env.DATA_DIR = directory;
  delete process.env.GEMINI_TEXT_MODEL;
  delete process.env.GEMINI_TTS_MODEL;
  try {
    await run();
  } finally {
    ENV_NAMES.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    });
    rmSync(directory, { recursive: true, force: true });
  }
}

async function saveModels(geminiModels: unknown) {
  const { routing, elevenLabsVoiceId } = getProductionSettings();
  return updateProductionSettings(routing, elevenLabsVoiceId, geminiModels);
}

test('Gemini models resolve as Admin value, then environment, then built-in default', async (t) => {
  await withIsolatedSettings(t, async () => {
    assert.equal(geminiTextModel(), 'gemini-4-carbon');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-lite-tts');
    assert.deepEqual(getAdminSettings().geminiModels.text, { saved: '', effective: 'gemini-4-carbon', source: 'default' });

    process.env.GEMINI_TEXT_MODEL = ' gemini-3.8-flash ';
    process.env.GEMINI_TTS_MODEL = '   ';
    assert.equal(geminiTextModel(), 'gemini-3.8-flash');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-lite-tts');
    assert.equal(getAdminSettings().geminiModels.text.source, 'environment');

    assert.equal(await saveModels({ text: ' gemini-4-hydrogen ', tts: 'gemini-3.8-flash-tts' }), true);
    assert.equal(geminiTextModel(), 'gemini-4-hydrogen');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-tts');
    assert.deepEqual(getAdminSettings().geminiModels.text, { saved: 'gemini-4-hydrogen', effective: 'gemini-4-hydrogen', source: 'saved' });

    assert.equal(await saveModels({ text: '', tts: '' }), true);
    assert.equal(geminiTextModel(), 'gemini-3.8-flash');
    assert.equal(getAdminSettings().geminiModels.tts.source, 'default');
  });
});

test('Admin rejects malformed Gemini model IDs and leaves saved models unchanged', async (t) => {
  await withIsolatedSettings(t, async () => {
    assert.equal(await saveModels({ text: 'gemini-4-neon', tts: '' }), true);
    for (const invalid of [
      { text: '../models/secret', tts: '' },
      { text: 'Gemini 4', tts: '' },
      { text: 42, tts: '' },
      'gemini-4-hydrogen',
      null,
    ]) {
      assert.equal(await saveModels(invalid), false, JSON.stringify(invalid));
    }
    assert.equal(geminiTextModel(), 'gemini-4-neon');

    const { routing, elevenLabsVoiceId } = getProductionSettings();
    assert.equal(await updateProductionSettings(routing, elevenLabsVoiceId), true, 'omitting geminiModels keeps older clients working');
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

test('unclassified errors return a fixed message with a reference and log the full error under the same ID', () => {
  const lines: string[] = [];
  setLogDestination({ write: (m) => { lines.push(m); } }, 'debug');
  try {
    const id = '11111111-1111-4111-8111-111111111111';
    const leaky = new Error("ENOENT: no such file or directory, open '/srv/studio/data/renders/topic_001/tmp-91/frame.raw'");
    const body = runWithContext({ correlationId: id, user: null }, () => formatApiError(leaky));
    assert.equal(body.status, 500);
    assert.equal(body.correlationId, id);
    assert.equal(body.error, `The server could not complete this request. Details are in the server log. Reference ${id}.`);
    assert.ok(!body.error.includes('/srv/studio'), body.error);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.level, 'error');
    assert.equal(entry.correlationId, id);
    assert.ok(String(entry.err.stack).includes('ENOENT'));

    lines.length = 0;
    const editorSafe = Object.assign(new Error('Approve a storyboard before rendering a master.'), { statusCode: 400 });
    assert.deepEqual(runWithContext({ correlationId: id, user: null }, () => formatApiError(editorSafe)), {
      status: 400,
      error: 'Approve a storyboard before rendering a master.',
      correlationId: id,
    });
    assert.equal(JSON.parse(lines[0]).level, 'warn');
    assert.equal(JSON.parse(lines[0]).status, 400);

    lines.length = 0;
    const outside = formatApiError(leaky);
    assert.match(outside.correlationId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(JSON.parse(lines[0]).correlationId, outside.correlationId);

    lines.length = 0;
    const provider = runWithContext({ correlationId: id, user: null }, () =>
      formatApiError(providerError(503, 'msg', { category: 'overloaded', retryable: true })));
    assert.equal(provider.category, 'overloaded');
    assert.equal(provider.retryable, true);
    assert.equal(provider.correlationId, id);
  } finally {
    setLogDestination('stdout');
  }
});


test('groundingEnabled is on by default and off only for STAGE2_GROUNDING_ENABLED=false', () => {
  const saved = process.env.STAGE2_GROUNDING_ENABLED;
  try {
    delete process.env.STAGE2_GROUNDING_ENABLED;
    assert.equal(groundingEnabled(), true);
    process.env.STAGE2_GROUNDING_ENABLED = 'true';
    assert.equal(groundingEnabled(), true);
    process.env.STAGE2_GROUNDING_ENABLED = 'false';
    assert.equal(groundingEnabled(), false);
  } finally {
    if (saved === undefined) delete process.env.STAGE2_GROUNDING_ENABLED;
    else process.env.STAGE2_GROUNDING_ENABLED = saved;
  }
});

test('claim flag schemas require a verbatim quote and location', () => {
  assert.deepEqual(CLAIM_FLAG_SCHEMAS.critic.items.required, ['sceneNumber', 'field', 'quote', 'issue', 'suggestion']);
  assert.deepEqual(CLAIM_FLAG_SCHEMAS.package.items.required, ['field', 'quote', 'issue']);
});
