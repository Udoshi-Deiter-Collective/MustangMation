import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { startAssetServer, type AssetServer } from './assetServer';

const AUDIO = Buffer.from('RIFF-narration-bytes');
let dir: string;
let server: AssetServer;
let audio: string;
let base: string;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'mm-assets-'));
  await writeFile(path.join(dir, 'mix.wav'), AUDIO);
  await writeFile(path.join(dir, 'film.mp4'), Buffer.alloc(300_000, 7));
  await writeFile(path.join(dir, 'secret.txt'), 'secret');
  server = await startAssetServer({ audio: path.join(dir, 'mix.wav'), picture: path.join(dir, 'film.mp4') });
  audio = server.urls.audio;
  base = audio.slice(0, audio.lastIndexOf('/'));
});
after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

/** Sends the path exactly as given; fetch() would tidy up dot segments first. */
function raw(requestPath: string, method = 'GET'): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: new URL(audio).port, path: requestPath, method }, (res) => resolve(res.resume())).on('error', reject).end();
  });
}
const corsHeaders = (names: Iterable<string>) => [...names].filter((name) => name.toLowerCase().startsWith('access-control-'));

test('serves both files to a cross-origin page, on loopback, under a random token', async () => {
  assert.match(audio, /^http:\/\/127\.0\.0\.1:\d+\/a\/[0-9a-f]{48}\/audio\.wav$/);
  assert.equal(server.urls.picture, `${base}/picture.mp4`);
  const res = await fetch(audio, { headers: { Origin: 'http://localhost:3000' } });
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), AUDIO);
  const header = (name: string) => res.headers.get(name);
  assert.deepEqual(
    [header('content-type'), header('content-length'), header('accept-ranges'), header('cache-control')],
    ['audio/wav', String(AUDIO.length), 'bytes', 'no-store'],
  );
  assert.equal(header('access-control-allow-origin'), '*');
  assert.equal(header('access-control-expose-headers'), 'Content-Range, Content-Length, Accept-Ranges');
  assert.equal(header('access-control-allow-credentials'), null);

  const head = await fetch(server.urls.picture!, { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('content-length'), head.headers.get('content-type')], [200, '300000', 'video/mp4']);
  assert.equal(head.headers.get('access-control-allow-origin'), '*');

  const other = await startAssetServer({ audio: path.join(dir, 'mix.wav'), picture: null });
  try {
    assert.equal(other.urls.picture, undefined);
    assert.equal((await fetch(other.urls.audio.replace('audio.wav', 'picture.mp4'))).status, 404);
    assert.notEqual(new URL(other.urls.audio).pathname, new URL(audio).pathname);
  } finally {
    await other.close();
  }
});

test('answers one byte range', async () => {
  const size = AUDIO.length;
  for (const [range, start, end] of [['bytes=2-5', 2, 5], ['bytes=4-', 4, size - 1], ['bytes=-3', size - 3, size - 1], ['bytes=0-9999', 0, size - 1]] as const) {
    const res = await fetch(audio, { headers: { Range: range } });
    assert.equal(res.status, 206, range);
    assert.equal(res.headers.get('content-range'), `bytes ${start}-${end}/${size}`);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), AUDIO.subarray(start, end + 1));
  }
  for (const range of ['bytes=9999-', 'bytes=-0']) {
    const res = await fetch(audio, { headers: { Range: range } });
    assert.deepEqual([res.status, res.headers.get('content-range')], [416, `bytes */${size}`], range);
    assert.deepEqual(corsHeaders(res.headers.keys()), []);
  }
  for (const range of ['bytes=5-2', 'bytes=0-1,3-4', 'items=0-1', 'bytes=-']) {
    const res = await fetch(audio, { headers: { Range: range } });
    assert.equal(res.status, 200, range);
    await res.arrayBuffer();
  }
});

test('refuses everything else without a cross-origin header', async () => {
  const root = new URL(base).pathname;
  const wrong = `/a/${'0'.repeat(48)}/audio.wav`;
  for (const [requestPath, method, status] of [
    [wrong, 'GET', 404], ['/a/short/audio.wav', 'GET', 404], [`${root}/secret.txt`, 'GET', 404], [`${root}/mix.wav`, 'GET', 404],
    [`${root}/../secret.txt`, 'GET', 404], [`${root}/%2e%2e/secret.txt`, 'GET', 404], [`${root}/%2e%2e%2fsecret.txt`, 'GET', 404],
    [`${root}/audio%2ewav`, 'GET', 404], [`${root}/audio.wav?x=1`, 'GET', 404], [`${root}/audio.wav/`, 'GET', 404], [`${root}/x/audio.wav`, 'GET', 404],
    [`${root}/`, 'GET', 404], ['/', 'GET', 404], [wrong, 'HEAD', 404],
    [`${root}/audio.wav`, 'POST', 405], [`${root}/audio.wav`, 'PUT', 405], [`${root}/audio.wav`, 'OPTIONS', 405],
  ] as const) {
    const res = await raw(requestPath, method);
    assert.equal(res.statusCode, status, `${method} ${requestPath}`);
    assert.deepEqual(corsHeaders(Object.keys(res.headers)), [], `${method} ${requestPath}`);
  }
});

test('counts finished downloads by name, and closing ends open ones', async () => {
  const own = await startAssetServer({ audio: path.join(dir, 'mix.wav'), picture: path.join(dir, 'film.mp4') });
  try {
    await (await fetch(own.urls.audio)).arrayBuffer();
    await fetch(own.urls.audio, { method: 'HEAD' });
    await (await fetch(own.urls.picture!, { headers: { Range: 'bytes=0-99' } })).arrayBuffer();
    // The last byte can reach this process before the server has marked the answer as finished.
    for (let i = 0; i < 200 && own.stats()['picture.mp4'].completedGets === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(own.stats(), {
      'audio.wav': { completedGets: 1, bytesSent: AUDIO.length }, 'picture.mp4': { completedGets: 1, bytesSent: 100 },
    });
  } finally {
    await own.close();
  }
  // A connection of its own: fetch may reuse a pooled one, which is reset rather than refused.
  await assert.rejects(new Promise((resolve, reject) => {
    http.request(own.urls.audio, { agent: false }, resolve).on('error', reject).end();
  }), { code: 'ECONNREFUSED' });
});

test('a missing file is reported before anything listens', async () => {
  await assert.rejects(startAssetServer({ audio: path.join(dir, 'none.wav'), picture: null }), { code: 'ENOENT' });
});
