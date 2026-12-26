import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { CaptionWord, MediaProbeReport } from '../src/types/media';
import type { CaptionTimingsView, ProductionRun } from '../src/types/pipeline';
import { stripView } from '../src/utils/workspaceDiff';
import { createTestUser, principalFor, withPrincipal } from './testSupport/authHarness';
import { getProductionSettings, updateProductionSettings } from './adminSettings';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { readItem, recordRenderArtifact } from './db/workspaceRepository';
import { apiErrorHandler } from './errorHandler';
import { captionTokens } from './captionAlign';
import { recordedFontStatus, registerMediaQaRoutes, validateTimingEdit } from './mediaQaRoutes';
import { activateVersion, completeVersion, activeVersion, reserveVersion, type ArtifactVersionRecord } from './provenance/artifacts';
import { currentMasterInputs } from './provenance/chain';
import { assertMasterPublishable } from './provenance/publishGate';
import { masterInputRevision, runRevisions, sceneNarrationHashes } from './provenance/revisions';
import { renderCaptionBasis, timelineCaptionBasis } from './captionTimings';
import { timelineForTake } from './narrationClock';
import { registerProvenanceRoutes } from './provenance/routes';
import { correlationMiddleware } from './requestContext';
import { createSeedWorkspace } from './storage';
import type { TopicProvenance } from '../src/types/provenance';

const J = { 'Content-Type': 'application/json' };
const TITLE = () => createSeedWorkspace().topics.find((t) => t.id === 13)!.title;

function report(passed: boolean): MediaProbeReport {
  return {
    filename: 'x.mp4', sizeBytes: 1, durationSec: 30, width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac',
    videoBitrateMbps: 6, maxSilenceSec: 0, passedAllHardChecks: passed, qaSchema: 'measured-1',
    qaChecks: Array.from({ length: 11 }, (_, i) => ({ id: `c${i}`, label: `c${i}`, passed, measured: '', requirement: '' })),
  } as unknown as MediaProbeReport;
}

interface Spies { aligned: number; probes: number; drawn: CaptionWord[][]; frames: { timeSec: number; ends: number[] }[]; passed: boolean; hold: Promise<void> | null; fonts: unknown[]; sources: unknown[]; alignFails: boolean; alignDelayMs: number; alignSignals: Array<AbortSignal | undefined> }

async function withApp(run: (c: { base: string; db: TestDatabase; spies: Spies }) => Promise<void>): Promise<void> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const { user } = await createTestUser(db.sql, { role: 'editor' });
  const spies: Spies = { aligned: 0, probes: 0, drawn: [], frames: [], passed: true, hold: null, fonts: [], sources: [], alignFails: false, alignDelayMs: 0, alignSignals: [] };
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(withPrincipal(principalFor(user)));
  registerProvenanceRoutes(app, { sql: db.sql });
  registerMediaQaRoutes(app, {
    sql: db.sql,
    align: async (text, opts) => {
      spies.aligned += 1;
      spies.alignSignals.push(opts?.signal);
      if (spies.alignDelayMs) await new Promise((resolve) => setTimeout(resolve, spies.alignDelayMs));
      if (spies.alignFails) return null;
      const tokens = captionTokens(text);
      return { source: 'flite', costRatio: 0, words: tokens.map((t, i) => ({ text: t, start: i * 0.2, end: i * 0.2 + 0.15 })) };
    },
    probe: async (params: { measure?: { fonts?: unknown; source?: unknown } }) => {
      spies.probes += 1;
      spies.fonts.push(params.measure?.fonts);
      spies.sources.push(params.measure?.source);
      if (spies.hold) await spies.hold;
      return report(spies.passed);
    },
    alignerAvailable: async () => true,
    drawFrame: ((_ctx: unknown, input: { captionWords?: CaptionWord[]; timeSec: number; scenes: { endSec: number }[] }) => {
      spies.frames.push({ timeSec: input.timeSec, ends: input.scenes.map((s) => s.endSec) });
      if (input.captionWords) spies.drawn.push(input.captionWords);
    }) as never,
  });
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, db, spies });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    setSqlForTests(null);
    await db.drop();
  }
}

const getView = async (base: string) => (await (await fetch(`${base}/api/topics/13/caption-timings`)).json()) as CaptionTimingsView;
const put = (base: string, body: unknown) => fetch(`${base}/api/topics/13/caption-timings`, { method: 'PUT', headers: J, body: JSON.stringify(body) });
const times = (view: CaptionTimingsView, shift = 0) => view.words.map((w) => ({ start: w.start + shift, end: w.end + shift }));

async function addMaster(db: TestDatabase, details: Record<string, unknown> = { passedAllHardChecks: true }, provider: string | null = 'studio-render'): Promise<string> {
  const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
  const revs = runRevisions(run, TITLE())!;
  const rec = await reserveVersion(db.sql, {
    topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null,
    revisions: { storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, voiceover: revs.narration, input: masterInputRevision(currentMasterInputs(run, TITLE(), null, 'studio')) },
    jobId: null, provider, model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, rec.id, { details });
  await activateVersion(db.sql, rec.id);
  return rec.filename;
}

test('validateTimingEdit applies rounding and names the first bad word', () => {
  const base = [{ text: 'a', start: 0, end: 0.3 }, { text: 'b', start: 0.3, end: 0.6 }];
  const ok = validateTimingEdit(base, [{ start: 0.123, end: 0.456 }, { start: 0.5, end: 0.9 }], 2);
  assert.ok(ok.ok && ok.words[0].start === 0.12 && ok.words[0].text === 'a');
  for (const bad of [
    [{ start: 0, end: 0.3 }],
    [{ start: 0.3, end: 0.3 }, { start: 0.4, end: 0.5 }],
    [{ start: -1, end: 0.3 }, { start: 0.4, end: 0.5 }],
    [{ start: 0, end: 5 }, { start: 0.4, end: 0.5 }],
    [{ start: 0.5, end: 0.6 }, { start: 0.4, end: 0.7 }],
    [{ start: Number.NaN, end: 1 }, { start: 0.4, end: 0.7 }],
  ]) assert.equal(validateTimingEdit(base, bad, 2).ok, false);
  const second = validateTimingEdit(base, [{ start: 0.5, end: 0.6 }, { start: 0.4, end: 0.7 }], 2);
  assert.ok(!second.ok && second.message.includes('Word 2'));
});

test('GET caption timings: words from the aligner, cached per basis', async () => {
  await withApp(async ({ base, spies }) => {
    const view = await getView(base);
    assert.equal(view.available, true);
    assert.equal(view.source, 'flite');
    assert.match(view.basis, /^[a-f0-9]{64}$/);
    assert.equal(view.durationSec, 30);
    assert.ok(view.words.length > 10);
    const calls = spies.aligned;
    await getView(base);
    assert.equal(spies.aligned, calls, 'the baseline is reused');
    assert.equal((await fetch(`${base}/api/topics/99999/caption-timings`)).status, 404);
  });
});

test('GET reports why timings are unavailable', async () => {
  await withApp(async ({ base, db }) => {
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage3,scenes}', '[]'::jsonb) where topic_id = 13`;
    const v = await getView(base);
    assert.deepEqual([v.available, v.unavailableReason], [false, 'no_storyboard']);
  });
});

test('PUT saves edits, refuses bad input, resets and stales the master', async () => {
  await withApp(async ({ base, db }) => {
    const view = await getView(base);
    const masterName = await addMaster(db);
    const before = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    assert.equal(before.masterCurrent, true);

    assert.equal((await put(base, { basis: 'a'.repeat(64), words: times(view) })).status, 409);
    const stale = await put(base, { basis: 'a'.repeat(64), words: times(view) });
    assert.equal(((await stale.json()) as { code: string }).code, 'TIMINGS_STALE');
    assert.equal((await put(base, { basis: view.basis, words: times(view).slice(1) })).status, 400);
    assert.equal((await put(base, { basis: view.basis, words: times(view), extra: 1 })).status, 400);
    const bad = times(view); bad[3] = { start: 5, end: 4 };
    const badRes = await put(base, { basis: view.basis, words: bad });
    assert.equal(badRes.status, 400);
    assert.ok(((await badRes.json()) as { error: string }).error.includes('Word 4'));
    const late = times(view); late[0] = { start: 0, end: 31 };
    assert.equal((await put(base, { basis: view.basis, words: late })).status, 400);

    const shifted = times(view).map((w) => ({ start: w.start + 0.123, end: w.end + 0.123 }));
    const ok = await put(base, { basis: view.basis, words: shifted });
    assert.equal(ok.status, 200);
    const saved = (await ok.json()) as CaptionTimingsView;
    assert.equal(saved.source, 'editor');
    assert.equal(saved.words[0].start, Math.round(shifted[0].start * 100) / 100);
    assert.equal(saved.words[0].text, view.words[0].text);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.ok(run.stage4!.captionTimings!.edited!.by);

    const after = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    assert.equal(after.masterCurrent, false, 'the master is stale');
    assert.ok(masterName);

    const reset = await put(base, { basis: view.basis, reset: true });
    assert.equal(reset.status, 200);
    assert.equal(((await reset.json()) as CaptionTimingsView).source, 'flite');
    const run2 = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run2.stage4!.captionTimings, undefined);
  });
});

test('requalify: 404 without a master, 409 when stale', async () => {
  await withApp(async ({ base, db, spies }) => {
    const none = await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' });
    assert.equal(none.status, 404);
    assert.equal(((await none.json()) as { error: string }).error, 'There is no master to check.');
    await addMaster(db);
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage3,scenes,0,kineticText}', '"CHANGED"') where topic_id = 13`;
    const stale = await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' });
    assert.equal(stale.status, 409);
    const body = (await stale.json()) as { code: string; error: string };
    assert.deepEqual([body.code, body.error], ['MASTER_NOT_CURRENT', 'Render a current master first.']);
    assert.equal(spies.probes, 0);
  });
});

test('requalify makes a legacy master publishable, redraws with the edited words and audits', async () => {
  await withApp(async ({ base, db, spies }) => {
    const view = await getView(base);
    const shifted = times(view, 0.05);
    assert.equal((await put(base, { basis: view.basis, words: shifted })).status, 200);
    const name = await addMaster(db);
    const gate = () => assertMasterPublishable(db.sql, { topicCode: '013', filename: name, topicId: 13 });
    await assert.rejects(gate(), (e: Error & { code?: string }) => e.code === 'MASTER_QA_NOT_MEASURED');

    const res = await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { report: MediaProbeReport; versionId: number };
    assert.equal(body.report.qaChecks.length, 11);
    assert.equal(body.report.qaSchema, 'measured-1');
    const version = (await activeVersion(db.sql, '013', 'master'))!;
    assert.equal(body.versionId, version.id);
    assert.equal(version.details.qaSchema, 'measured-1');
    assert.equal(version.details.passedAllHardChecks, true);
    assert.ok(version.details.requalifiedAt && version.details.requalifiedBy);
    assert.ok(spies.drawn.length > 0);
    const expected = view.words.map((w, i) => ({ text: w.text, start: Math.round(shifted[i].start * 100) / 100, end: Math.round(shifted[i].end * 100) / 100 }));
    for (const words of spies.drawn) assert.deepEqual(words, expected);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'master.requalified'`;
    assert.equal(n, 1);
    await gate();
  });
});

test('a failing requalify keeps the master blocked', async () => {
  await withApp(async ({ base, db, spies }) => {
    spies.passed = false;
    const name = await addMaster(db);
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    await assert.rejects(
      assertMasterPublishable(db.sql, { topicCode: '013', filename: name, topicId: 13 }),
      (e: Error & { code?: string }) => e.code === 'MASTER_NOT_CURRENT',
    );
  });
});

test('a second requalify for the same topic is refused while one runs', async () => {
  await withApp(async ({ base, db, spies }) => {
    await addMaster(db);
    let release!: () => void;
    spies.hold = new Promise<void>((resolve) => { release = resolve; });
    const first = fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' });
    while (spies.probes === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' });
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { code: string }).code, 'REQUALIFY_IN_PROGRESS');
    release();
    assert.equal((await first).status, 200);
    spies.hold = null;
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
  });
});

test('requalify judges fonts from the render, never from the current host', async () => {
  await withApp(async ({ base, db, spies }) => {
    // A pre-Phase-5 master: re-running QA twice must keep saying "not recorded", even after the first re-run
    // has written qaSchema onto the version.
    await addMaster(db);
    for (let i = 0; i < 2; i++) assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    assert.deepEqual(spies.fonts, ['not_recorded', 'not_recorded']);
  });
  await withApp(async ({ base, db, spies }) => {
    // A master rendered with a missing face keeps failing on a host where every face loads, and vice versa.
    const fontStatus = { loaded: ['JetBrains Mono', 'DM Sans'], missing: ['Bricolage Grotesque'] };
    await addMaster(db, { passedAllHardChecks: false, qaSchema: 'measured-1', fontStatus });
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    assert.deepEqual(spies.fonts, [fontStatus]);
    const version = (await activeVersion(db.sql, '013', 'master'))!;
    assert.deepEqual(version.details.fontStatus, fontStatus);
  });
});

test('recorded font status falls back to the stored fonts check for this file, else not recorded', () => {
  const version = { filename: 'VID_013_master_v2.mp4', details: { qaSchema: 'measured-1' } } as unknown as ArtifactVersionRecord;
  const runWith = (filename: string, check: Record<string, unknown> | null) => ({
    stage4: { masterRender: { filename, report: { qaChecks: check ? [check] : [] } } },
  }) as unknown as ProductionRun;
  assert.deepEqual(
    recordedFontStatus(version, runWith('VID_013_master_v2.mp4', { id: 'bin-fonts', status: 'fail', measured: 'Missing: Bricolage Grotesque, DM Sans' })),
    { loaded: [], missing: ['Bricolage Grotesque', 'DM Sans'] },
  );
  assert.deepEqual(
    recordedFontStatus(version, runWith('VID_013_master_v2.mp4', { id: 'bin-fonts', status: 'pass', measured: 'JetBrains Mono, DM Sans' })),
    { loaded: ['JetBrains Mono', 'DM Sans'], missing: [] },
  );
  assert.equal(recordedFontStatus(version, runWith('VID_013_master_v1.mp4', { id: 'bin-fonts', status: 'fail', measured: 'Missing: DM Sans' })), 'not_recorded');
  assert.equal(recordedFontStatus(version, runWith('VID_013_master_v2.mp4', null)), 'not_recorded');
  const malformed = { ...version, details: { fontStatus: { loaded: 'DM Sans' } } } as unknown as ArtifactVersionRecord;
  assert.equal(recordedFontStatus(malformed, runWith('x.mp4', null)), 'not_recorded');
});

test('an estimate left by a failed flite run is not cached', async () => {
  await withApp(async ({ base, spies }) => {
    spies.alignFails = true;
    const first = await getView(base);
    assert.equal(first.source, 'estimated');
    const calls = spies.aligned;
    spies.alignFails = false;
    const second = await getView(base);
    assert.ok(spies.aligned > calls, 'alignment is retried');
    assert.equal(second.source, 'flite');
  });
});

test('requalify redraws the caption words the render recorded, not a recomputed baseline', async () => {
  await withApp(async ({ base, db, spies }) => {
    const rendered: CaptionWord[] = [{ text: 'RENDERED', start: 0.21, end: 0.5 }, { text: 'WORDS', start: 0.5, end: 0.9 }];
    await addMaster(db, { passedAllHardChecks: true, qaSchema: 'measured-1', captionWordsUsed: rendered });
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    assert.ok(spies.drawn.length > 0);
    for (const words of spies.drawn) assert.deepEqual(words, rendered);
    assert.equal(spies.aligned, 0, 'no baseline was recomputed');
  });
});

test('Re-run QA takes the master source from the version row, never from the client-writable run origin', async () => {
  await withApp(async ({ base, db, spies }) => {
    // A job render of the free studio voice records no provider and (before IN-02) no details.source.
    await addMaster(db, { passedAllHardChecks: true, qaSchema: 'measured-1' }, null);
    // An editor flips the run to "external": the studio master must still be measured as a studio render.
    await db.sql`update studio.runs set value = jsonb_set(value, '{origin}', '"external"') where topic_id = 13`;
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    assert.deepEqual(spies.sources, ['studio-render']);
  });
  await withApp(async ({ base, db, spies }) => {
    // An upload recorded by the server keeps its upload source.
    await addMaster(db, { passedAllHardChecks: true, qaSchema: 'measured-1', source: 'external-upload' });
    assert.equal((await fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST' })).status, 200);
    assert.deepEqual(spies.sources, ['external-upload']);
  });
});

test('concurrent GETs for the same narration share one baseline computation', async () => {
  let single = 0;
  await withApp(async ({ base, spies }) => {
    await getView(base);
    single = spies.aligned;
  });
  await withApp(async ({ base, spies }) => {
    spies.alignDelayMs = 30;
    const views = await Promise.all([getView(base), getView(base), getView(base)]);
    assert.equal(spies.aligned, single, 'aligned once, not once per request');
    for (const view of views) assert.deepEqual(view.words, views[0].words);
    assert.ok(spies.alignSignals.every((signal) => signal instanceof AbortSignal), 'the work can be cancelled');
  });
});

test('an abandoned GET cancels its baseline work', async () => {
  await withApp(async ({ base, spies }) => {
    spies.alignDelayMs = 200;
    const client = new AbortController();
    const pending = fetch(`${base}/api/topics/13/caption-timings`, { signal: client.signal }).catch(() => null);
    while (spies.alignSignals.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    client.abort();
    await pending;
    const signal = spies.alignSignals[0]!;
    for (let i = 0; i < 100 && !signal.aborted; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(signal.aborted, true);
    // A later request starts a fresh computation instead of joining the cancelled one.
    spies.alignDelayMs = 0;
    assert.equal((await getView(base)).available, true);
  });
});

async function lostUpload(db: TestDatabase, withArtifact = true): Promise<string> {
  const filename = await addMaster(db, { passedAllHardChecks: true, qaSchema: 'measured-1', source: 'external-upload' }, 'external-upload');
  if (withArtifact) {
    await recordRenderArtifact(db.sql, { topicCode: '013', source: 'external-upload', result: {
      filename, downloadUrl: `/api/media/download/013/${filename}`, narration: 'external-upload', source: 'external-upload',
      originalFilename: 'my-video.mp4', externalSourceTool: 'Veo', report: report(true),
    } });
  }
  await db.sql`update studio.runs set value = value #- '{stage4,masterRender}' where topic_id = 13`;
  return filename;
}
const requalify = (base: string) => fetch(`${base}/api/topics/13/master/requalify`, { method: 'POST', headers: J, body: '{}' });
const storedRun = async (db: TestDatabase) => (await readItem(db.sql, 'run', 13))!.value as ProductionRun;

test('Re-run QA restores an uploaded master the run lost', async () => {
  await withApp(async ({ base, db }) => {
    const filename = await lostUpload(db);
    const ticked = (await storedRun(db)).stage4!.youtubeUnlistedVerified;
    assert.equal((await requalify(base)).status, 200);
    const stage4 = (await storedRun(db)).stage4!;
    assert.equal(stage4.masterRender?.filename, filename);
    assert.equal(stage4.masterRender?.source, 'external-upload');
    assert.equal(stage4.masterRender?.originalFilename, 'my-video.mp4');
    assert.equal(stage4.masterRender?.report.qaSchema, 'measured-1');
    assert.equal(stage4.youtubeUnlistedVerified, ticked, 'same file, so the unlisted check stands');
  });
});

test('a lost upload is restored even without its artifact record, and a failing file stays failing', async () => {
  await withApp(async ({ base, db, spies }) => {
    const filename = await lostUpload(db, false);
    spies.passed = false;
    assert.equal((await requalify(base)).status, 200);
    const render = (await storedRun(db)).stage4!.masterRender!;
    assert.deepEqual([render.filename, render.source, render.report.passedAllHardChecks], [filename, 'external-upload', false]);
    assert.equal(render.downloadUrl, `/api/media/download/013/${filename}`);
  });
});

test('Re-run QA does not attach a studio render the run no longer records', async () => {
  await withApp(async ({ base, db }) => {
    await addMaster(db, { passedAllHardChecks: true, qaSchema: 'measured-1' });
    await db.sql`update studio.runs set value = value #- '{stage4,masterRender}' where topic_id = 13`;
    assert.equal((await requalify(base)).status, 200);
    assert.equal((await storedRun(db)).stage4!.masterRender, undefined);
  });
});

test('a version deleted while it is being re-checked is not put back on the run', async () => {
  await withApp(async ({ base, db, spies }) => {
    const filename = await lostUpload(db);
    let release = () => {};
    spies.hold = new Promise<void>((resolve) => { release = resolve; });
    const pending = requalify(base);
    while (spies.probes === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await db.sql`update studio.artifact_versions set status = 'purged', purged_at = now() where filename = ${filename}`;
    release();
    assert.equal((await pending).status, 409);
    assert.equal((await storedRun(db)).stage4!.masterRender, undefined);
  });
});

/** An active take of the current narration. `lastWordSec` spreads stored words over that long; null stores none. */
async function addTake(db: TestDatabase, lastWordSec: number | null): Promise<ArtifactVersionRecord> {
  const { scenes } = (await storedRun(db)).stage3!;
  const tokens = scenes.flatMap((s) => captionTokens(s.voiceover));
  const step = (lastWordSec ?? 0) / tokens.length;
  const rec = await reserveVersion(db.sql, {
    topicCode: '013', kind: 'voiceover', sceneNumber: null, fingerprint: 'c'.repeat(64), revisions: {}, jobId: null,
    provider: 'gemini', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, rec.id, { details: {
    sceneNarration: sceneNarrationHashes(scenes), captionsRoute: 'deepgram',
    ...(lastWordSec === null ? {} : {
      words: tokens.map((text, i) => ({ text, start: 0.3 + i * step, end: 0.3 + (i + 1) * step })), timingSource: 'transcript', leadTrimSec: 0.3,
    }),
  } });
  await activateVersion(db.sql, rec.id);
  return (await activeVersion(db.sql, '013', 'voiceover'))!;
}

test('a take with stored words supplies the editor\'s timings, and edits are saved under the take\'s own basis', async () => {
  await withApp(async ({ base, db, spies }) => {
    const take = await addTake(db, 28);
    const run = await storedRun(db);
    const timeline = timelineForTake(run.stage3!.scenes, run.format, take.details);
    assert.ok(timeline && !('problem' in timeline));
    const view = await getView(base);
    assert.equal(view.basis, timelineCaptionBasis({ scenes: run.stage3!.scenes, voiceover: take }));
    assert.deepEqual([view.available, view.source, view.provider], [true, 'provider', 'deepgram']);
    assert.deepEqual(view.words, timeline.words);
    assert.equal(view.durationSec, timeline.durationSec);
    assert.equal(spies.aligned, 0, 'nothing is aligned');

    // The basis this take would have had before the narration clock belongs to other timings.
    const older = renderCaptionBasis({
      scenes: run.stage3!.scenes, voiceover: { id: take.id, fingerprint: take.fingerprint, provider: 'gemini' }, routing: { voiceover: 'studio', captions: 'studio' },
    });
    const refused = await put(base, { basis: older, words: times(view) });
    assert.deepEqual([refused.status, ((await refused.json()) as { code: string }).code], [409, 'TIMINGS_STALE']);

    const moved = times(view).map((w, i) => (i === 4 ? { start: w.start + 0.2, end: w.end + 0.2 } : w));
    const saved = await put(base, { basis: view.basis, words: moved });
    assert.equal(saved.status, 200);
    const after = (await saved.json()) as CaptionTimingsView;
    assert.equal(after.source, 'editor');
    assert.equal(after.words[4].start, Math.round(moved[4].start * 100) / 100);
    const stored = (await storedRun(db)).stage4!.captionTimings!;
    assert.deepEqual([stored.basis, stored.edited!.basis, stored.baseline], [view.basis, view.basis, undefined]);
    assert.deepEqual((await storedRun(db)).stage3!.scenes, run.stage3!.scenes);

    assert.equal((await put(base, { basis: view.basis, reset: true })).status, 200);
    assert.equal((await storedRun(db)).stage4!.captionTimings, undefined);
    assert.deepEqual((await getView(base)).words, timeline.words);
  });
});

test('a take this format cannot use says why there are no timings, and stores nothing', async () => {
  await withApp(async ({ base, db }) => {
    await addTake(db, 20);
    const res = await fetch(`${base}/api/topics/13/caption-timings`);
    const body = (await res.json()) as { error: string; code: string };
    assert.deepEqual([res.status, body.code], [409, 'TIMINGS_UNAVAILABLE']);
    assert.match(body.error, /The voiceover runs 20\.3 seconds; this format needs at least 27/);
    assert.equal((await put(base, { basis: 'a'.repeat(64), words: [] })).status, 409);
    assert.equal((await storedRun(db)).stage4!.captionTimings, undefined);
  });
});

test('a take without stored words keeps the earlier basis and is measured as before', async () => {
  await withApp(async ({ base, db }) => {
    // Captions stay routed to a provider that has transcribed nothing yet, so the audio file itself is not needed.
    await initAdminSettings(db.sql, { refreshMs: 0 });
    const { routing, elevenLabsVoiceId } = getProductionSettings();
    const before = { ...routing };
    assert.equal(await updateProductionSettings({ ...before, captions: 'deepgram' }, elevenLabsVoiceId), true);
    try {
      const take = await addTake(db, null);
      const view = await getView(base);
      assert.equal(view.basis, renderCaptionBasis({
        scenes: (await storedRun(db)).stage3!.scenes, voiceover: { id: take.id, fingerprint: take.fingerprint, provider: 'gemini' },
        routing: { voiceover: before.voiceover, captions: 'deepgram' },
      }));
      assert.deepEqual([view.available, view.unavailableReason, view.durationSec], [false, 'provider_pending', 30]);
    } finally {
      resetAdminSettingsCacheForTests();
    }
  });
});

test('Re-run QA redraws a master at the times it was made with', async () => {
  await withApp(async ({ base, db, spies }) => {
    const take = await addTake(db, 28);
    const run = await storedRun(db);
    const timeline = timelineForTake(run.stage3!.scenes, run.format, take.details);
    assert.ok(timeline && !('problem' in timeline));
    const add = async (details: Record<string, unknown>): Promise<void> => {
      const revs = runRevisions(run, TITLE())!;
      const rec = await reserveVersion(db.sql, {
        topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null,
        revisions: { storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals,
          input: masterInputRevision(currentMasterInputs(run, TITLE(), take, 'studio', undefined, null, details)) },
        jobId: null, provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'Test',
      });
      await completeVersion(db.sql, rec.id, { details: { passedAllHardChecks: true, captionWordsUsed: null, ...details } });
      await activateVersion(db.sql, rec.id);
    };
    await add({ clock: 'narration-1' });
    assert.equal((await requalify(base)).status, 200);
    assert.deepEqual(spies.frames[0].ends, timeline.scenes.map((s) => s.endSec));
    assert.ok(spies.frames[spies.frames.length - 1].timeSec < timeline.durationSec);

    // A master from before the clock keeps the planned times, whatever its take holds now.
    spies.frames.length = 0;
    await add({});
    assert.equal((await requalify(base)).status, 200);
    assert.deepEqual(spies.frames[0].ends, run.stage3!.scenes.map((s) => s.endSec));
    assert.ok(spies.frames[spies.frames.length - 1].timeSec > 29.8);
  });
});
