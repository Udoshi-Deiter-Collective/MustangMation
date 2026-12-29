import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SERVICE_PRINCIPAL } from './auth/context';
import { setSqlForTests } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { inspectFramesArgs, overlaysFrom, planSamples, visibleAt } from './frameInspection';
import { handleMcpJsonRpc, MCP_COMPACT_TOOLS, MCP_TOOLS } from './mcpServer';
import { activateVersion, completeVersion, reserveVersion } from './provenance/artifacts';
import { resolveArtifactFilePath } from './storage';
import { bootstrapFixture } from './testSupport/fixtureStart';
import type { ResolvedLayout } from '../src/video/props';

const VIDEO = { width: 1080, height: 1920, fps: 30, frameCount: 120 };
const LAYOUT: ResolvedLayout = {
  captions: [{ startSec: 0, endSec: 2, lines: [{ text: 'Ice floats on water', fontSize: 56, box: { x: 200, y: 1000, w: 600, h: 60 } }] }],
  stats: [{ sceneNumber: 1, text: '9%', fontSize: 200, box: { x: 300, y: 500, w: 400, h: 200 }, showFromSec: 1, hideAtSec: 3, tone: 'accent' }],
  texts: [{ sceneNumber: 1, kind: 'title', text: 'Too far left', fontSize: 60, box: { x: 10, y: 300, w: 400, h: 60 }, showFromSec: 0, hideAtSec: 1, tone: 'text' }],
  panels: [], brandMark: { x: 100, y: 280, w: 80, h: 80 }, fonts: {},
};

interface Ctx { db: TestDatabase; dataDir: string }
type Reply = { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] };

async function withDb(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verio-frames-'));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  try {
    await bootstrapFixture(db.sql, { dataDir });
    await fn({ db, dataDir });
  } finally {
    setSqlForTests(null);
    await db.drop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

/** A 30-frame master whose frame n is a flat grey of about 40 + 6n, so a neighbouring frame is recognisable. */
async function addMaster({ db, dataDir }: Ctx, details: Record<string, unknown> = {}): Promise<string> {
  const rec = await reserveVersion(db.sql, {
    topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null, revisions: {},
    jobId: null, provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'Test',
  });
  const file = resolveArtifactFilePath('013', rec.filename, dataDir);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', "color=black:s=216x384:r=30:d=1,geq=lum='40+6*N':cb=128:cr=128",
    '-c:v', 'libx264', '-qp', '4', '-pix_fmt', 'yuv420p', '-y', file]);
  await completeVersion(db.sql, rec.id, { details });
  await activateVersion(db.sql, rec.id);
  return file;
}

async function call(dataDir: string, name: string, args: Record<string, unknown>, compact = false): Promise<{ reply: Reply; body: Record<string, any> }> {
  const response = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { dataDir, identity: SERVICE_PRINCIPAL, compact });
  const reply = response?.result as Reply;
  return { reply, body: JSON.parse(reply.content[0].text!) };
}

async function greyOf(base64: string): Promise<{ grey: number; width: number; height: number }> {
  const image = await loadImage(Buffer.from(base64, 'base64'));
  const ctx = createCanvas(image.width, image.height).getContext('2d');
  ctx.drawImage(image, 0, 0);
  return { grey: ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data[0], width: image.width, height: image.height };
}
/** Limited-range luma as a decoder shows it. */
const shown = (frame: number) => ((40 + 6 * frame - 16) * 255) / 219;

test('planSamples maps times to the frame on screen and spreads defaults inside the video', () => {
  assert.deepEqual(planSamples({ times: [3.5, 3.532] }, VIDEO).map((s) => [s.frame, s.sampleTimeSec]), [[105, 3.5], [105, 3.5]]);
  assert.deepEqual(planSamples({}, VIDEO).map((s) => s.frame), [15, 45, 75, 105]);
  assert.throws(() => planSamples({ frames: [120] }, VIDEO), /past its end/);
  for (const fps of [24, 25, 30, 60, 30000 / 1001]) {
    for (let frame = 0; frame < 200; frame += 1) {
      const video = { ...VIDEO, fps, frameCount: 200 };
      const [{ sampleTimeSec }] = planSamples({ frames: [frame] }, video);
      assert.equal(planSamples({ times: [sampleTimeSec] }, video)[0].frame, frame, `${fps} fps, frame ${frame}`);
    }
  }
});

test('inspect_frames arguments: no filenames, no mixing of times and frames, bounded counts', () => {
  const ok = (args: unknown) => inspectFramesArgs.safeParse(args).success;
  assert.ok(ok({ topicId: 13 }));
  assert.ok(!ok({ topicId: 13, filename: '../../etc/passwd' }));
  assert.ok(!ok({ topicId: 13, times: [1], frames: [1] }));
  assert.ok(!ok({ topicId: 13, frames: Array.from({ length: 9 }, (_, i) => i) }));
  assert.ok(!ok({ topicId: 13, maxSize: 10_000 }));
});

test('overlaysFrom reports timing and the safe zone; the brand mark has no end', () => {
  const overlays = overlaysFrom(LAYOUT);
  assert.deepEqual(overlays.map((o) => [o.id, o.kind, o.insideSafeZone]), [
    ['caption-1-1', 'caption', true], ['stat-1', 'stat', true], ['text-1', 'title', false], ['brand', 'brand', true],
  ]);
  assert.deepEqual(overlays.filter((o) => visibleAt(o, 2)).map((o) => o.id), ['stat-1', 'brand']);
});

test('inspect_frames returns the exact frames asked for as JPEGs', () => withDb(async (ctx) => {
  await addMaster(ctx);
  const wanted = [0, 1, 14, 29];
  const { reply, body } = await call(ctx.dataDir, 'inspect_frames', { topicId: 13, frames: wanted, maxSize: 192 });
  assert.equal(reply.isError, undefined, reply.content[0].text);
  assert.deepEqual([body.frameCount, body.fps, body.width, body.height], [30, 30, 216, 384]);
  assert.deepEqual(body.samples.map((s: { frame: number }) => s.frame), wanted);
  const images = reply.content.slice(1);
  assert.equal(images.length, wanted.length);
  for (const [i, image] of images.entries()) {
    assert.deepEqual([image.type, image.mimeType], ['image', 'image/jpeg']);
    const { grey, width, height } = await greyOf(image.data!);
    assert.deepEqual([width, height], [108, 192]);
    assert.ok(Math.abs(grey - shown(wanted[i])) < 3, `frame ${wanted[i]}: grey ${grey}, expected ${shown(wanted[i])}`);
  }
  assert.ok(!JSON.stringify(reply).includes(ctx.dataDir), 'no absolute path leaves the server');
}));

test('inspect_frames: measurements only, frames past the end, no video, and a missing file', () => withDb(async (ctx) => {
  const none = await call(ctx.dataDir, 'inspect_frames', { topicId: 13 });
  assert.deepEqual([none.reply.isError, none.body.code], [true, 'NOT_FOUND']);
  const file = await addMaster(ctx);
  const facts = await call(ctx.dataDir, 'inspect_frames', { topicId: 13, includeImage: false });
  assert.deepEqual([facts.reply.content.length, facts.body.samples.length], [1, 4]);
  const past = await call(ctx.dataDir, 'inspect_frames', { topicId: 13, times: [5] });
  assert.deepEqual([past.reply.isError, past.body.code], [true, 'VALIDATION']);
  const invalid = await call(ctx.dataDir, 'inspect_frames', { topicId: 13, filename: 'x.mp4' });
  assert.deepEqual([invalid.reply.isError, invalid.body.code], [true, 'VALIDATION']);
  fs.rmSync(file);
  const missing = await call(ctx.dataDir, 'inspect_frames', { topicId: 13 });
  assert.match(missing.body.error, /missing from storage/);
}));

test('frame images are never stored under an idempotency key', () => withDb(async (ctx) => {
  await addMaster(ctx);
  await call(ctx.dataDir, 'inspect_frames', { topicId: 13, frames: [0], idempotencyKey: 'inspect-key-0001' });
  const second = await call(ctx.dataDir, 'inspect_frames', { topicId: 13, frames: [1], idempotencyKey: 'inspect-key-0001' });
  assert.equal(second.body.samples[0].frame, 1);
}));

test('list_overlays reads the recorded layout, filters by time, and says when none was recorded', () => withDb(async (ctx) => {
  await addMaster(ctx);
  const none = await call(ctx.dataDir, 'list_overlays', { topicId: 13 });
  assert.deepEqual([none.reply.isError, none.body.code], [true, 'LAYOUT_NOT_RECORDED']);
  await addMaster(ctx, { captionLayout: LAYOUT });
  const all = await call(ctx.dataDir, 'list_overlays', { topicId: 13 });
  assert.equal(all.body.total, 4);
  const now = await call(ctx.dataDir, 'list_overlays', { topicId: 13, timeSec: 2 });
  assert.deepEqual(now.body.overlays.map((o: { id: string }) => o.id), ['stat-1', 'brand']);
}));

test('compact mode advertises two tools that reach the whole catalogue', () => withDb(async (ctx) => {
  const list = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { identity: SERVICE_PRINCIPAL, compact: true });
  assert.deepEqual((list?.result as { tools: unknown }).tools, MCP_COMPACT_TOOLS);
  const all = await call(ctx.dataDir, 'search_studio_tools', {}, true);
  assert.deepEqual(all.body.tools.map((t: { name: string }) => t.name), MCP_TOOLS.map((t) => t.name));
  const exact = await call(ctx.dataDir, 'search_studio_tools', { query: 'inspect_frames' }, true);
  assert.deepEqual(exact.body.tools[0].inputSchema.required, ['topicId']);

  const ran = await call(ctx.dataDir, 'run_studio_tool', { name: 'list_topics', arguments: { limit: 1 } }, true);
  assert.equal(ran.body.count, 1);
  const [audit] = await ctx.db.sql<{ target_id: string }[]>`select target_id from studio.audit_events
    where action = 'mcp.tool_called' order by id desc limit 1`;
  assert.equal(audit.target_id, 'list_topics', 'the audit names the tool that really ran');

  for (const args of [{}, { name: 'run_studio_tool', arguments: { name: 'list_topics' } }]) {
    assert.equal((await call(ctx.dataDir, 'run_studio_tool', args, true)).reply.isError, true);
  }
  assert.equal((await call(ctx.dataDir, 'run_studio_tool', { name: 'list_topics' })).reply.isError, true, 'only in compact mode');
  const anonymous = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_studio_tool', arguments: { name: 'list_topics' } } }, { compact: true });
  assert.equal(anonymous?.error?.code, -32001);
}));
