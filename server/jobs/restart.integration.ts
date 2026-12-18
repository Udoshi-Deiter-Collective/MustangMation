/**
 * JOB-03 at the process level: a render killed mid-encode is rerun by another process without anyone waiting for the
 * lease to lapse first (CR-01: recovery is continuous, not boot-only), paid work that may have started is interrupted
 * (never resubmitted), a known provider task is resumed, and SIGTERM drains and releases leases.
 * Real studio processes, scratch database, local FFmpeg only.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { activeVersion } from '../provenance/artifacts';
import { createJobProcessFixture, login, RAPID_TOPIC, submitJob, workDirsUnder } from '../testSupport/jobProcessFixture';
import { ffmpegProcessesUnder, waitFor, type StudioProcess } from '../testSupport/studioProcess';

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const LEASE_SECONDS = 5;
const SWEEP_SECONDS = 2;
const ENV = {
  JOB_LEASE_SECONDS: String(LEASE_SECONDS), JOB_HEARTBEAT_SECONDS: '1', JOB_POLL_INTERVAL_MS: '200', JOB_SHUTDOWN_GRACE_SECONDS: '5',
  JOB_RECOVERY_INTERVAL_SECONDS: String(SWEEP_SECONDS),
};

interface Row {
  id: string; state: string; step: string; attempt: number; resumed_after_restart: boolean; locked_by: string | null;
  error_code: string | null; error_message: string | null; provider_task_id: string | null;
}

test('JOB-03: SIGKILL recovery, interruption rules, and SIGTERM drain', { timeout: 15 * 60_000 }, async () => {
  const fx = await createJobProcessFixture('mm-restart-');
  const procs: Array<StudioProcess | null> = [];
  const jobRow = async (id: string): Promise<Row> => (await fx.db.sql<Row[]>`
    select id, state, step, attempt, resumed_after_restart, locked_by, error_code, error_message, provider_task_id from studio.jobs where id = ${id}`)[0];
  const hex = (): string => randomBytes(32).toString('hex');
  try {
    // --- SIGKILL mid-encode -------------------------------------------------------------------------------------
    const a = await fx.start(ENV);
    procs.push(a);
    const cookieA = await login(a.base, fx.email, fx.password);
    const submitted = await submitJob(a.base, cookieA, { kind: 'render', topicId: RAPID_TOPIC });
    assert.equal(submitted.status, 202);
    const renderId = submitted.job.id;
    await waitFor(async () => (await jobRow(renderId)).step === 'encoding', 120_000, 100);
    // The replacement is already up (a restart faster than the lease): its boot-time recovery has nothing to see, so
    // only the periodic sweep can heal the job the killed process leaves behind.
    const b = await fx.start(ENV);
    procs.push(b);
    const deadOwner = (await jobRow(renderId)).locked_by;
    assert.ok(deadOwner);
    a.kill('SIGKILL');
    const killedAt = Date.now();
    await a.exit;

    // Paid work that may have started (no task id) and a paid job with a known provider task, both with dead leases.
    const ttsId = randomUUID();
    const clipId = randomUUID();
    const taskId = randomUUID();
    await fx.db.sql`
      insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, paid, provider, step, steps, attempt, spent_at,
        locked_by, locked_until, started_at, created_by_label, created_via)
      values (${ttsId}, 'tts', 13, '013', 'running', ${hex()}, 'tts:013', true, 'gemini', 'synthesizing', ${fx.db.sql.json(['queued', 'synthesizing'])}, 1, null,
        ${randomUUID()}, now() - interval '1 minute', now(), 'Seed', 'api')`;
    await fx.db.sql`
      insert into studio.jobs (id, kind, topic_id, topic_code, scene_number, state, fingerprint, serial_key, paid, provider, step, steps, attempt, spent_at,
        provider_task_id, locked_by, locked_until, started_at, created_by_label, created_via)
      values (${clipId}, 'scene_clip', 13, '013', 2, 'running', ${hex()}, 'clip:013:2', true, 'runway', 'processing', ${fx.db.sql.json(['queued', 'submitted', 'processing', 'downloading'])}, 1, now(),
        ${taskId}, ${randomUUID()}, now() - interval '1 minute', now(), 'Seed', 'api')`;
    const keyId = `seed-orphan-${randomBytes(4).toString('hex')}`;
    await fx.db.sql`
      insert into studio.idempotency_keys (scope, key, request_hash, state, locked_until, created_at, expires_at)
      values (${`jobs.submit|${fx.userId}`}, ${keyId}, ${hex()}, 'in_progress', now() + interval '30 seconds', now() - interval '1 minute', now() + interval '1 day')`;

    // No waiting for the lease: the running process releases the dead lease within about lease + sweep interval.
    await waitFor(async () => {
      const r = await jobRow(renderId);
      return r.state !== 'running' || r.locked_by !== deadOwner;
    }, 60_000, 100);
    const healedMs = Date.now() - killedAt;
    assert.ok(healedMs < (LEASE_SECONDS + SWEEP_SECONDS + 4) * 1000, `the dead lease was released after ${healedMs} ms`);

    const rendered = await waitFor(async () => {
      const r = await jobRow(renderId);
      return TERMINAL.includes(r.state) ? r : null;
    }, 5 * 60_000, 250);
    assert.equal(rendered.state, 'succeeded', rendered.error_message ?? '');
    assert.equal(rendered.resumed_after_restart, true);
    assert.equal(rendered.attempt, 2);
    // The killed attempt had reserved v1 (left pending); the rerun reserves the next number and is the active master.
    const master = await activeVersion(fx.db.sql, '013', 'master');
    assert.ok(master && master.version >= 1 && master.jobId === renderId);

    const tts = await jobRow(ttsId);
    assert.equal(tts.state, 'interrupted');
    assert.equal(tts.error_code, 'INTERRUPTED');
    assert.match(tts.error_message ?? '', /was not resubmitted/);

    const clip = await waitFor(async () => {
      const r = await jobRow(clipId);
      return TERMINAL.includes(r.state) ? r : null;
    }, 60_000, 250);
    assert.equal(clip.resumed_after_restart, true);
    assert.equal(clip.provider_task_id, taskId, 'the provider task id must be kept, never resubmitted');
    assert.notEqual(clip.state, 'succeeded');
    const [{ clips }] = await fx.db.sql<{ clips: number }[]>`select count(*)::int as clips from studio.jobs where kind = 'scene_clip'`;
    assert.equal(clips, 1, 'no second scene_clip job was created');

    const [key] = await fx.db.sql<{ expired: boolean }[]>`select locked_until <= now() as expired from studio.idempotency_keys where key = ${keyId}`;
    assert.equal(key.expired, true, 'the orphaned in-progress key was released');
    assert.deepEqual(workDirsUnder(fx.dataDir), []);
    assert.deepEqual(ffmpegProcessesUnder(fx.dataDir), []);

    // --- SIGTERM drain -----------------------------------------------------------------------------------------------
    const cookieB = await login(b.base, fx.email, fx.password);
    const forced = await submitJob(b.base, cookieB, { kind: 'render', topicId: RAPID_TOPIC, force: true });
    assert.equal(forced.status, 202);
    await waitFor(async () => (await jobRow(forced.job.id)).step === 'encoding', 120_000, 100);
    const started = Date.now();
    const exitCode = b.exit;
    await b.stop();
    assert.ok(Date.now() - started < 15_000, 'shutdown exceeded the grace period');
    // tsx relays SIGTERM and reports the signal convention (143) even when the server exited 0 on its own; a SIGKILL would be 137.
    assert.ok([0, 143].includes((await exitCode) as number), `unexpected exit code ${String(await exitCode)}`);
    const drained = await jobRow(forced.job.id);
    assert.equal(drained.state, 'queued');
    assert.equal(drained.resumed_after_restart, true);
    assert.equal(drained.locked_by, null);
    assert.deepEqual(ffmpegProcessesUnder(fx.dataDir), []);

    const c = await fx.start(ENV);
    procs.push(c);
    const finished = await waitFor(async () => {
      const r = await jobRow(forced.job.id);
      return TERMINAL.includes(r.state) ? r : null;
    }, 5 * 60_000, 250);
    assert.equal(finished.state, 'succeeded', finished.error_message ?? '');
    assert.deepEqual(workDirsUnder(fx.dataDir), []);
  } finally {
    await fx.cleanup(procs);
  }
});
