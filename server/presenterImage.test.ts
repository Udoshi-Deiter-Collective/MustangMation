/** The presenter image: validation, then the upload route on the real middleware stack. Every image is drawn here. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import zlib from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import type { ProductionRun } from '../src/types/pipeline';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { withAccountWorkspace } from './db/accountWorkspaces';
import { bootstrapFixture, withExistingStoryboard } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { applyWriteBatch, readItem } from './db/workspaceRepository';
import { setLogDestination } from './logger';
import { MAX_PRESENTER_IMAGE_BYTES, validatePresenterImage } from './presenterImage';
import { listVersions } from './provenance/artifacts';
import { createStudioApp, installApi } from './registerRoutes';
import { correlationMiddleware } from './requestContext';
import { getTopicRenderDir } from './storage';
import { createTestUser, principalFor } from './testSupport/authHarness';

const CODE = '013';
type Format = 'image/png' | 'image/jpeg' | 'image/webp';

function draw(width: number, height: number, format: Format = 'image/png', color = '#0E7C7B'): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#F5F0E6';
  ctx.fillRect(width / 4, height / 4, width / 2, height / 2);
  if (format === 'image/png') return canvas.toBuffer('image/png');
  return format === 'image/jpeg' ? canvas.toBuffer('image/jpeg') : canvas.toBuffer('image/webp');
}

/** A small file that claims to be a 27,000 x 48,000 picture. */
function pngBomb(): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(27_000, 0);
  header.writeUInt32BE(48_000, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.alloc(1_000_000))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Adds the EXIF orientation a phone writes for a picture stored on its side. */
function sidewaysJpeg(): Buffer {
  const jpeg = draw(1080, 1920, 'image/jpeg');
  const tiff = Buffer.from('49492a0008000000' + '0100' + '1201' + '0300' + '01000000' + '06000000' + '00000000', 'hex');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from('ffe1', 'hex'), length, body, jpeg.subarray(2)]);
}

const refusal = async (bytes: Buffer): Promise<{ refused: string; status: number }> => {
  const result = await validatePresenterImage(bytes);
  assert.ok('refused' in result, 'expected a refusal');
  return result;
};

let db: TestDatabase;
let dataDir: string;
let server: ReturnType<ReturnType<typeof createStudioApp>['listen']>;
let port: number;
let editor: string;
let asEditor: <T>(fn: () => Promise<T>) => Promise<T>;
const saved = { DATA_DIR: process.env.DATA_DIR, STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY };

const url = (code = CODE): string => `http://127.0.0.1:${port}/api/media/presenter-image/${code}`;
async function upload(body: Buffer | string, opts: { code?: string; type?: string; cookie?: string | null } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const cookie = opts.cookie === undefined ? editor : opts.cookie;
  const res = await fetch(url(opts.code), {
    method: 'POST', body: typeof body === 'string' ? body : new Uint8Array(body),
    headers: { 'X-Studio-Request': '1', 'Content-Type': opts.type ?? 'image/png', ...(cookie ? { Cookie: cookie } : {}) },
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}
/** Sends headers and `chunks`, and answers with the status even while the server has not read everything. */
function rawUpload(headers: Record<string, string | number>, chunks: Buffer[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(url(), { method: 'POST', headers: { 'X-Studio-Request': '1', Cookie: editor, 'Content-Type': 'image/png', ...headers } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
      req.destroy();
    });
    req.on('error', reject);
    req.flushHeaders();
    for (const chunk of chunks) req.write(chunk);
  });
}
const run = async (): Promise<ProductionRun> => asEditor(async () => (await readItem(db.sql, 'run', 13))!.value as ProductionRun);
const images = async () => asEditor(() => listVersions(db.sql, CODE, { kind: 'presenter_image' }));

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-presenter-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'b'.repeat(64);
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapFixture(db.sql, { dataDir });
  await initAdminSettings(db.sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');
  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql: db.sql });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
  const { user, password } = await createTestUser(db.sql, { role: 'editor' });
  const principal = principalFor(user);
  await withExistingStoryboard(db.sql,principal);
  asEditor = async (fn) => withAccountWorkspace(db.sql, principal as Extract<typeof principal, { kind: 'user' }>, fn);
  const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' }, body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(login.status, 200);
  editor = (login.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
});

after(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => { if (server) server.close(resolve); else resolve(null); });
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  await db?.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('PNG, JPEG and WebP pictures of the right shape are accepted by their bytes', async () => {
  for (const [format, ext] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']] as const) {
    const bytes = draw(1080, 1920, format);
    assert.deepEqual(await validatePresenterImage(bytes), { ext, width: 1080, height: 1920, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  assert.ok(!('refused' in await validatePresenterImage(draw(720, 1280))), 'the smallest 9:16 size');
});

test('the wrong shape or size is refused in words that say what to do', async () => {
  const wide = await refusal(draw(1920, 1080));
  assert.equal(wide.status, 422);
  assert.match(wide.refused, /1920 x 1080.*upright 9:16/);
  assert.match((await refusal(draw(400, 711))).refused, /400 x 711.*at least 720/);
  assert.match((await refusal(draw(1080, 1440))).refused, /upright 9:16/);
  assert.match((await refusal(draw(3400, 6040))).refused, /3400 x 6040.*6,000/);
  assert.match((await refusal(sidewaysJpeg())).refused, /on its side/);
  assert.equal((await refusal(Buffer.alloc(MAX_PRESENTER_IMAGE_BYTES + 1))).status, 413);
});

test('bytes that are not a picture are refused, and a damaged or huge one cannot take the server down', async () => {
  for (const bytes of [Buffer.from('just text'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920"/>'), Buffer.from('GIF89a'), Buffer.alloc(0)]) {
    assert.equal((await refusal(bytes)).status, 415);
  }
  assert.equal((await refusal(pngBomb())).status, 422);
  // In-process decoding with @napi-rs/canvas 0.1.100 ends the Node process on several of these.
  for (const format of ['image/png', 'image/jpeg', 'image/webp'] as const) {
    const whole = draw(1080, 1920, format);
    for (const length of [12, 20, 40, 100, whole.length >> 1, whole.length - 100]) {
      assert.equal((await refusal(whole.subarray(0, length))).status, 422, `${format} cut to ${length}`);
    }
  }
});

test('an upload is stored under our own name, versioned, recorded on the run and downloadable', async () => {
  const first = draw(1080, 1920);
  const one = await upload(first, { type: 'text/plain' });
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, { versionId: one.body.versionId, filename: 'VID_013_presenter_v1.png', width: 1080, height: 1920 });

  const second = draw(1080, 1920, 'image/jpeg', '#7A1F3D');
  const two = await upload(second);
  assert.equal(two.body.filename, 'VID_013_presenter_v2.jpg');
  assert.deepEqual((await run()).stage4!.presenterImage, {
    versionId: two.body.versionId, filename: 'VID_013_presenter_v2.jpg', width: 1080, height: 1920, sha256: createHash('sha256').update(second).digest('hex'),
  });
  assert.deepEqual((await images()).map((v) => [v.filename, v.status]), [['VID_013_presenter_v2.jpg', 'active'], ['VID_013_presenter_v1.png', 'superseded']]);
  for (const [name, bytes] of [['VID_013_presenter_v1.png', first], ['VID_013_presenter_v2.jpg', second]] as const) {
    const file = await fetch(`http://127.0.0.1:${port}/api/media/download/${CODE}/${name}`, { headers: { Cookie: editor } });
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }
});

test('refused uploads leave no version, no file and the run as it was', async () => {
  const before = JSON.stringify([await images(), (await run()).stage4]);
  const wide = await upload(draw(1920, 1080));
  assert.equal(wide.status, 422);
  assert.match(String(wide.body.error), /upright 9:16/);
  assert.equal((await upload(draw(400, 711))).status, 422);
  assert.equal((await upload('hello, I am image.png')).status, 415);
  assert.equal((await upload('{"image":"x"}', { type: 'application/json' })).status, 415);
  assert.equal((await upload('')).status, 400);
  assert.equal((await upload(draw(1080, 1920), { code: '999' })).status, 404);
  for (const code of ['..%2F013', '13;rm', '..%5C013']) assert.equal((await upload(draw(1080, 1920), { code })).status, 400, code);
  assert.equal((await upload(draw(1080, 1920), { cookie: null })).status, 401);
  assert.equal(JSON.stringify([await images(), (await run()).stage4]), before);
  const files = await asEditor(async () => fs.readdirSync(getTopicRenderDir(CODE)));
  assert.deepEqual(files.filter((name) => /presenter/.test(name)).sort(), ['VID_013_presenter_v1.png', 'VID_013_presenter_v2.jpg']);
});

test('an 11 MB upload is refused: before any of it is read when it says so, otherwise at the limit', async () => {
  const size = 11 * 1024 * 1024;
  assert.equal(await rawUpload({ 'Content-Length': size }, []), 413);
  assert.equal(await rawUpload({ 'Transfer-Encoding': 'chunked' }, Array.from({ length: 11 }, () => Buffer.alloc(1024 * 1024))), 413);
});

test('a topic without a storyboard is told to make one first', async () => {
  await asEditor(async () => {
    const stored = (await readItem(db.sql, 'run', 13))!;
    const { results } = await applyWriteBatch(db.sql, [{
      op: 'update', kind: 'run', id: 13, baseVersion: stored.version,
      changes: [{ field: 'stage3', base: (stored.value as ProductionRun).stage3, next: undefined }],
    }], { atomic: true });
    assert.equal(results[0].status, 'applied');
  });
  const res = await upload(draw(1080, 1920));
  assert.equal(res.status, 409);
  assert.match(String(res.body.error), /Generate a storyboard/);
});
