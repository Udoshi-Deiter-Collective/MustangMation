import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { registerAdminRoutes } from './adminAuth';
import { apiErrorHandler } from './errorHandler';
import { handleMediaUpload } from './mediaUpload';
import { correlationMiddleware } from './requestContext';
import {
  MAX_JSON_BODY_DEPTH, classifyBodyLimit, hasPrototypeKey, installBodyParsers, jsonDepthExceeds, resolveRequestLimits, type RequestLimits,
} from './requestLimits';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-limits-'));
const previousEnv = { DATA_DIR: process.env.DATA_DIR, MAX_VIDEO_UPLOAD_MB: process.env.MAX_VIDEO_UPLOAD_MB };
process.env.DATA_DIR = dataDir;
process.env.MAX_VIDEO_UPLOAD_MB = '10';

test.after(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(dataDir, { force: true, recursive: true });
});

async function withApp(limits: RequestLimits | undefined, run: (port: number) => Promise<void>) {
  const app = express();
  app.use(correlationMiddleware);
  installBodyParsers(app, limits);
  registerAdminRoutes(app);
  app.post('/api/pipeline/echo', (req, res) => {
    res.json({ ok: true, size: JSON.stringify(req.body).length });
  });
  app.post('/api/media/upload', handleMediaUpload);
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function post(port: number, route: string, body: string) {
  return fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
    body,
  });
}

async function assertJsonError(res: Response, status: number, fragment: string) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = (await res.json()) as { error: string; correlationId: string };
  assert.ok(body.error.includes(fragment), body.error);
  assert.equal(body.correlationId, res.headers.get('x-correlation-id'));
}

test('classifyBodyLimit routes each path to its limit class', () => {
  assert.equal(classifyBodyLimit('/api/media/upload'), 'upload');
  assert.equal(classifyBodyLimit('/api/topics/import/parse'), 'upload');
  assert.equal(classifyBodyLimit('/api/auth/login'), 'account');
  assert.equal(classifyBodyLimit('/api/admin/keys/gemini'), 'account');
  assert.equal(classifyBodyLimit('/api/media/transcode'), 'media');
  assert.equal(classifyBodyLimit('/api/mcp'), 'standard');
  assert.equal(classifyBodyLimit('/api/workspace'), 'standard');
});

test('classifyBodyLimit matches Express case-insensitive, trailing-slash-tolerant routing', () => {
  assert.equal(classifyBodyLimit('/API/AUTH/LOGIN'), 'account');
  assert.equal(classifyBodyLimit('/api/auth/login/'), 'account');
  assert.equal(classifyBodyLimit('/Api/Admin/Keys/gemini/'), 'account');
  assert.equal(classifyBodyLimit('/api/media/upload/'), 'upload');
  assert.equal(classifyBodyLimit('/API/MEDIA/UPLOAD'), 'upload');
  assert.equal(classifyBodyLimit('/API/TOPICS/IMPORT/PARSE/'), 'upload');
  assert.equal(classifyBodyLimit('/API/Media/Transcode/'), 'media');
  assert.equal(classifyBodyLimit('/api/authx'), 'standard');
});

for (const route of ['/API/AUTH/LOGIN', '/api/auth/login/', '/Api/Auth/Login/']) {
  test(`auth bodies over 16 KB return JSON 413 for ${route}`, async () => {
    await withApp(undefined, async (port) => {
      const res = await post(port, route, JSON.stringify({ email: 'a'.repeat(17 * 1024), password: 'x' }));
      await assertJsonError(res, 413, '16 KB');
    });
  });
}

function listUploadDirs(): string[] {
  const leftovers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.upload-')) leftovers.push(entry.name);
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
    }
  };
  walk(dataDir);
  return leftovers;
}

for (const route of ['/api/media/upload/', '/API/MEDIA/UPLOAD', '/Api/Media/Upload/']) {
  test(`JSON-typed upload to ${route} answers promptly and leaves no temp dir`, async () => {
    await withApp(undefined, async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}?topicCode=013&filename=clip.mp4`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ not: 'a video' }),
        signal: AbortSignal.timeout(15_000),
      });
      assert.ok(res.status >= 400 && res.status < 600, `status ${res.status}`);
      const body = (await res.json()) as { error: string; correlationId: string };
      assert.equal(typeof body.error, 'string');
      assert.equal(body.correlationId, res.headers.get('x-correlation-id'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(listUploadDirs(), []);
    });
  });
}

test('upload handler refuses an already-parsed body with JSON 400 and no temp dir', async () => {
  const app = express();
  app.use(correlationMiddleware);
  // Simulates any future middleware that drains the stream before the upload handler runs.
  app.post('/consumed-upload', express.json(), handleMediaUpload);
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/consumed-upload?topicCode=013&filename=clip.mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ not: 'a video' }),
      signal: AbortSignal.timeout(5_000),
    });
    await assertJsonError(res, 400, 'already read');
    assert.deepEqual(listUploadDirs(), []);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('resolveRequestLimits applies defaults, overrides and clamps', () => {
  const base = { standardJsonMb: 10, mediaJsonMb: 50, accountJsonKb: 16 };
  assert.deepEqual(resolveRequestLimits({}), { ...base, videoUploadMb: 10 });
  assert.equal(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: '2', STUDIO_MEDIA_JSON_LIMIT_MB: '80' }).standardJsonMb, 2);
  assert.equal(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: '2', STUDIO_MEDIA_JSON_LIMIT_MB: '80' }).mediaJsonMb, 80);
  assert.equal(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: 'abc' }).standardJsonMb, 10);
  assert.equal(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: '0' }).standardJsonMb, 1);
  assert.equal(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: '5000' }).standardJsonMb, 200);
  assert.equal(resolveRequestLimits({ STUDIO_MEDIA_JSON_LIMIT_MB: '5000' }).mediaJsonMb, 256);
  assert.equal(resolveRequestLimits({ STUDIO_MEDIA_JSON_LIMIT_MB: '1024' }).mediaJsonMb, 256);
  assert.equal(resolveRequestLimits({ STUDIO_MEDIA_JSON_LIMIT_MB: '257' }).mediaJsonMb, 256);
  assert.equal(resolveRequestLimits({ STUDIO_MEDIA_JSON_LIMIT_MB: '256' }).mediaJsonMb, 256);
  assert.equal(resolveRequestLimits({ STUDIO_MEDIA_JSON_LIMIT_MB: '255' }).mediaJsonMb, 255);
});

test('standard JSON over 10 MB returns JSON 413 with correlationId', async () => {
  await withApp(resolveRequestLimits({}), async (port) => {
    const res = await post(port, '/api/pipeline/echo', JSON.stringify({ blob: 'a'.repeat(11 * 1024 * 1024) }));
    await assertJsonError(res, 413, '10 MB');
  });
});

test('configured standard limit is honoured', async () => {
  await withApp(resolveRequestLimits({ STUDIO_JSON_LIMIT_MB: '1' }), async (port) => {
    const res = await post(port, '/api/pipeline/echo', JSON.stringify({ blob: 'a'.repeat(2 * 1024 * 1024) }));
    await assertJsonError(res, 413, '1 MB');
  });
});

test('auth bodies over 16 KB return JSON 413', async () => {
  await withApp(undefined, async (port) => {
    const res = await post(port, '/api/auth/login', JSON.stringify({ email: 'a'.repeat(17 * 1024), password: 'x' }));
    await assertJsonError(res, 413, '16 KB');
  });
});

test('malformed JSON returns 400 JSON', async () => {
  await withApp(undefined, async (port) => {
    const res = await post(port, '/api/pipeline/echo', '{"broken":');
    await assertJsonError(res, 400, 'The request body is not valid JSON.');
  });
});

function nestedArrayJson(depth: number): string {
  return '['.repeat(depth) + ']'.repeat(depth);
}

test('SEC-02-01: a JSON body nested deeper than the limit returns JSON 400 before any route runs', async () => {
  await withApp(undefined, async (port) => {
    const res = await post(port, '/api/pipeline/echo', nestedArrayJson(5_000));
    await assertJsonError(res, 400, 'nested too deeply');
    const health = await post(port, '/api/pipeline/echo', '{"ok":true}');
    assert.equal(health.status, 200);
  });
});

test('SEC-02-01: the nesting limit applies inside objects, to MCP bodies and to account routes', async () => {
  await withApp(undefined, async (port) => {
    const deepObject = '{"a":'.repeat(MAX_JSON_BODY_DEPTH) + '1' + '}'.repeat(MAX_JSON_BODY_DEPTH);
    assert.equal((await post(port, '/api/pipeline/echo', deepObject)).status, 200);
    const tooDeep = '{"writes":[' + nestedArrayJson(MAX_JSON_BODY_DEPTH) + ']}';
    await assertJsonError(await post(port, '/api/pipeline/echo', tooDeep), 400, 'nested too deeply');
    const mcp = await post(port, '/api/mcp', nestedArrayJson(3_000));
    assert.equal(mcp.status, 400);
    const rpc = (await mcp.json()) as { jsonrpc?: string; error?: { code?: number; message?: string } };
    assert.equal(rpc.jsonrpc, '2.0');
    assert.equal(rpc.error?.code, -32600);
    await assertJsonError(await post(port, '/api/auth/login', nestedArrayJson(2_000)), 400, 'nested too deeply');
  });
});

test('SEC-02-01: jsonDepthExceeds walks iteratively and counts containers only', () => {
  assert.equal(jsonDepthExceeds(JSON.parse(nestedArrayJson(200_000)), MAX_JSON_BODY_DEPTH), true);
  assert.equal(jsonDepthExceeds(JSON.parse(nestedArrayJson(MAX_JSON_BODY_DEPTH)), MAX_JSON_BODY_DEPTH), false);
  assert.equal(jsonDepthExceeds(JSON.parse(nestedArrayJson(MAX_JSON_BODY_DEPTH + 1)), MAX_JSON_BODY_DEPTH), true);
  assert.equal(jsonDepthExceeds({ a: 'x'.repeat(1000), b: [1, 2, { c: null }] }, 3), false);
  assert.equal(jsonDepthExceeds({ a: 'x'.repeat(1000), b: [1, 2, { c: [] }] }, 3), true);
  assert.equal(jsonDepthExceeds('scalar', 0), false);
  assert.equal(jsonDepthExceeds(undefined, 0), false);
});

test('SEC-02-02: a "__proto__" key anywhere in a JSON body is refused with JSON 400', async () => {
  await withApp(undefined, async (port) => {
    const res = await post(port, '/api/pipeline/echo', '{"writes":[{"value":{"__proto__":{"title":"x"}}}]}');
    await assertJsonError(res, 400, '"__proto__"');
    const ok = await post(port, '/api/pipeline/echo', '{"constructor":"a","prototype":"b","note":"__proto__"}');
    assert.equal(ok.status, 200);
  });
  assert.equal(hasPrototypeKey(JSON.parse('[{"a":[{"__proto__":1}]}]')), true);
  assert.equal(hasPrototypeKey({ __proto__: { a: 1 } }), false);
  assert.equal(hasPrototypeKey(JSON.parse('{"a":"__proto__"}')), false);
});

test('under-limit body passes through to the route', async () => {
  await withApp(undefined, async (port) => {
    const res = await post(port, '/api/pipeline/echo', JSON.stringify({ blob: 'a'.repeat(1024) }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; size: number };
    assert.equal(body.ok, true);
    assert.ok(body.size > 1024);
  });
});

function rawUpload(port: number, opts: { contentLength?: number; chunkedMb?: number }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const headers: Record<string, string | number> = { 'X-Studio-Request': '1' };
    if (opts.contentLength !== undefined) headers['Content-Length'] = opts.contentLength;
    else headers['Transfer-Encoding'] = 'chunked';
    const req = http.request(
      { host: '127.0.0.1', port, method: 'POST', path: '/api/media/upload?topicCode=013&filename=clip.mp4', headers },
      (res) => {
        let body = '';
        res.on('data', (c: Buffer) => (body += c.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    // The server may answer and close before the client finishes writing.
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET') reject(err);
    });
    if (opts.contentLength !== undefined) {
      req.write(Buffer.alloc(16));
    } else {
      const chunk = Buffer.alloc(1024 * 1024, 1);
      let sent = 0;
      const pump = () => {
        while (sent < (opts.chunkedMb ?? 0) && !req.destroyed) {
          sent += 1;
          if (!req.write(chunk)) {
            req.once('drain', pump);
            return;
          }
        }
        if (!req.destroyed) req.end();
      };
      pump();
    }
  });
}

test('upload declaring more than the limit returns JSON 413', async () => {
  await withApp(undefined, async (port) => {
    const res = await rawUpload(port, { contentLength: 11 * 1024 * 1024 });
    assert.equal(res.status, 413);
    const body = JSON.parse(res.body) as { error: string; correlationId: string };
    assert.equal(body.error, 'Video exceeds the 10 MB upload limit.');
    assert.equal(body.correlationId, res.headers['x-correlation-id']);
  });
});

test('chunked upload exceeding the limit returns JSON 413 and cleans its temp dir', async () => {
  await withApp(undefined, async (port) => {
    const res = await rawUpload(port, { chunkedMb: 11 });
    assert.equal(res.status, 413);
    const body = JSON.parse(res.body) as { error: string; correlationId: string };
    assert.ok(body.error.includes('10 MB'));
    assert.equal(body.correlationId, res.headers['x-correlation-id']);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(listUploadDirs(), []);
  });
});
