import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express from 'express';
import type { ZernioConnectionStatus } from '../src/types/auth';
import type { PublishingPackage } from '../src/types/pipeline';
import { decryptCredential, encryptCredential, getAdminSettings, updatePublishingSettings } from './adminSettings';
import { rotateStoredCredentials, writeCredentialCiphertext } from './adminSettingsStore';
import type { Principal } from './auth/context';
import { SERVICE_PRINCIPAL } from './auth/context';
import { registerZernioAccountRoutes, resetZernioRouteLimitsForTests } from './auth/zernioAccountRoutes';
import { runAutoPublishSweep } from './calendar/autoPublishScheduler';
import { createOrUpsertSchedule, getScheduleById } from './calendar/scheduleRepository';
import { updateSchedulingSettings } from './adminSettings';
import { runMigrations } from './db/migrate';
import type { Sql } from './db/pool';
import { withAccountWorkspace, accountWorkspaceId } from './db/accountWorkspaces';
import { apiErrorHandler } from './errorHandler';
import { idempotent } from './idempotency';
import { setLogDestination } from './logger';
import { publishEpisodeToAll, publishEpisodeToPlatform, type FetchLike } from './publishers';
import { correlationMiddleware, rebindRequestContext, runWithContext } from './requestContext';
import { useAdminSettingsTestDatabase } from './testSupport/adminSettingsDb';
import { createTestUser, principalFor, withPrincipal } from './testSupport/authHarness';
import { assertUserZernioKeysReadable, getZernioConnection, platformReadinessFor, saveZernioConnection, userZernioAad } from './userZernio';

const API = 'https://zernio.com/api/v1';
const KEY_A = 'sk_user_a_key_1234567890';
const KEY_B = 'sk_user_b_key_1234567890';
const SHARED = 'sk_shared_key_1234567890';
const A_TIKTOK = 'a'.repeat(24);
const B_TIKTOK = 'b'.repeat(24);
const POLL = { intervalMs: 0, timeoutMs: 1000 };
const NONE = { youtube: false, tiktok: false, instagram: false, facebook: false };

const PKG: PublishingPackage = {
  tiktok: { caption: 'Cap', pinnedComment: 'Q?' },
  youtubeShorts: { title: 'Title', description: 'Desc', relatedVideoLink: '' },
  instagramReels: { caption: 'IG', coverFrameSpec: '' },
  facebookReels: { caption: 'FB', fastTrackSlotDay: 1 },
};

type Account = { _id: string; platform: string; username?: string; isActive?: boolean };
const ACCOUNTS: Record<string, Account[]> = {
  [KEY_A]: [{ _id: A_TIKTOK, platform: 'tiktok', username: 'alice' }],
  [KEY_B]: [{ _id: B_TIKTOK, platform: 'tiktok', username: 'bob' }],
};

/** Zernio as seen by each key; an unknown key is a 401 and anything unexpected throws. */
function fakeZernio(accounts: Record<string, Account[]> = ACCOUNTS) {
  const calls: { url: string; method: string; auth?: string; body: unknown }[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, auth, body });
    if (method === 'PUT') return new Response(null, { status: 200 });
    const mine = accounts[(auth ?? '').replace('Bearer ', '')];
    if (!mine) return Response.json({ error: `bad key ${auth}` }, { status: 401 });
    if (url.startsWith(`${API}/accounts`)) {
      const platform = new URL(url).searchParams.get('platform');
      return Response.json({ accounts: mine.filter((a) => !platform || a.platform === platform) });
    }
    if (url === `${API}/media/presign`) {
      return Response.json({ uploadUrl: 'https://acct.r2.cloudflarestorage.com/x?sig=1', publicUrl: 'https://media.zernio.com/x.mp4' });
    }
    if (url === `${API}/posts`) {
      return Response.json({ post: { _id: 'post_1', platforms: [{ platform: 'tiktok', status: 'published', platformPostId: 'ext_1' }] } });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  };
  return { fetchFn, calls };
}

async function setup(t: TestContext) {
  const savedEnv = { key: process.env.ZERNIO_API_KEY, dir: process.env.DATA_DIR, settings: process.env.STUDIO_SETTINGS_KEY };
  delete process.env.ZERNIO_API_KEY;
  const settingsKey = randomBytes(32);
  process.env.STUDIO_SETTINGS_KEY = settingsKey.toString('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-user-zernio-'));
  process.env.DATA_DIR = dir;
  const filePath = path.join(dir, 'VID_013_master.mp4');
  fs.writeFileSync(filePath, 'mock-video');
  const { db } = await useAdminSettingsTestDatabase(t);
  t.after(() => {
    for (const [name, value] of [['ZERNIO_API_KEY', savedEnv.key], ['DATA_DIR', savedEnv.dir], ['STUDIO_SETTINGS_KEY', savedEnv.settings]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(await updatePublishingSettings({ transport: 'zernio' }), true);
  const alice = (await createTestUser(db.sql, { displayName: 'Alice', password: null })).user;
  const bob = (await createTestUser(db.sql, { displayName: 'Bob', password: null })).user;
  const input = { topicCode: '013', filename: 'VID_013_master.mp4', filePath, pkg: PKG };
  return { sql: db.sql, dir, alice, bob, input, settingsKey };
}

const as = <T>(userId: string | null, fn: () => T): T => runWithContext({ correlationId: 'test', user: 'x', userId }, fn);

async function connect(userId: string, key: string): Promise<void> {
  await saveZernioConnection(userId, key, ACCOUNTS[key]);
}

test('each user publishes only with their own key and account', async (t) => {
  const { alice, bob, input } = await setup(t);
  await connect(alice.id, KEY_A);
  await connect(bob.id, KEY_B);
  for (const [user, key, account] of [[alice, KEY_A, A_TIKTOK], [bob, KEY_B, B_TIKTOK]] as const) {
    const fake = fakeZernio();
    await as(user.id, () => publishEpisodeToPlatform('tiktok', input, fake.fetchFn, undefined, { poll: POLL }));
    const apiCalls = fake.calls.filter((c) => c.url.startsWith(API));
    assert.ok(apiCalls.length >= 3);
    for (const call of apiCalls) assert.equal(call.auth, `Bearer ${key}`);
    const post = apiCalls.find((c) => c.url === `${API}/posts`)?.body as { platforms: { accountId: string }[] };
    assert.equal(post.platforms[0].accountId, account);
  }
});

test('concurrent publishes by two users never mix keys', async (t) => {
  const { alice, bob, input } = await setup(t);
  await connect(alice.id, KEY_A);
  await connect(bob.id, KEY_B);
  const fakes = [fakeZernio(), fakeZernio()];
  await Promise.all([alice, bob].map((u, i) => as(u.id, () => publishEpisodeToAll({ ...input, platforms: ['tiktok'] }, fakes[i].fetchFn, undefined, POLL))));
  assert.ok(fakes[0].calls.filter((c) => c.auth).every((c) => c.auth === `Bearer ${KEY_A}`));
  assert.ok(fakes[1].calls.filter((c) => c.auth).every((c) => c.auth === `Bearer ${KEY_B}`));
});

test('no fallback: env, stored admin key and other users are never used', async (t) => {
  const { sql, alice, bob, input, settingsKey } = await setup(t);
  await connect(bob.id, KEY_B);
  process.env.ZERNIO_API_KEY = SHARED;
  await writeCredentialCiphertext('zernio', encryptCredential('zernio', SHARED, settingsKey), sql);
  for (const userId of [alice.id, null]) {
    const fake = fakeZernio();
    const isConnectError = (err: unknown) => {
      assert.match((err as Error).message, /Connect your Zernio account/);
      assert.equal((err as { statusCode?: number }).statusCode, 400);
      return true;
    };
    await assert.rejects(as(userId, () => publishEpisodeToPlatform('tiktok', input, fake.fetchFn)), isConnectError);
    await assert.rejects(as(userId, () => publishEpisodeToAll({ ...input, platforms: ['tiktok'] }, fake.fetchFn)), isConnectError);
    await assert.rejects(as(userId, () => publishEpisodeToAll(input, fake.fetchFn)), isConnectError);
    assert.equal(fake.calls.length, 0);
  }
});

test('a disabled user has no usable connection', async (t) => {
  const { sql, alice } = await setup(t);
  await connect(alice.id, KEY_A);
  assert.equal((await getZernioConnection(alice.id))?.apiKey, KEY_A);
  await sql`update studio.users set status = 'disabled', disabled_at = now() where id = ${alice.id}`;
  assert.equal(await getZernioConnection(alice.id), null);
});

test('readiness is per user and follows usable accounts, not key presence', async (t) => {
  const { alice, bob } = await setup(t);
  process.env.ZERNIO_API_KEY = SHARED;
  assert.deepEqual(await platformReadinessFor(alice.id), NONE);
  await connect(alice.id, KEY_A);
  assert.deepEqual(await platformReadinessFor(alice.id), { ...NONE, tiktok: true });
  assert.deepEqual(await platformReadinessFor(bob.id), NONE);
  assert.deepEqual(await platformReadinessFor(null), NONE);
  // Two accounts on one platform need a choice; an inactive account does not count.
  await saveZernioConnection(bob.id, KEY_B, [
    { _id: B_TIKTOK, platform: 'tiktok' }, { _id: 'c'.repeat(24), platform: 'tiktok' }, { _id: 'd'.repeat(24), platform: 'instagram', isActive: false },
  ]);
  assert.deepEqual(await platformReadinessFor(bob.id), NONE);
  assert.equal(await updatePublishingSettings({ transport: 'direct' }), true);
  assert.deepEqual(await platformReadinessFor(alice.id), getAdminSettings().platformReadiness);
});

test('ciphertext is bound to its user', async (t) => {
  const { sql, alice, bob, settingsKey } = await setup(t);
  await connect(alice.id, KEY_A);
  const [{ ciphertext }] = await sql<{ ciphertext: string }[]>`select ciphertext from studio.user_zernio_connections where user_id = ${alice.id}`;
  assert.ok(!Buffer.from(ciphertext, 'base64').toString('latin1').includes(KEY_A));
  assert.equal(decryptCredential(userZernioAad(alice.id), ciphertext, settingsKey), KEY_A);
  await sql`insert into studio.user_zernio_connections (user_id, ciphertext) values (${bob.id}, ${ciphertext})`;
  await assert.rejects(getZernioConnection(bob.id), /could not be read/);
});

test('settings key rotation re-encrypts per-user keys', async (t) => {
  const { sql, alice, bob, settingsKey } = await setup(t);
  await connect(alice.id, KEY_A);
  await connect(bob.id, KEY_B);
  const newKey = randomBytes(32);
  const count = await rotateStoredCredentials(sql, { oldKey: settingsKey, newKey, decrypt: decryptCredential, encrypt: encryptCredential });
  assert.equal(count, 2);
  process.env.STUDIO_SETTINGS_KEY = newKey.toString('hex');
  assert.equal((await getZernioConnection(alice.id))?.apiKey, KEY_A);
  assert.equal((await getZernioConnection(bob.id))?.apiKey, KEY_B);
  // A row the current key cannot open stops the whole rotation.
  await assert.rejects(
    rotateStoredCredentials(sql, { oldKey: settingsKey, newKey: randomBytes(32), decrypt: decryptCredential, encrypt: encryptCredential }),
    /Nothing was changed/,
  );
  assert.equal((await getZernioConnection(alice.id))?.apiKey, KEY_A);
});

// ── Routes ─────────────────────────────────────────────

async function startApp(t: TestContext, fetchFn: FetchLike, extra?: (app: express.Express) => void) {
  let principal: Principal | null = null;
  resetZernioRouteLimitsForTests();
  const app = express();
  app.use(correlationMiddleware, express.json(), rebindRequestContext);
  app.use((req, res, next) => withPrincipal(principal)(req, res, next));
  registerZernioAccountRoutes(app, { fetchFn });
  extra?.(app);
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (who: Principal | null, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    principal = who;
    const res = await fetch(base + route, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: (text ? JSON.parse(text) : null) as unknown };
  };
}

test('an editor manages only their own connection and the key never comes back', async (t) => {
  const lines: string[] = [];
  setLogDestination({ write: (m: string) => { lines.push(m); } }, 'debug');
  t.after(() => setLogDestination('stdout'));
  const { sql, alice, bob } = await setup(t);
  const call = await startApp(t, fakeZernio().fetchFn);
  const [a, b] = [principalFor(alice), principalFor(bob)];

  const saved = await call(a, 'PUT', '/api/account/zernio/key', { apiKey: ` ${KEY_A} ` });
  assert.equal(saved.status, 200, saved.text);
  const status = saved.json as ZernioConnectionStatus;
  assert.equal(status.connected, true);
  assert.equal(status.inUse, true);
  assert.deepEqual(status.accounts, [{ id: A_TIKTOK, platform: 'tiktok', label: 'alice' }]);
  assert.equal(((await call(b, 'GET', '/api/account/zernio')).json as ZernioConnectionStatus).connected, false);

  // Another user's account cannot be chosen.
  assert.equal((await call(a, 'PUT', '/api/account/zernio/accounts', { accountIds: { tiktok: B_TIKTOK } })).status, 400);
  const chosen = await call(a, 'PUT', '/api/account/zernio/accounts', { accountIds: { tiktok: A_TIKTOK } });
  assert.deepEqual((chosen.json as ZernioConnectionStatus).accountIds, { tiktok: A_TIKTOK });

  // Bob removing his (absent) connection leaves Alice's alone.
  assert.equal((await call(b, 'DELETE', '/api/account/zernio')).status, 204);
  const mine = await call(a, 'GET', '/api/account/zernio');
  assert.equal((mine.json as ZernioConnectionStatus).connected, true);

  const audit = JSON.stringify(await sql`select * from studio.audit_events`);
  for (const text of [saved.text, chosen.text, mine.text, audit, lines.join('')]) assert.ok(!text.includes(KEY_A));

  assert.equal((await call(a, 'DELETE', '/api/account/zernio')).status, 204);
  assert.equal(await getZernioConnection(alice.id), null);
  const actions = await sql<{ action: string }[]>`select action from studio.audit_events where target_type = 'zernio_connection' order by id`;
  assert.deepEqual(actions.map((r) => r.action), ['credential.saved', 'credential.removed']);
});

test('a rejected key is not saved and does not replace a working one', async (t) => {
  const { alice } = await setup(t);
  await connect(alice.id, KEY_A);
  const call = await startApp(t, fakeZernio().fetchFn);
  const res = await call(principalFor(alice), 'PUT', '/api/account/zernio/key', { apiKey: 'sk_wrong_key_000000' });
  // Not 401: the browser client treats a 401 as an ended session.
  assert.equal(res.status, 400);
  assert.match(res.text, /rejected/);
  assert.ok(!res.text.includes('sk_wrong_key_000000'));
  assert.equal((await getZernioConnection(alice.id))?.apiKey, KEY_A);
  for (const apiKey of ['', 'short', 'has space inside', 42, null]) {
    assert.equal((await call(principalFor(alice), 'PUT', '/api/account/zernio/key', { apiKey })).status, 400);
  }
});

test('refresh picks up new accounts and never switches away from a chosen account that disappeared', async (t) => {
  const { alice, input } = await setup(t);
  const accounts: Record<string, Account[]> = { [KEY_A]: [{ _id: A_TIKTOK, platform: 'tiktok' }] };
  const fake = fakeZernio(accounts);
  const call = await startApp(t, fake.fetchFn);
  const a = principalFor(alice);
  assert.equal((await call(a, 'POST', '/api/account/zernio/refresh')).status, 400);
  await call(a, 'PUT', '/api/account/zernio/key', { apiKey: KEY_A });
  await call(a, 'PUT', '/api/account/zernio/accounts', { accountIds: { tiktok: A_TIKTOK } });
  accounts[KEY_A] = [{ _id: 'e'.repeat(24), platform: 'youtube' }, { _id: 'f'.repeat(24), platform: 'tiktok' }];
  const res = await call(a, 'POST', '/api/account/zernio/refresh');
  assert.deepEqual((res.json as ZernioConnectionStatus).accountIds, { tiktok: A_TIKTOK });
  assert.deepEqual(await platformReadinessFor(alice.id), { ...NONE, youtube: true });
  await as(alice.id, () => publishEpisodeToPlatform('tiktok', input, fake.fetchFn, undefined, { poll: POLL }));
  const post = fake.calls.find((c) => c.url === `${API}/posts`)?.body as { platforms: { accountId: string }[] };
  assert.equal(post.platforms[0].accountId, A_TIKTOK); // Zernio rejects it; the other TikTok account is never used
});

test('service and anonymous principals cannot use the connection routes', async (t) => {
  await setup(t);
  const call = await startApp(t, fakeZernio().fetchFn);
  for (const who of [null, SERVICE_PRINCIPAL]) {
    assert.equal((await call(who, 'GET', '/api/account/zernio')).status, 401);
    assert.equal((await call(who, 'PUT', '/api/account/zernio/key', { apiKey: KEY_A })).status, 401);
    assert.equal((await call(who, 'DELETE', '/api/account/zernio')).status, 401);
  }
});

test('the same Idempotency-Key from two users publishes once for each, with their own key', async (t) => {
  const { alice, bob, input } = await setup(t);
  await connect(alice.id, KEY_A);
  await connect(bob.id, KEY_B);
  const fake = fakeZernio();
  const call = await startApp(t, fake.fetchFn, (app) => {
    app.post('/api/publish/tiktok', idempotent('publish.platform'), (_req, res, next) => {
      publishEpisodeToPlatform('tiktok', input, fake.fetchFn, undefined, { poll: POLL }).then((r) => res.json(r), next);
    });
  });
  const headers = { 'Idempotency-Key': 'same-key-for-both' };
  for (const user of [alice, bob, alice]) {
    assert.equal((await call(principalFor(user), 'POST', '/api/publish/tiktok', {}, headers)).status, 200);
  }
  assert.deepEqual(fake.calls.filter((c) => c.url === `${API}/posts`).map((c) => c.auth), [`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
});

// ── Scheduler ──────────────────────────────────────────

async function dueSlot(sql: Sql, user: { id: string; displayName: string }, createdBy: string, platformId: 'tiktok' | null = 'tiktok') {
  const principal = { kind: 'user', userId: user.id, displayName: user.displayName } as Extract<Principal, { kind: 'user' }>;
  const workspaceId = await accountWorkspaceId(sql, principal);
  return withAccountWorkspace(sql, principal, async () => {
    const [topic] = await sql<{ id: number }[]>`select id from studio.topics where workspace_id = ${workspaceId} order by id limit 1`;
    const [{ code }] = await sql<{ code: string }[]>`select value ->> 'topicCode' as code from studio.topics where workspace_id = ${workspaceId} and id = ${topic.id}`;
    const filename = `VID_${code}_master.mp4`;
    const stage = { stage4: { masterRender: { filename, source: 'studio-render' } }, stage5: { package: PKG } };
    await sql`
      insert into studio.runs (workspace_id, topic_id, value, change_seq) values (${workspaceId}, ${topic.id}, ${sql.json(stage as never)}, 1)
      on conflict (workspace_id, topic_id) do update set value = studio.runs.value || excluded.value, deleted_at = null`;
    const slot = await createOrUpsertSchedule(sql, {
      workspaceId, userId: createdBy, topicId: topic.id, platformId,
      estimatedPublishAt: new Date(Date.now() - 60_000).toISOString(), autoPublish: true, timezone: 'UTC',
    });
    await sql`insert into studio.artifact_versions (workspace_id, topic_code, kind, version, filename, status, created_by_label)
      values (${workspaceId}, ${code}, 'master', 1, ${filename}, 'active', 'T')`;
    return { workspaceId, slotId: slot.id };
  });
}

test('auto-publish uses the library owner, not whoever created the slot', async (t) => {
  const { sql, dir, alice, bob, input } = await setup(t);
  await updateSchedulingSettings({ autoPublishEnabled: true });
  await connect(alice.id, KEY_A);
  await connect(bob.id, KEY_B);
  await dueSlot(sql, alice, bob.id);
  const fake = fakeZernio();
  const res = await runAutoPublishSweep(sql, dir, {
    assertMasterPublishable: async () => undefined,
    pushCalendarUpdate: async () => undefined,
    zernioFetch: fake.fetchFn,
    publishEpisodeToPlatform: (platform, i) =>
      publishEpisodeToPlatform(platform, { ...i, filePath: input.filePath }, fake.fetchFn, undefined, { poll: POLL }),
  });
  assert.equal(res.published, 1, JSON.stringify(res));
  assert.ok(fake.calls.some((c) => c.url === `${API}/posts`));
  assert.ok(fake.calls.filter((c) => c.auth).every((c) => c.auth === `Bearer ${KEY_A}`));
  const [master] = await sql<{ published: boolean }[]>`select published_at is not null as published from studio.artifact_versions where kind = 'master'`;
  assert.equal(master.published, true, 'an auto-published master is protected from deletion and retention');
});

test('auto-publish fails the slot when the owner has no key or is disabled', async (t) => {
  const { sql, dir, alice, bob } = await setup(t);
  await updateSchedulingSettings({ autoPublishEnabled: true });
  process.env.ZERNIO_API_KEY = SHARED;
  await connect(bob.id, KEY_B);
  const noKey = await dueSlot(sql, alice, alice.id);
  const disabled = await dueSlot(sql, bob, bob.id);
  await sql`update studio.users set status = 'disabled', disabled_at = now() where id = ${bob.id}`;
  const fake = fakeZernio();
  const res = await runAutoPublishSweep(sql, dir, {
    assertMasterPublishable: async () => undefined,
    pushCalendarUpdate: async () => undefined,
    zernioFetch: fake.fetchFn,
    publishEpisodeToPlatform: async () => { throw new Error('must not publish'); },
  });
  assert.equal(res.failed, 2, JSON.stringify(res));
  assert.equal(fake.calls.length, 0);
  const a = await getScheduleById(sql, noKey.slotId, noKey.workspaceId);
  assert.equal(a?.status, 'failed');
  assert.match(a?.autoPublishError ?? '', /has not connected a Zernio account/);
  const b = await getScheduleById(sql, disabled.slotId, disabled.workspaceId);
  assert.equal(b?.status, 'failed');
  assert.match(b?.autoPublishError ?? '', /no active owner/);
});

test('an all-platform slot reports a connected platform it had to skip', async (t) => {
  const { sql, dir, alice, input } = await setup(t);
  await updateSchedulingSettings({ autoPublishEnabled: true });
  await connect(alice.id, KEY_A);
  const accounts = { [KEY_A]: [
    { _id: A_TIKTOK, platform: 'tiktok' }, { _id: 'c'.repeat(24), platform: 'youtube' }, { _id: 'd'.repeat(24), platform: 'youtube' },
  ] };
  const { slotId, workspaceId } = await dueSlot(sql, alice, alice.id, null);
  const fake = fakeZernio(accounts);
  const res = await runAutoPublishSweep(sql, dir, {
    assertMasterPublishable: async () => undefined,
    pushCalendarUpdate: async () => undefined,
    zernioFetch: fake.fetchFn,
    publishEpisodeToAll: (i) => publishEpisodeToAll({ ...i, filePath: input.filePath }, fake.fetchFn, undefined, POLL),
  });
  assert.equal(res.published, 1, JSON.stringify(res));
  const slot = await getScheduleById(sql, slotId, workspaceId);
  assert.match(slot?.autoPublishError ?? '', /Partial auto-publish; failed: youtube: skipped/);
  assert.ok(!/instagram|facebook/.test(slot?.autoPublishError ?? ''), 'platforms never set up are not reported');
});

test('production refuses to start when a user key does not open with the settings key', async (t) => {
  const { alice } = await setup(t);
  await connect(alice.id, KEY_A);
  const env = process.env.NODE_ENV;
  t.after(() => { if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env; });
  process.env.NODE_ENV = 'production';
  await assertUserZernioKeysReadable();
  process.env.STUDIO_SETTINGS_KEY = randomBytes(32).toString('hex');
  await assert.rejects(assertUserZernioKeysReadable(), /does not decrypt with STUDIO_SETTINGS_KEY/);
});

test('rolling back past 0010 and forward again keeps the saved connections', async (t) => {
  const { sql, alice } = await setup(t);
  await connect(alice.id, KEY_A);
  await sql`delete from studio.schema_migrations where version = '0010'`;
  assert.deepEqual((await runMigrations(sql)).applied, ['0010']);
  assert.equal((await getZernioConnection(alice.id))?.apiKey, KEY_A);
});
