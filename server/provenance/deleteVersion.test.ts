import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProductionRun, PublishReceipt } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { readItem, recordPublishReceipts } from '../db/workspaceRepository';
import { createSeedWorkspace } from '../storage';
import { activateVersion, activeVersion, getVersion, reserveVersion, toVersionView, type ArtifactVersionRecord } from './artifacts';
import { deleteMasterVersion } from './deleteVersion';
import { publishClaimedMaster } from './publishClaim';

const actor = { kind: 'anonymous', label: 'Ed' } as const;

interface Ctx {
  db: TestDatabase;
  make: (activate?: boolean, topicCode?: string) => Promise<{ v: ArtifactVersionRecord; file: string }>;
  del: (id: number) => Promise<void>;
  run: () => Promise<ProductionRun>;
}

async function withEnv(fn: (c: Ctx) => Promise<void>): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-delver-'));
  const db = await createTestDatabase();
  try {
    const ws = structuredClone(stripView(createSeedWorkspace()));
    // The sample topic ships marked published, which protects its current master.
    ws.topics.find((t) => t.id === 13)!.status = 'producing';
    const seeded = Object.values(ws.runs).find((r) => r.topicId === 13)!;
    const filename = 'VID_013_1080x1920_30fps_master_v2.mp4';
    seeded.stage4 = {
      ...seeded.stage4!, youtubeUnlistedVerified: true,
      masterRender: {
        filename, downloadUrl: `/api/media/download/013/${filename}`, narration: 'local-narration', source: 'studio-render',
        report: { filename, sizeBytes: 1, durationSec: 30, width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac', videoBitrateMbps: 6, maxSilenceSec: 0, passedAllHardChecks: true, qaChecks: [] },
      } as unknown as NonNullable<NonNullable<ProductionRun['stage4']>['masterRender']>,
    };
    await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
    await fn({
      db,
      make: async (activate = true, topicCode = '013') => {
        const v = await reserveVersion(db.sql, {
          topicCode, kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null,
          provider: 'studio-render', model: null, createdBy: null, createdByLabel: 'T',
        });
        if (activate) await activateVersion(db.sql, v.id);
        const dir = path.join(dataDir, 'renders', `topic_${topicCode}`);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, v.filename);
        fs.writeFileSync(file, 'x');
        return { v, file };
      },
      del: (versionId) => deleteMasterVersion(db.sql, { topicId: 13, versionId, actor, method: null, correlationId: null, dataDir }),
      run: async () => (await readItem(db.sql, 'run', 13))!.value as ProductionRun,
    });
  } finally {
    await db.drop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

const code = (expected: string) => (err: unknown) => (err as { code?: string }).code === expected;

test('deleting an older version removes its file only and keeps the current master', async () => {
  await withEnv(async ({ db, make, del, run }) => {
    const old = await make();
    const current = await make();
    await del(old.v.id);
    assert.equal(fs.existsSync(old.file), false);
    assert.equal(fs.existsSync(current.file), true);
    const view = toVersionView((await getVersion(db.sql, old.v.id))!);
    assert.deepEqual([view.status, view.downloadUrl, view.deletedBy], ['purged', null, 'Ed']);
    const { stage4 } = await run();
    assert.equal(stage4?.masterRender?.filename, current.v.filename);
    assert.equal(stage4?.youtubeUnlistedVerified, true);
    const [event] = await db.sql<{ details: Record<string, unknown> }[]>`select details from studio.audit_events where action = 'retention.purged'`;
    assert.deepEqual([event.details.reason, event.details.versionId, event.details.wasCurrent], ['editor_delete', old.v.id, false]);
    await del(old.v.id); // repeating it is harmless
  });
});

test('deleting the current version leaves the topic with no master and no unlisted check', async () => {
  await withEnv(async ({ db, make, del, run }) => {
    const old = await make();
    const current = await make();
    await del(current.v.id);
    assert.equal(fs.existsSync(current.file), false);
    assert.equal(fs.existsSync(old.file), true);
    assert.equal(await activeVersion(db.sql, '013', 'master'), null, 'the older version is not promoted');
    const { stage4 } = await run();
    assert.equal(stage4?.masterRender, undefined);
    assert.equal(stage4?.youtubeUnlistedVerified, false);
    const next = await make();
    assert.equal(next.v.version, 3, 'a deleted number is never reused');
  });
});

test('published, unfinished and foreign versions are refused with nothing changed', async () => {
  await withEnv(async ({ db, make, del, run }) => {
    const published = await make();
    const current = await make();
    const pending = await make(false);
    const other = await make(true, '014');
    await db.sql`update studio.artifact_versions set published_at = now() where id = ${published.v.id}`;
    await assert.rejects(del(published.v.id), code('VERSION_PUBLISHED'));
    await assert.rejects(del(pending.v.id), code('VERSION_IN_PROGRESS'));
    await assert.rejects(del(other.v.id), code('VERSION_NOT_FOUND'));
    await assert.rejects(del(999_999), code('VERSION_NOT_FOUND'));
    // Marked published by hand: the refusal must also roll back the change to the run.
    await db.sql`update studio.topics set value = jsonb_set(value, '{status}', '"published"') where id = 13`;
    await assert.rejects(del(current.v.id), code('VERSION_PUBLISHED'));
    assert.equal((await run()).stage4?.masterRender?.filename, current.v.filename);
    for (const { v, file } of [published, current, pending, other]) {
      assert.equal(fs.existsSync(file), true);
      assert.notEqual((await getVersion(db.sql, v.id))?.status, 'purged');
    }
  });
});

const receipt = (over: Partial<PublishReceipt> = {}): PublishReceipt => ({
  id: 'r1', platform: 'TikTok', platformId: 'tiktok', externalPostId: 'x', status: 'published', publishedAt: new Date().toISOString(), ...over,
});

test('a version cannot be deleted while it is being published, nor after', async () => {
  await withEnv(async ({ db, make, del }) => {
    const { v, file } = await make();
    await publishClaimedMaster(db.sql, '013', v.filename, async () => {
      // Replaced mid-upload: the claim, not the active status, is what holds the file.
      await make();
      await assert.rejects(del(v.id), code('VERSION_PUBLISHING'));
      return receipt();
    }, (r) => [r]);
    await assert.rejects(del(v.id), code('VERSION_PUBLISHED'));
    assert.equal(fs.existsSync(file), true);
    assert.deepEqual((await getVersion(db.sql, v.id))?.details.publishClaims, {});
  });
});

test('a failed publish releases the version, and a deleted version is never sent', async () => {
  await withEnv(async ({ db, make, del }) => {
    const { v } = await make();
    await assert.rejects(publishClaimedMaster(db.sql, '013', v.filename, async () => { throw new Error('platform down'); }, () => []), /platform down/);
    await publishClaimedMaster(db.sql, '013', v.filename, async () => receipt({ status: 'failed' }), (r) => [r]);
    await del(v.id);
    let sent = false;
    await assert.rejects(publishClaimedMaster(db.sql, '013', v.filename, async () => { sent = true; return receipt(); }, (r) => [r]), code('MASTER_NOT_CURRENT'));
    assert.equal(sent, false);
  });
});

test('a receipt protects the version that was current when it was posted, even once replaced', async () => {
  await withEnv(async ({ db, make, del }) => {
    const before = await make();
    const posted = await make();
    await recordPublishReceipts(db.sql, 13, [receipt()]);
    const after = await make();
    await assert.rejects(del(posted.v.id), code('VERSION_PUBLISHED'));
    await del(before.v.id);
    await del(after.v.id);
    assert.equal(fs.existsSync(posted.file), true);
  });
});

test('a publish time entered only in the calendar protects the version that was current then', async () => {
  await withEnv(async ({ db, make, del, run }) => {
    const { v } = await make();
    const current = await make();
    await db.sql`insert into studio.publication_schedules (workspace_id, topic_id, status, estimated_publish_at, actual_published_at, actual_source)
      select workspace_id, 13, 'published', now(), now(), 'manual' from studio.topics where id = 13`;
    await assert.rejects(del(current.v.id), code('VERSION_PUBLISHED'));
    assert.equal((await run()).stage4?.masterRender?.filename, current.v.filename);
    await del(v.id);
  });
});
