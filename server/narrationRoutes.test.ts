/** GET /api/media/timeline/:topicCode on the real middleware stack: sessions, route policy and handler. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import type { ProductionRun } from '../src/types/pipeline';
import type { NarrationTimeline } from '../src/utils/narrationTimeline';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { withAccountWorkspace } from './db/accountWorkspaces';
import { bootstrapFixture, withExistingStoryboard } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { readItem } from './db/workspaceRepository';
import { setLogDestination } from './logger';
import { activateVersion, completeVersion, reserveVersion } from './provenance/artifacts';
import { takeClock, videoContent, videoContentRevision } from './provenance/wholeVideo';
import { createStudioApp, installApi } from './registerRoutes';
import { correlationMiddleware } from './requestContext';
import { createTestUser, principalFor } from './testSupport/authHarness';
import { saveVoiceoverTake } from './testSupport/voiceoverTake';

const CODE = '013';
const STARTS = [0, 4, 12, 21, 26.5];
interface Body {
  error?: string;
  timeline: NarrationTimeline | null;
  problem: string | null;
  planned: { durationSec: number; scenes: { sceneNumber: number; startSec: number; endSec: number }[] };
  timingSource: string | null;
  voiceover: { versionId: number; filename: string; leadTrimSec: number } | null;
  picture: { versionId: number; filename: string; filmSec: number | null; sync: { inSync: boolean; reason: string | null } | null } | null;
}

let db: TestDatabase;
let dataDir: string;
let server: ReturnType<ReturnType<typeof createStudioApp>['listen']>;
let base: string;
let editor: string;
let run: ProductionRun;
/** Runs a fixture in the signed-in editor's own account library, where the route looks. */
let asEditor: <T>(fn: () => Promise<T>) => Promise<T>;
const saved = { DATA_DIR: process.env.DATA_DIR, STUDIO_SETTINGS_KEY: process.env.STUDIO_SETTINGS_KEY };

const send = (url: string, cookie?: string): Promise<Response> => fetch(base + url, { headers: { 'X-Studio-Request': '1', ...(cookie ? { Cookie: cookie } : {}) } });
async function timeline(code = CODE): Promise<{ status: number; body: Body; text: string }> {
  const res = await send(`/api/media/timeline/${code}`, editor);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as Body, text };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-timeline-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'b'.repeat(64);
  db = await createTestDatabase();
  setSqlForTests(db.sql);
  await bootstrapFixture(db.sql, { dataDir });
  await initAdminSettings(db.sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');
  run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql: db.sql });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { user, password } = await createTestUser(db.sql, { role: 'editor' });
  const principal = principalFor(user);
  await withExistingStoryboard(db.sql,principal);
  assert.equal(principal.kind, 'user');
  asEditor = async (fn) => withAccountWorkspace(db.sql, principal as Extract<typeof principal, { kind: 'user' }>, fn);
  const login = await fetch(`${base}/api/auth/login`, {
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

test('a session is needed, exactly as for a download', async () => {
  for (const url of [`/api/media/timeline/${CODE}`, `/api/media/download/${CODE}/x.wav`]) assert.equal((await send(url)).status, 401, url);
});

test('without a voiceover the planned times are answered; another account\'s take is not', async () => {
  await saveVoiceoverTake(db.sql, CODE, run.stage3!.scenes, { starts: STARTS, totalSec: 29 });
  const { status, body } = await timeline();
  assert.equal(status, 200);
  assert.deepEqual([body.timeline, body.problem, body.timingSource, body.voiceover, body.picture], [null, null, null, null, null]);
  assert.equal(body.planned.durationSec, 30);
  assert.deepEqual(body.planned.scenes, run.stage3!.scenes.map((s) => ({ sceneNumber: s.sceneNumber, startSec: s.startSec, endSec: s.endSec })));
});

test('an unknown topic is 404 and an unsafe code is 400', async () => {
  assert.equal((await timeline('999')).status, 404);
  for (const code of ['..%2F013', '13;rm', '..%5C013']) assert.equal((await timeline(code)).status, 400, code);
});

test('a take answers its timeline and how the film fits it, and nothing private', async () => {
  const take = await asEditor(() => saveVoiceoverTake(db.sql, CODE, run.stage3!.scenes, { starts: STARTS, totalSec: 29 }));
  const film = await asEditor(async () => {
    const clock = await takeClock(db.sql, CODE, run);
    const content = await videoContent(db.sql, run, clock.timeline);
    const film = await reserveVersion(db.sql, {
      topicCode: CODE, kind: 'video', sceneNumber: null, fingerprint: 'f'.repeat(64), revisions: { input: videoContentRevision(content) }, jobId: null,
      provider: 'runway', model: 'muse_video_2', createdBy: null, createdByLabel: 'Private Name',
    });
    await completeVersion(db.sql, film.id, { details: { shots: content.shots, totalSec: 29, filmSec: 29, secretNote: 'provider-data' } });
    await activateVersion(db.sql, film.id);
    return film;
  });

  const { status, body, text } = await timeline();
  assert.equal(status, 200);
  assert.equal(body.problem, null);
  assert.equal(body.timeline!.durationSec, 29);
  assert.deepEqual(body.timeline!.scenes.map((s) => s.startSec), STARTS);
  assert.equal(body.timeline!.words[0].start, 0);
  assert.equal(body.timingSource, 'flite');
  assert.deepEqual(body.voiceover, { versionId: take, filename: 'VID_013_voiceover_v1.wav', leadTrimSec: 0 });
  assert.deepEqual(body.picture, { versionId: film.id, filename: 'VID_013_video_v1.mp4', filmSec: 29, sync: { inSync: true, reason: null } });
  assert.deepEqual(Object.keys(body).sort(), ['picture', 'planned', 'problem', 'timeline', 'timingSource', 'voiceover']);
  for (const hidden of [dataDir, 'renders/', 'provider-data', 'Private Name', 'sceneNarration', 'fingerprint', run.stage3!.scenes[0].voiceover]) {
    assert.ok(!text.includes(hidden), hidden);
  }

  await asEditor(() => saveVoiceoverTake(db.sql, CODE, run.stage3!.scenes, { starts: [0, 4, 14.5, 21, 26.5], totalSec: 29 }));
  const moved = (await timeline()).body.picture!.sync!;
  assert.equal(moved.inSync, false);
  assert.match(moved.reason!, /2\.5 seconds/);
});

test('a take outside the format window answers what to do instead of a timeline', async () => {
  const take = await asEditor(() => saveVoiceoverTake(db.sql, CODE, run.stage3!.scenes, { starts: [0, 2, 6, 10, 13], totalSec: 15 }));
  const { status, body } = await timeline();
  assert.equal(status, 200);
  assert.equal(body.timeline, null);
  assert.match(body.problem!, /needs at least 27\. Add about \d+ words/);
  assert.equal(body.voiceover!.versionId, take);
  assert.equal(body.planned.durationSec, 30);
  assert.equal(body.picture!.sync, null);
});
