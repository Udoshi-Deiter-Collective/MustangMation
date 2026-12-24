import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { ProductionRun, ResearchCitation } from '../src/types/pipeline';
import { stripView } from '../src/utils/workspaceDiff';
import { principalFor, createTestUser, withPrincipal } from './testSupport/authHarness';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { readItem } from './db/workspaceRepository';
import { createTestDatabase } from './db/testDb';
import { apiErrorHandler } from './errorHandler';
import { correlationMiddleware } from './requestContext';
import { createSeedWorkspace } from './storage';
import { registerCitationRoutes, type CitationFinder } from './citationRoutes';

async function withApp(finder: CitationFinder, run: (base: string, db: Awaited<ReturnType<typeof createTestDatabase>>) => Promise<void>): Promise<void> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const { user } = await createTestUser(db.sql, { role: 'editor' });
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(withPrincipal(principalFor(user)));
  registerCitationRoutes(app, { sql: db.sql, finder });
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, db);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    setSqlForTests(null);
    await db.drop();
  }
}

const find = (base: string, body: unknown, topicId = 13) => fetch(`${base}/api/topics/${topicId}/citations/find`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const source = (index: number): ResearchCitation => ({
  url: `https://sources.example.org/stat-${index}`, title: `Source ${index}`, date: '2026-12-18', dateKind: 'accessed', origin: 'grounding',
});

test('found sources are stored and audited, the storyboard is untouched, and a second search costs nothing', async () => {
  let calls = 0;
  const finder: CitationFinder = async (input) => {
    calls += 1;
    return {
      provider: 'gemini', queriedAt: '2026-12-18T12:00:00.000Z', groundingStatus: 'grounded', linkChecks: [],
      byStatIndex: new Map(input.stats.map((s) => [s.index, [source(s.index)]])),
      sources: input.stats.map((s) => ({ url: source(s.index).url, title: source(s.index).title })),
    };
  };
  await withApp(finder, async (base, db) => {
    const before = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    const count = before.stage2!.researchStats.length;
    const res = await find(base, { mode: 'unsourced' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { addedCount: count, matchedStats: count, totalTargetStats: count });
    const after = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(after.stage2!.researchStats[0].citations?.[0].url, 'https://sources.example.org/stat-0');
    assert.deepEqual(after.stage3, before.stage3);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'citations.found'`;
    assert.equal(n, 1);

    assert.deepEqual(await (await find(base, { mode: 'unsourced' })).json(), { addedCount: 0, matchedStats: 0, totalTargetStats: 0 });
    assert.equal(calls, 1, 'nothing left to search for, so no paid call');
    assert.equal((await find(base, { mode: 'everything' })).status, 400);
    assert.equal((await find(base, { mode: 'all' }, 99999)).status, 404);
  });
});

test('a stat edited during the search does not get the old stat\'s source', async () => {
  let edit: () => Promise<void> = async () => undefined;
  const finder: CitationFinder = async (input) => {
    await edit();
    return {
      provider: 'gemini', queriedAt: '2026-12-18T12:00:00.000Z', groundingStatus: 'grounded', linkChecks: [], sources: [],
      byStatIndex: new Map(input.stats.map((s) => [s.index, [source(s.index)]])),
    };
  };
  await withApp(finder, async (base, db) => {
    edit = async () => {
      await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,researchStats,0,value}', '"99%"') where topic_id = 13`;
    };
    assert.equal((await find(base, { mode: 'unsourced' })).status, 200);
    const [first, second] = ((await readItem(db.sql, 'run', 13))!.value as ProductionRun).stage2!.researchStats;
    assert.equal(first.citations?.length ?? 0, 0);
    assert.equal(second.citations?.length, 1);
  });
});
