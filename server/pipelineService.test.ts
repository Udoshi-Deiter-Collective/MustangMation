import test from 'node:test';
import assert from 'node:assert/strict';
import { geminiTextModel, geminiTtsModel } from './pipelineService';

test('Gemini model IDs default to the production models and honor environment overrides', () => {
  const saved = [process.env.GEMINI_TEXT_MODEL, process.env.GEMINI_TTS_MODEL];
  try {
    delete process.env.GEMINI_TEXT_MODEL;
    process.env.GEMINI_TTS_MODEL = '   ';
    assert.equal(geminiTextModel(), 'gemini-4-hydrogen');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-lite-tts');

    process.env.GEMINI_TEXT_MODEL = ' gemini-3.8-flash ';
    process.env.GEMINI_TTS_MODEL = 'gemini-3.8-flash-tts';
    assert.equal(geminiTextModel(), 'gemini-3.8-flash');
    assert.equal(geminiTtsModel(), 'gemini-3.8-flash-tts');
  } finally {
    const [text, tts] = saved;
    if (text === undefined) delete process.env.GEMINI_TEXT_MODEL; else process.env.GEMINI_TEXT_MODEL = text;
    if (tts === undefined) delete process.env.GEMINI_TTS_MODEL; else process.env.GEMINI_TTS_MODEL = tts;
  }
});
