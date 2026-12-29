import assert from 'node:assert/strict';
import test from 'node:test';
import { jobConfig } from './config';

test('defaults', () => {
  const c = jobConfig({});
  assert.deepEqual(c.concurrency, { render: 2, tts: 4, scene_clip: 4, video: 2 });
  assert.equal(c.leaseSeconds, 30);
  assert.equal(c.heartbeatSeconds, 5);
  assert.equal(c.recoveryIntervalMs, 10_000);
  assert.equal(c.maxRecoveries, 2);
  assert.deepEqual(c.retry, { maxAttempts: 3, baseDelayMs: 5000, maxDelayMs: 60000, totalCapMs: 120000 });
  assert.equal(c.renderTimeoutMs, 600_000);
  assert.equal(c.renderEngine, 'compositor');
  assert.equal(c.renderBrowserTabs, 4);
  assert.equal(c.compatWaitMs, 300_000);
  assert.equal(c.mcpWaitMaxMs, 900_000);
  assert.equal(c.workerEnabled, true);
  assert.deepEqual(c.retention, { failedDays: 7, supersededDays: 30, jobDays: 90, intervalHours: 24 });
});

test('values clamp or fall back', () => {
  assert.equal(jobConfig({ JOB_CONCURRENCY_RENDER: '99' }).concurrency.render, 8);
  assert.equal(jobConfig({ JOB_CONCURRENCY_RENDER: 'abc' }).concurrency.render, 2);
  assert.equal(jobConfig({ JOB_CONCURRENCY_RENDER: '1.5' }).concurrency.render, 2);
  assert.equal(jobConfig({ RENDER_TIMEOUT_SECONDS: '0' }).renderTimeoutMs, 1000);
  assert.equal(jobConfig({ JOB_RECOVERY_INTERVAL_SECONDS: '0' }).recoveryIntervalMs, 1000);
});

test('heartbeat stays below half the lease', () => {
  const c = jobConfig({ JOB_LEASE_SECONDS: '10', JOB_HEARTBEAT_SECONDS: '9' });
  assert.equal(c.leaseSeconds, 10);
  assert.equal(c.heartbeatSeconds, 4);
});

test('worker flag and retention switch', () => {
  assert.equal(jobConfig({ JOB_WORKER_ENABLED: 'false' }).workerEnabled, false);
  assert.equal(jobConfig({ JOB_WORKER_ENABLED: 'no' }).workerEnabled, true);
  assert.equal(jobConfig({ RETENTION_INTERVAL_HOURS: '0' }).retention.intervalHours, 0);
});

test('RENDER_ENGINE picks a known renderer or refuses to start', () => {
  assert.equal(jobConfig({ RENDER_ENGINE: 'remotion' }).renderEngine, 'remotion');
  assert.equal(jobConfig({ RENDER_ENGINE: 'canvas' }).renderEngine, 'canvas');
  assert.equal(jobConfig({ RENDER_ENGINE: 'compositor' }).renderEngine, 'compositor');
  for (const value of ['', ' ']) assert.equal(jobConfig({ RENDER_ENGINE: value }).renderEngine, 'compositor');
  for (const value of ['Remotion', 'ffmpeg', 'true']) {
    assert.throws(() => jobConfig({ RENDER_ENGINE: value }), { message: 'RENDER_ENGINE must be one of: canvas, remotion, compositor.' });
  }
});

test('render browser tabs clamp to 1-8', () => {
  const tabs = (value: string) => jobConfig({ RENDER_BROWSER_TABS: value }).renderBrowserTabs;
  assert.deepEqual(['0', '1', '6', '99', 'many'].map(tabs), [1, 1, 6, 8, 4]);
});
