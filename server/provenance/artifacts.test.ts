import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { getTopicRenderDir } from '../storage';
import {
  activateVersion, activeVersion, cancelVersion, completeVersion, failVersion, getVersion, listVersions,
  markMasterPublished, recordImportedMasterVersion, reserveVersion, toVersionView, versionFilename, type ReserveInput,
} from './artifacts';

const base = (over: Partial<ReserveInput> = {}): ReserveInput => ({
  topicCode: '013', kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null,
  provider: null, model: null, createdBy: null, createdByLabel: 'Test', ...over,
});

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try { await fn(db); } finally { await db.drop(); }
}

test('versionFilename follows the numbering scheme and rejects unsafe codes', () => {
  assert.equal(versionFilename('master', '013', 3), 'VID_013_1080x1920_30fps_master_v3.mp4');
  assert.equal(versionFilename('master', '013', 3, { failed: true }), 'VID_013_1080x1920_30fps_master_v3_failed.mp4');
  assert.equal(versionFilename('voiceover', '013', 2), 'VID_013_voiceover_v2.wav');
  assert.equal(versionFilename('clip', '013', 1, { sceneNumber: 4, taskId: 'abc-123' }), 'VID_013_scene_4_abc-123.mp4');
  assert.throws(() => versionFilename('master', '../x', 1));
  assert.equal(versionFilename('presenter_image', '013', 2, { ext: 'jpg' }), 'VID_013_presenter_v2.jpg');
  assert.throws(() => versionFilename('presenter_image', '013', 2), /file type/);
  assert.throws(() => versionFilename('presenter_image', '013', 2, { ext: 'svg' as 'png' }), /file type/);
});

test('reserve numbers versions and survives concurrent reserves', async () => {
  await withDb(async (db) => {
    const v1 = await reserveVersion(db.sql, base());
    assert.equal(v1.version, 1);
    assert.equal(v1.status, 'pending');
    await reserveVersion(db.sql, base());
    const [a, b] = await Promise.all([reserveVersion(db.sql, base()), reserveVersion(db.sql, base())]);
    assert.deepEqual([a.version, b.version].sort(), [3, 4]);
  });
});

test('a presenter image is versioned per topic, and an unknown kind is still refused (0013)', async () => {
  await withDb(async (db) => {
    const first = await reserveVersion(db.sql, base({ kind: 'presenter_image', ext: 'png' }));
    const second = await reserveVersion(db.sql, base({ kind: 'presenter_image', ext: 'webp' }));
    assert.deepEqual([first.filename, second.filename], ['VID_013_presenter_v1.png', 'VID_013_presenter_v2.webp']);
    await activateVersion(db.sql, first.id);
    assert.equal((await activateVersion(db.sql, second.id)).superseded?.id, first.id);
    await assert.rejects(db.sql`update studio.artifact_versions set kind = 'poster' where id = ${first.id}`, /artifact_versions_kind_check/);
    await assert.rejects(db.sql`update studio.artifact_versions set scene_number = 2 where id = ${first.id}`, /check constraint/);
    const [column] = await db.sql`select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'studio' and table_name = 'jobs' and column_name = 'provider_uploads'`;
    assert.deepEqual({ ...column }, { data_type: 'jsonb', is_nullable: 'YES', column_default: null });
  });
});

test('activate supersedes the previous active version; fail and cancel never activate', async () => {
  await withDb(async (db) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-'));
    try {
      const v1 = await reserveVersion(db.sql, base({ kind: 'voiceover' }));
      const v2 = await reserveVersion(db.sql, base({ kind: 'voiceover' }));
      await activateVersion(db.sql, v1.id);
      const res = await activateVersion(db.sql, v2.id);
      assert.equal(res.superseded?.id, v1.id);
      assert.equal((await getVersion(db.sql, v1.id))?.status, 'superseded');
      assert.ok((await getVersion(db.sql, v1.id))?.supersededAt);
      assert.equal((await activateVersion(db.sql, v2.id)).superseded, null);
      assert.equal((await activeVersion(db.sql, '013', 'voiceover'))?.id, v2.id);

      const v3 = await reserveVersion(db.sql, base({ kind: 'voiceover' }));
      const failed = await failVersion(db.sql, v3.id, { filename: 'VID_013_voiceover_v3_failed.wav' });
      assert.equal(failed.status, 'failed');
      await assert.rejects(() => activateVersion(db.sql, v3.id), /no longer be activated/);
      assert.equal((await activeVersion(db.sql, '013', 'voiceover'))?.id, v2.id);

      const v4 = await reserveVersion(db.sql, base({ kind: 'voiceover' }));
      const file = path.join(getTopicRenderDir('013', dataDir), v4.filename);
      fs.writeFileSync(file, 'x');
      await cancelVersion(db.sql, v4.id, dataDir);
      assert.equal(fs.existsSync(file), false);
      assert.equal((await getVersion(db.sql, v4.id))?.status, 'cancelled');
      const v5 = await reserveVersion(db.sql, base({ kind: 'voiceover' }));
      await cancelVersion(db.sql, v5.id, dataDir); // missing file is fine
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
});

test('list, filters, publish stamp, imported masters and views', async () => {
  await withDb(async (db) => {
    const m = await reserveVersion(db.sql, base());
    await completeVersion(db.sql, m.id, { details: { passedAllHardChecks: true } });
    await activateVersion(db.sql, m.id);
    const clip = await reserveVersion(db.sql, base({ kind: 'clip', sceneNumber: 2, taskId: 'T1' }));
    assert.equal(clip.filename, 'VID_013_scene_2_T1.mp4');
    const all = await listVersions(db.sql, '013');
    assert.equal(all.length, 2);
    assert.equal(all[0].id, clip.id);
    assert.equal((await listVersions(db.sql, '013', { kind: 'clip', sceneNumber: 2 })).length, 1);
    assert.equal(await markMasterPublished(db.sql, '013', m.filename), true);
    assert.equal(await markMasterPublished(db.sql, '013', m.filename), true);
    assert.equal(await markMasterPublished(db.sql, '013', 'nope.mp4'), false);

    const imp = await recordImportedMasterVersion(db.sql, '013', 'VID_013_external_ab12.mp4', {
      source: 'external-upload', passed: true, createdBy: null, createdByLabel: 'Test',
    });
    assert.equal(imp.status, 'active');
    assert.equal(imp.version, 2);
    assert.equal(imp.provider, 'external-upload');
    assert.equal((await getVersion(db.sql, m.id))?.status, 'superseded');
    const bad = await recordImportedMasterVersion(db.sql, '013', 'VID_013_external_cd34.mp4', {
      source: 'external-upload', passed: false, createdBy: null, createdByLabel: 'Test',
    });
    assert.equal(bad.status, 'failed');
    assert.equal((await activeVersion(db.sql, '013', 'master'))?.id, imp.id);

    const view = toVersionView((await getVersion(db.sql, m.id))!);
    assert.equal(view.downloadUrl, `/api/media/download/013/${m.filename}`);
    assert.equal(view.published, true);
    assert.equal(view.passedQa, true);
    assert.equal(toVersionView(clip).passedQa, null);
  });
});
