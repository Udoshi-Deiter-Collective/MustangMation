/**
 * JOB-06: concurrent submissions through a real studio process respect the render limit, deduplicate, keep the
 * server responsive, time out cleanly and leave no FFmpeg process or work directory behind. Local FFmpeg only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { cloneRapidTopics, createJobProcessFixture, login, RAPID_TOPIC, submitJob, topicRenderFiles, workDirsUnder } from '../testSupport/jobProcessFixture';
import { ffmpegProcessesUnder, waitFor, type StudioProcess } from '../testSupport/studioProcess';

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];

test('JOB-06: load, dedup, concurrency limit, health and timeout cleanup', { timeout: 20 * 60_000 }, async () => {
  const fx = await createJobProcessFixture('mm-load-');
  let proc: StudioProcess | null = null;
  try {
    await cloneRapidTopics(fx.db, [201, 202, 203]);
    proc = await fx.start({ JOB_CONCURRENCY_RENDER: '2', JOB_POLL_INTERVAL_MS: '200' });
    const cookie = await login(proc.base, fx.email, fx.password);
    const base = proc.base;

    const plan = [RAPID_TOPIC, RAPID_TOPIC, RAPID_TOPIC, 201, 201, 201, 202, 202, 203, 203];
    const submits = await Promise.all(plan.map((topicId) => submitJob(base, cookie, { kind: 'render', topicId })));
    for (const s of submits) assert.equal(s.status, 202, JSON.stringify(s));
    const ids = new Set(submits.map((s) => s.job.id));
    assert.equal(ids.size, 4, 'ten submissions collapse to four jobs');
    const repeats = submits.filter((s) => s.deduplicated !== null);
    assert.equal(repeats.length, 6);
    for (const r of repeats) assert.ok(['running', 'succeeded'].includes(r.deduplicated as string));

    let maxRunning = 0;
    let maxHealthMs = 0;
    const monitor = setInterval(() => {
      void (async () => {
        const [{ n }] = await fx.db.sql<{ n: number }[]>`select count(*)::int as n from studio.jobs where kind = 'render' and state = 'running'`;
        maxRunning = Math.max(maxRunning, n);
        const t0 = Date.now();
        const res = await fetch(`${base}/api/health`);
        maxHealthMs = Math.max(maxHealthMs, Date.now() - t0);
        assert.equal(res.status, 200);
      })().catch((err: unknown) => { monitorError ??= err; });
    }, 250);
    let monitorError: unknown;
    try {
      await waitFor(async () => {
        const rows = await fx.db.sql<{ state: string }[]>`select state from studio.jobs where kind = 'render'`;
        return rows.length === 4 && rows.every((r) => TERMINAL.includes(r.state)) ? rows : null;
      }, 10 * 60_000, 500);
    } finally {
      clearInterval(monitor);
    }
    if (monitorError) throw monitorError;
    assert.ok(maxRunning <= 2, `render concurrency exceeded: ${maxRunning}`);
    assert.ok(maxHealthMs < 1500, `health took ${maxHealthMs} ms under load`);
    const states = await fx.db.sql<{ state: string; error_message: string | null }[]>`select state, error_message from studio.jobs where kind = 'render'`;
    for (const s of states) assert.equal(s.state, 'succeeded', s.error_message ?? '');
    for (const code of ['013', '201', '202', '203']) {
      const files = topicRenderFiles(fx.dataDir, code).filter((f) => f.endsWith('_master_v1.mp4'));
      assert.equal(files.length, 1, `${code}: ${files.join(',')}`);
    }
    assert.deepEqual(workDirsUnder(fx.dataDir), []);
    assert.deepEqual(ffmpegProcessesUnder(fx.dataDir), []);

    // Timeout phase: a fresh process with a 1 s render budget and no retries.
    await proc.stop();
    proc = await fx.start({ RENDER_TIMEOUT_SECONDS: '1', JOB_RETRY_MAX_ATTEMPTS: '1' });
    const cookie2 = await login(proc.base, fx.email, fx.password);
    const forced = await submitJob(proc.base, cookie2, { kind: 'render', topicId: RAPID_TOPIC, force: true });
    assert.equal(forced.status, 202);
    const health = fetch(`${proc.base}/api/health`).then((r) => r.status);
    const failed = await waitFor(async () => {
      const [row] = await fx.db.sql<{ state: string; error_code: string | null; error_message: string | null }[]>`select state, error_code, error_message from studio.jobs where id = ${forced.job.id}`;
      return row && TERMINAL.includes(row.state) ? row : null;
    }, 120_000, 250);
    assert.equal(await health, 200);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error_code, 'TIMED_OUT');
    // The retry policy stores a plain-language message (the env var name is only in the render error).
    assert.match(failed.error_message ?? '', /timed out/i);
    assert.equal((await fetch(`${proc.base}/api/health`)).status, 200);
    assert.deepEqual(ffmpegProcessesUnder(fx.dataDir), []);
    assert.deepEqual(workDirsUnder(fx.dataDir), []);
  } finally {
    await fx.cleanup([proc]);
  }
});
