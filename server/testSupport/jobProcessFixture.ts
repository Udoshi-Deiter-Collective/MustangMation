/**
 * Shared scaffolding for the process-level job tests (load and restart): a scratch database with the seed workspace,
 * topic clones, a temp data dir, an admin login and a tiny job API client. Scratch resources only.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobView } from '../../src/types/jobs';
import { bootstrapStorage } from '../db/firstStart';
import { createTestDatabase, databaseExists, type TestDatabase } from '../db/testDb';
import { applyWriteBatch, readItem } from '../db/workspaceRepository';
import { createTestUser } from './authHarness';
import { startStudioProcess, type StudioProcess } from './studioProcess';

export const RAPID_TOPIC = 13;

export interface JobProcessFixture {
  db: TestDatabase;
  dataDir: string;
  settingsKey: string;
  email: string;
  password: string;
  userId: string;
  start(env?: Record<string, string | undefined>): Promise<StudioProcess>;
  cleanup(procs: Array<StudioProcess | null>): Promise<void>;
}

export async function createJobProcessFixture(prefix: string): Promise<JobProcessFixture> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const settingsKey = randomBytes(32).toString('hex');
  await bootstrapStorage(db.sql, { dataDir });
  const { user, password } = await createTestUser(db.sql, { role: 'admin' });
  return {
    db,
    dataDir,
    settingsKey,
    email: user.email,
    password: password as string,
    userId: user.id,
    start: (env = {}) => startStudioProcess({ dbUrl: db.url, dataDir, env: { RENDER_ENGINE: 'canvas', STUDIO_SETTINGS_KEY: settingsKey, JOB_POLL_INTERVAL_MS: '250', RETENTION_INTERVAL_HOURS: '0', ...env } }),
    async cleanup(procs) {
      for (const proc of procs) if (proc) await proc.stop().catch(() => undefined);
      fs.rmSync(dataDir, { recursive: true, force: true });
      await db.drop();
      assert.equal(await databaseExists(db.name), false);
    },
  };
}

/** Copies the seed rapid topic and run to new ids so several renders can run in parallel. */
export async function cloneRapidTopics(db: TestDatabase, ids: number[]): Promise<void> {
  const topic = (await readItem(db.sql, 'topic', RAPID_TOPIC))!.value as Record<string, unknown>;
  const run = (await readItem(db.sql, 'run', RAPID_TOPIC))!.value as Record<string, unknown>;
  const ops = ids.flatMap((id) => [
    { op: 'create' as const, kind: 'topic' as const, id, value: { ...topic, id, topicCode: String(id) } },
    { op: 'create' as const, kind: 'run' as const, id, value: { ...run, topicId: id } },
  ]);
  const res = await applyWriteBatch(db.sql, ops, { atomic: true });
  assert.ok(res.results.every((r) => r.status === 'applied'), JSON.stringify(res.results));
}

export async function login(base: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
}

export interface SubmitResult { status: number; job: JobView; deduplicated: string | null }

export async function submitJob(base: string, cookie: string, body: Record<string, unknown>, key: string = randomUUID()): Promise<SubmitResult> {
  const res = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Studio-Request': '1', cookie, 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { job: JobView; deduplicated: string | null };
  return { status: res.status, job: json.job, deduplicated: json.deduplicated };
}

export function topicRenderFiles(dataDir: string, code: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name.startsWith(`VID_${code}_`) && entry.name.endsWith('.mp4')) found.push(path.join(dir, entry.name));
    }
  };
  walk(dataDir);
  return found;
}

/** `.render-*` work directories anywhere under the data dir. */
export function workDirsUnder(dataDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.render-')) found.push(path.join(dir, entry.name));
      else walk(path.join(dir, entry.name));
    }
  };
  walk(dataDir);
  return found;
}
