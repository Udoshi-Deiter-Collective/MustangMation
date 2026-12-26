import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionWord } from '../src/types/media';
import { captionTokens } from './captionAlign';
import { MAX_STORED_CAPTION_WORDS } from './captionTimings';
import { runWithSpendTracking, type SpendState } from './idempotencySpend';
import { elevenLabsTimedVoiceover, isProviderError } from './providerClient';
import { MAX_TIMED_WORDS, reconcileTranscript, wordsFromCharacterAlignment, type CharacterAlignment } from './wordTimings';

const TOPIC_016 = 'Those lingering chemtrails aren\'t secret sprays—they\'re pure ice. In a 2016 survey, 76 of 77 top atmospheric '
  + 'scientists found zero evidence of spraying. Above 26,000 feet, air is so cold that jet exhaust hits freezing air and turns into '
  + 'ice crystals—just like your breath on a winter morning, five miles up.';
const OCEAN = 'The ocean covers about 71% of Earth, and more than 80% of it has never been mapped in detail.';
const HEART = '  Your heart beats roughly 100,000 times a day,\nmoving 7,500 litres of blood.  ';

/** An alignment that gives character i the span [i/10, (i+1)/10]. */
function alignmentFor(text: string): CharacterAlignment {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i / 10),
    character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
  };
}

test('characters are grouped into the script\'s whitespace tokens', () => {
  for (const text of [TOPIC_016, OCEAN, HEART]) {
    const words = wordsFromCharacterAlignment(text, alignmentFor(text))!;
    assert.deepEqual(words.map((w) => w.text), captionTokens(text));
  }
  const words = wordsFromCharacterAlignment(' Ice  forms. ', alignmentFor(' Ice  forms. '))!;
  assert.deepEqual(words, [{ text: 'Ice', start: 0.1, end: 0.4 }, { text: 'forms.', start: 0.6, end: 1.2 }]);
});

test('an alignment that cannot be trusted is refused', () => {
  const good = alignmentFor(OCEAN);
  const at = (values: readonly number[], index: number, value: number): number[] => values.map((v, i) => (i === index ? value : v));
  const bad: CharacterAlignment[] = [
    { ...good, character_start_times_seconds: good.character_start_times_seconds.slice(1) },
    { ...good, character_end_times_seconds: at(good.character_end_times_seconds, 3, Number.NaN) },
    { ...good, character_start_times_seconds: at(good.character_start_times_seconds, 20, 0.5) },
    alignmentFor('Different words entirely.'),
  ];
  for (const alignment of bad) assert.equal(wordsFromCharacterAlignment(OCEAN, alignment), null);
});

const heard = (text: string): CaptionWord[] => captionTokens(text).map((word, i) => ({ text: word, start: i, end: i + 0.8 }));

test('matched words take the transcript time and keep the script spelling', () => {
  const tokens = captionTokens(OCEAN);
  const result = reconcileTranscript(tokens, heard(OCEAN.toLowerCase().replace(/[,.]/g, '')))!;
  assert.equal(result.matchRatio, 1);
  assert.deepEqual(result.words.map((w) => w.text), tokens);
  assert.deepEqual([result.words[4].start, result.words[4].end], [4, 4.8]);
});

test('a number heard as several words shares their span', () => {
  const tokens = captionTokens('Above 26,000 feet, air is cold.');
  const result = reconcileTranscript(tokens, heard('Above twenty six thousand feet air is cold'))!;
  assert.deepEqual(result.words.map((w) => w.text), tokens);
  assert.deepEqual(result.words[1], { text: '26,000', start: 1, end: 3.8 });
  assert.equal(result.words[2].start, 4);
  assert.ok(Math.abs(result.matchRatio - 5 / 6) < 1e-9);

  const two = reconcileTranscript(captionTokens('It is 5 km deep in places.'), heard('It is five kilometres deep in places'))!;
  assert.equal(two.words[2].start, 2);
  assert.equal(two.words[3].end, 3.8);
  assert.ok(two.words[2].end === two.words[3].start);
});

test('a word the transcriber dropped still gets time, and times never go backwards', () => {
  const tokens = captionTokens(TOPIC_016);
  const transcript = heard(TOPIC_016).filter((_, i) => i !== 0 && i !== 20 && i !== tokens.length - 1);
  const result = reconcileTranscript(tokens, transcript)!;
  assert.deepEqual(result.words.map((w) => w.text), tokens);
  let previous = 0;
  for (const word of result.words) {
    assert.ok(word.start >= previous && word.end > word.start, JSON.stringify(word));
    previous = word.start;
  }
});

test('too little recognised, too many words or an empty script is refused', () => {
  assert.equal(reconcileTranscript(captionTokens(OCEAN), heard('completely unrelated speech about something else')), null);
  assert.equal(reconcileTranscript(captionTokens(OCEAN), []), null);
  assert.equal(reconcileTranscript([], heard(OCEAN)), null);
  const huge = Array.from({ length: MAX_TIMED_WORDS + 1 }, () => 'a');
  assert.equal(reconcileTranscript(huge, heard('a')), null);
  assert.equal(wordsFromCharacterAlignment(huge.join(' '), alignmentFor(huge.join(' '))), null);
  assert.equal(MAX_TIMED_WORDS, MAX_STORED_CAPTION_WORDS);
});

const PCM = Buffer.alloc(4800, 1);

function fakeElevenLabs(answer: () => Response): { fetchImpl: typeof fetch; requests: URL[]; bodies: string[] } {
  const requests: URL[] = [];
  const bodies: string[] = [];
  return {
    requests, bodies,
    fetchImpl: async (input, init) => {
      requests.push(new URL(String(input)));
      bodies.push(String(init?.body));
      return answer();
    },
  };
}

async function withKey<T>(run: () => Promise<T>): Promise<T> {
  const saved = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = 'test-key-not-real';
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = saved;
  }
}

test('ElevenLabs returns the WAV and the word times from one with-timestamps request', () => withKey(async () => {
  const fake = fakeElevenLabs(() => Response.json({ audio_base64: PCM.toString('base64'), alignment: alignmentFor(OCEAN), normalized_alignment: null }));
  const { wav, words } = await elevenLabsTimedVoiceover(OCEAN, 'voice123', { fetchImpl: fake.fetchImpl });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].pathname, '/v1/text-to-speech/voice123/with-timestamps');
  assert.equal(fake.requests[0].searchParams.get('output_format'), 'pcm_24000');
  assert.deepEqual(JSON.parse(fake.bodies[0]), { text: OCEAN, model_id: 'eleven_multilingual_v2' });
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.deepEqual(wav.subarray(44), PCM);
  assert.deepEqual(words!.map((w) => w.text), captionTokens(OCEAN));
}));

test('a malformed alignment keeps the paid audio without words', () => withKey(async () => {
  for (const alignment of [null, { characters: 'no' }, alignmentFor('something else')]) {
    const fake = fakeElevenLabs(() => Response.json({ audio_base64: PCM.toString('base64'), alignment }));
    const { wav, words } = await elevenLabsTimedVoiceover(OCEAN, 'voice123', { fetchImpl: fake.fetchImpl });
    assert.equal(words, null);
    assert.deepEqual(wav.subarray(44), PCM);
    assert.equal(fake.requests.length, 1);
  }
}));

test('an accepted request with an unusable answer is marked spent and never retried', () => withKey(async () => {
  for (const answer of [() => new Response('<html>'), () => Response.json({ audio_base64: '' })]) {
    const fake = fakeElevenLabs(answer);
    const spend: SpendState = { spent: false };
    await runWithSpendTracking(spend, () => assert.rejects(
      elevenLabsTimedVoiceover(OCEAN, 'voice123', { fetchImpl: fake.fetchImpl }),
      (e: unknown) => isProviderError(e) && e.retryable === false && e.possiblyAccepted === true,
    ));
    assert.equal(spend.spent, true);
    assert.equal(fake.requests.length, 1);
  }
}));
