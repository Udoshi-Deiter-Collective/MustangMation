import assert from 'node:assert/strict';
import test from 'node:test';
import postgres from 'postgres';
import type { PipelineWorkspaceState } from '../../src/types/pipeline';
import type { ItemWrite, ItemWriteResult } from '../../src/types/storage';
import { applyFeedbackActionToWorkspace } from '../../src/utils/feedbackEngine';
import { diffWorkspace, stripView } from '../../src/utils/workspaceDiff';
import { createSeedWorkspace } from '../storage';
import { replaceWorkspaceData } from './replaceWorkspace';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';
import { applyWriteBatch, commitWorkspaceEdit, listChangesSince, readSnapshot } from './workspaceRepository';

type Pool = ReturnType<typeof postgres>;

async function withDb(fn: (db: TestDatabase, pool: Pool) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  const pool = postgres(db.url, { max: 10, onnotice: () => {} });
  try {
    await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
    await fn(db, pool);
  } finally {
    await pool.end({ timeout: 5 });
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
}

const topicUpdate = (id: number, version: number, field: string, base: unknown, next: unknown): ItemWrite => ({
  op: 'update', kind: 'topic', id, baseVersion: version, changes: [{ field, base, next }],
});

const statuses = (results: ItemWriteResult[]) => results.map((r) => r.status);

test('two editors and an MCP-path writer keep every change', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const t13 = snap.workspace.topics.find((t) => t.id === 13)!;
      const view: PipelineWorkspaceState = { ...snap.workspace, activeTopicId: 13, activeStage: 5 };
      const action = snap.workspace.runs[13].stage5!.feedbackActions.find((a) => !a.applied)!;
      const next = stripView(applyFeedbackActionToWorkspace(view, 13, action.id));
      const mcpWrites = diffWorkspace(snap.workspace, next, snap.versions);
      const mcpTouchesTopic13 = mcpWrites.some((w) => w.kind === 'topic' && w.id === 13);

      const [a, b, mcp] = await Promise.all([
        applyWriteBatch(pool, [topicUpdate(13, 1, 'title', t13.title, 'Editor A title')]),
        applyWriteBatch(pool, [topicUpdate(13, 1, 'learningPearl', t13.learningPearl, 'Editor B pearl')]),
        commitWorkspaceEdit(pool, snap, next),
      ]);
      assert.deepEqual(statuses(a.results), ['applied']);
      assert.deepEqual(statuses(b.results), ['applied']);
      assert.ok(mcp.results.every((r) => r.status === 'applied' || r.status === 'unchanged'));

      const final = await readSnapshot(db.sql);
      const topic = final.workspace.topics.find((t) => t.id === 13)!;
      assert.equal(topic.title, 'Editor A title');
      assert.equal(topic.learningPearl, 'Editor B pearl');
      assert.equal(final.workspace.runs[13].stage5!.feedbackActions.find((x) => x.id === action.id)!.applied, true);
      assert.deepEqual(
        final.workspace.learnedHooks.map((h) => h.id).sort(),
        next.learnedHooks.map((h) => h.id).sort(),
      );
      assert.deepEqual(final.workspace.learnedTemplates.map((t) => t.id).sort(), next.learnedTemplates.map((t) => t.id).sort());
      assert.equal(final.versions.topic[13], 1 + 2 + (mcpTouchesTopic13 ? 1 : 0));
    });
  }
});

test('20 concurrent single-topic edits from one stale snapshot all apply', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const writes = Array.from({ length: 20 }, (_, i) => {
        const t = snap.workspace.topics.find((x) => x.id === i + 1)!;
        return applyWriteBatch(pool, [topicUpdate(t.id, 1, 'title', t.title, `Edited ${t.id}`)]);
      });
      const out = await Promise.all(writes);
      assert.ok(out.every((r) => r.results[0].status === 'applied'));
      const final = await readSnapshot(db.sql);
      for (let id = 1; id <= 20; id += 1) assert.equal(final.workspace.topics.find((t) => t.id === id)!.title, `Edited ${id}`);
    });
  }
});

test('a same-field race yields exactly one applied write and one conflict', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const t13 = snap.workspace.topics.find((t) => t.id === 13)!;
      const [x, y] = await Promise.all([
        applyWriteBatch(pool, [topicUpdate(13, 1, 'title', t13.title, 'X')]),
        applyWriteBatch(pool, [topicUpdate(13, 1, 'title', t13.title, 'Y')]),
      ]);
      const results = [x.results[0], y.results[0]];
      const applied = results.filter((r) => r.status === 'applied');
      const conflicts = results.filter((r) => r.status === 'conflict');
      assert.equal(applied.length, 1);
      assert.equal(conflicts.length, 1);
      const final = await readSnapshot(db.sql);
      const title = final.workspace.topics.find((t) => t.id === 13)!.title;
      const loser = conflicts[0];
      if (loser.status === 'conflict') {
        assert.equal(loser.conflicts[0].theirs, title);
        assert.equal(loser.conflicts[0].yours, title === 'X' ? 'Y' : 'X');
      }
      assert.ok(title === 'X' || title === 'Y');
    });
  }
});

test('10 concurrent ban list additions all land', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const last = snap.workspace.banList[snap.workspace.banList.length - 1];
      const out = await Promise.all(Array.from({ length: 10 }, (_, i) => applyWriteBatch(pool, [{
        op: 'update', kind: 'section', id: 'banList', baseVersion: 1,
        changes: [{ field: `has:phrase ${i}`, next: true, after: last }],
      }])));
      assert.ok(out.every((r) => r.results[0].status === 'applied'));
      const final = await readSnapshot(db.sql);
      for (let i = 0; i < 10; i += 1) assert.ok(final.workspace.banList.includes(`phrase ${i}`));
    });
  }
});

test('a concurrent delete and edit of one topic leave one applied and one $item conflict', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const t30 = snap.workspace.topics.find((t) => t.id === 30)!;
      const [del, edit] = await Promise.all([
        applyWriteBatch(pool, [{ op: 'delete', kind: 'topic', id: 30, baseVersion: 1 }]),
        applyWriteBatch(pool, [topicUpdate(30, 1, 'title', t30.title, 'Edited')]),
      ]);
      const results = [del.results[0], edit.results[0]];
      assert.equal(results.filter((r) => r.status === 'applied').length, 1);
      const conflict = results.find((r) => r.status === 'conflict');
      assert.ok(conflict && conflict.status === 'conflict');
      assert.equal(conflict.conflicts[0].field, '$item');
    });
  }
});

test('the change feed has no gaps while 30 writers run', async () => {
  for (let round = 0; round < 5; round += 1) {
    await withDb(async (db, pool) => {
      const snap = await readSnapshot(db.sql);
      const seen = new Map<string, number>();
      let cursor = snap.cursor;
      let finished = false;
      const poll = async (): Promise<void> => {
        for (;;) {
          const stop = finished;
          for (;;) {
            const feed = await listChangesSince(pool, cursor);
            for (const c of feed.changes) seen.set(`${c.kind}:${c.id}`, Math.max(seen.get(`${c.kind}:${c.id}`) ?? 0, c.version));
            cursor = feed.cursor;
            if (!feed.hasMore) break;
          }
          if (stop) return;
          await new Promise((r) => setTimeout(r, 2));
        }
      };
      const poller = poll();
      const writers = Array.from({ length: 30 }, (_, i) => {
        const id = (i % 10) + 1;
        const t = snap.workspace.topics.find((x) => x.id === id)!;
        // Three writers per topic touch distinct fields, so every write applies.
        const field = ['title', 'learningPearl', 'status'][Math.floor(i / 10)];
        const base = (t as unknown as Record<string, unknown>)[field];
        const next = field === 'status' ? (base === 'scripting' ? 'queued' : 'scripting') : `${field} ${i}`;
        return applyWriteBatch(pool, [topicUpdate(id, 1, field, base, next)]);
      });
      const out = await Promise.all(writers);
      finished = true;
      await poller;
      const applied = out.flatMap((r) => r.results).filter((r) => r.status === 'applied');
      assert.equal(applied.length, 30);
      for (const r of applied) {
        if (r.status === 'applied') assert.ok((seen.get(`${r.kind}:${r.id}`) ?? 0) >= r.version, `missing ${r.kind}:${r.id} v${r.version}`);
      }
      const final = await readSnapshot(db.sql);
      assert.equal(final.cursor, cursor);
    });
  }
});
