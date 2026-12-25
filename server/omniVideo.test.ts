import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { GoogleGenAI } from '@google/genai';
import { buildOmniPrompt, createWithGoogle, generateOmniVideo } from './omniVideo';

const request = { model: 'm', prompt: 'p', seconds: 4 };
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
const URI = 'https://generativelanguage.googleapis.com/v1beta/files/x:download?alt=media';

test('a Google call that never answers is given up on, although a cancel signal is attached', async () => {
  let hits = 0;
  const server = createServer(() => { hits += 1; }).listen(0);
  try {
    const client = new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } });
    let spent = 0;
    await assert.rejects(generateOmniVideo(request, {
      signal: new AbortController().signal, markSpent: async () => { spent += 1; }, create: createWithGoogle({ client, timeoutMs: 300 }),
    }), /may have charged/);
    assert.deepEqual([hits, spent], [1, 1]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a paid clip delivered as a link survives a failed download, and the key only goes to Google', async () => {
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  try {
    let creates = 0;
    let downloads = 0;
    const opts = (uri: string) => ({
      signal: new AbortController().signal, markSpent: async () => undefined, retryDelayMs: 1,
      create: async () => { creates += 1; return { uri }; },
      fetchImpl: (async () => { downloads += 1; if (downloads < 3) throw new TypeError('fetch failed'); return new Response(MP4); }) as typeof fetch,
    });
    assert.deepEqual(await generateOmniVideo(request, opts(URI)), MP4);
    assert.deepEqual([creates, downloads], [1, 3]);
    await assert.rejects(generateOmniVideo(request, opts('https://example.com/clip.mp4')), /outside its own API/);
    assert.equal(downloads, 3);
  } finally {
    if (saved === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved;
  }
});

test('brand colour names and codes are not sent, because Omni draws them as text', () => {
  const prompt = buildOmniPrompt({
    seconds: 3, style: 'Anime', characters: '', narrator: 'N.', narration: 'Two shadows.', sound: '',
    action: 'Deep Charcoal #0E1117 canvas opens with an Electric Coral (#FF4D6D) card showing 20,000 stars.',
  });
  assert.match(prompt, /: dark charcoal canvas opens with an coral red card showing 20,000 stars\./);
  assert.doesNotMatch(prompt, /#|Electric|FF4D6D/);
});
