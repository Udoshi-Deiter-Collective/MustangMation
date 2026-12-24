import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { ClaimsReview, FindCitationsResponse, LinkCheckResponse, LinkCheckView } from '../../src/types/claims';
import type { ProductionRun, ResearchCitation } from '../../src/types/pipeline';
import type { TopicProvenance } from '../../src/types/provenance';
import type { CitationFinderFn } from './claimsRoutes';
import { stripView } from '../../src/utils/workspaceDiff';
import { SERVICE_PRINCIPAL } from '../auth/context';
import { principalFor, createTestUser, withPrincipal } from '../testSupport/authHarness';
import { setSqlForTests } from '../db/pool';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { readItem, recordClaimAcknowledgement } from '../db/workspaceRepository';
import { parseItemValue } from '../../src/utils/workspaceSchema';
import { createTestDatabase } from '../db/testDb';
import { apiErrorHandler } from '../errorHandler';
import type { LinkChecker } from '../linkCheck';
import { correlationMiddleware } from '../requestContext';
import { createSeedWorkspace } from '../storage';
import { registerClaimsRoutes } from './claimsRoutes';
import { registerProvenanceRoutes } from './routes';

const CITED = 'https://example.test/source';

function fakeChecker(calls: string[][]): LinkChecker {
  return {
    async check(_ws, urls): Promise<LinkCheckView[]> {
      calls.push(urls);
      return urls.map((url) => ({ url, verdict: 'ok', status: 200, checkedAt: '2026-12-18T00:00:00.000Z' }));
    },
    async resolveGroundingRedirect(url) { return url; },
  };
}

async function withApp(
  run: (ctx: { base: string; db: Awaited<ReturnType<typeof createTestDatabase>>; calls: string[][]; tick: (ms: number) => void }) => Promise<void>,
  opts: { service?: boolean; checkerThrows?: boolean; finder?: CitationFinderFn } = {},
): Promise<void> {
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const { user } = await createTestUser(db.sql, { role: 'editor' });
  const calls: string[][] = [];
  const checker = opts.checkerThrows
    ? ({ async check() { throw new Error('boom'); }, async resolveGroundingRedirect(u: string) { return u; } } as LinkChecker)
    : fakeChecker(calls);
  let clock = Date.parse('2026-12-18T12:00:00Z');
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json());
  app.use(withPrincipal(opts.service ? SERVICE_PRINCIPAL : principalFor(user)));
  registerProvenanceRoutes(app, { sql: db.sql, checker });
  registerClaimsRoutes(app, { sql: db.sql, checker, now: () => clock, finder: opts.finder });
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, db, calls, tick: (ms) => { clock += ms; } });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    setSqlForTests(null);
    await db.drop();
  }
}

const J = { 'Content-Type': 'application/json' };
const getReview = async (base: string) => (await (await fetch(`${base}/api/topics/13/claims`)).json()) as ClaimsReview;
const ack = (base: string, body: unknown) => fetch(`${base}/api/topics/13/claims/acknowledgements`, { method: 'POST', headers: J, body: JSON.stringify(body) });
const sign = (base: string, body: unknown) => fetch(`${base}/api/topics/13/approvals`, { method: 'POST', headers: J, body: JSON.stringify(body) });
const REASON = 'Reviewed with the editor and kept.';

test('GET claims: review shape, 404 and 400', async () => {
  await withApp(async ({ base }) => {
    const review = await getReview(base);
    assert.equal(review.topicCode, '013');
    assert.equal(review.hasContent, true);
    assert.equal(review.stats.length, 4);
    assert.equal(review.openFlagCount, 1);
    assert.equal(review.flags[0].state, 'open');
    assert.equal(review.signedOff, null);
    assert.equal((await fetch(`${base}/api/topics/99999/claims`)).status, 404);
    assert.equal((await fetch(`${base}/api/topics/abc/claims`)).status, 400);
  });
});

test('link check: empty citations, cooldown 429, cache-through checker', async () => {
  await withApp(async ({ base, db, calls, tick }) => {
    const empty = await fetch(`${base}/api/topics/13/claims/link-check`, { method: 'POST' });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { results: [], summary: { ok: 0, dead: 0, notChecked: 0 } });
    assert.equal(calls.length, 0);

    await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,researchStats,0,citations}',
      ${db.sql.json([{ url: CITED, title: 'T', date: '2026-01-01', dateKind: 'published' }, { url: CITED, title: 'T2', date: '2026-01-01', dateKind: 'published' }])}) where topic_id = 13`;
    const again = await fetch(`${base}/api/topics/13/claims/link-check`, { method: 'POST' });
    assert.equal(again.status, 429);
    assert.equal(((await again.json()) as { code: string }).code, 'LINK_CHECK_COOLDOWN');
    assert.ok(again.headers.get('retry-after'));

    tick(10_001);
    const ok = await fetch(`${base}/api/topics/13/claims/link-check`, { method: 'POST' });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as LinkCheckResponse;
    assert.deepEqual(calls, [[CITED]]);
    assert.deepEqual(body.summary, { ok: 1, dead: 0, notChecked: 0 });
  });
});

test('acknowledgements: validation, attribution, audit, strict body, server-owned', async () => {
  await withApp(async ({ base, db }) => {
    const review = await getReview(base);
    const key = review.flags[0].key;
    assert.equal((await ack(base, { key, reason: 'short' })).status, 400);
    assert.equal((await ack(base, { key: 'zz', reason: REASON })).status, 400);
    assert.equal((await ack(base, { key, reason: REASON, extra: 1 })).status, 400);
    const missing = await ack(base, { key: 'a'.repeat(16), reason: REASON });
    assert.equal(missing.status, 409);
    assert.equal(((await missing.json()) as { code: string }).code, 'FLAG_NOT_FOUND');

    const ok = await ack(base, { key, reason: `  ${REASON}  ` });
    assert.equal(ok.status, 200);
    const after = (await ok.json()) as ClaimsReview;
    assert.equal(after.openFlagCount, 0);
    assert.equal(after.flags[0].state, 'acknowledged');
    assert.equal(after.flags[0].acknowledgement?.reason, REASON);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.claimAcknowledgements?.[key].byLabel, 'Test User');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'claims.acknowledged'`;
    assert.equal(n, 1);
  });
});

// WR-06: each edit-and-acknowledge cycle mints a new key; without pruning a run passes the schema's 100-key cap and
// every whole-workspace validation (MCP saves, export/import) fails for every topic.
test('acknowledging prunes acknowledgements of flags that no longer exist, so the workspace stays valid (WR-06)', async () => {
  await withApp(async ({ base, db }) => {
    const stale = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i.toString(16).padStart(16, 'e'), {
      reason: REASON, quote: 'gone', locationLabel: 'x', byUserId: 'u', byLabel: 'U', at: '2026-12-18T00:00:00Z',
    }]));
    await db.sql`update studio.runs set value = jsonb_set(value, '{claimAcknowledgements}', ${db.sql.json(stale)}) where topic_id = 13`;
    const review = await getReview(base);
    const key = review.flags[0].key;
    const ok = await ack(base, { key, reason: REASON });
    assert.equal(ok.status, 200);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.deepEqual(Object.keys(run.claimAcknowledgements ?? {}), [key]);
    const parsed = parseItemValue('run', 13, run);
    assert.equal(parsed.ok, true, JSON.stringify(parsed).slice(0, 600));
  });
});

test('the acknowledgement cap refuses with 409 instead of writing an invalid run (WR-06)', async () => {
  await withApp(async ({ db }) => {
    const keys = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(16, 'd'));
    const live = Object.fromEntries(keys.slice(0, 100).map((k) => [k, {
      reason: REASON, quote: 'q', locationLabel: 'x', byUserId: 'u', byLabel: 'U', at: '2026-12-18T00:00:00Z',
    }]));
    await db.sql`update studio.runs set value = jsonb_set(value, '{claimAcknowledgements}', ${db.sql.json(live)}) where topic_id = 13`;
    const ack101 = { reason: REASON, quote: 'q', locationLabel: 'x', byUserId: 'u', byLabel: 'U', at: '2026-12-18T00:00:00Z' };
    await assert.rejects(recordClaimAcknowledgement(db.sql, 13, keys[100], ack101, () => keys),
      (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'TOO_MANY_ACKNOWLEDGEMENTS');
    await assert.rejects(recordClaimAcknowledgement(db.sql, 13, 'f'.repeat(16), ack101, () => keys),
      (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'FLAG_NOT_FOUND');
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(Object.keys(run.claimAcknowledgements ?? {}).length, 100);
  });
});

test('sign-off: open flag 409, then acknowledged flag signs with a recorded details payload', async () => {
  await withApp(async ({ base, db }) => {
    const review = await getReview(base);
    const blocked = await sign(base, { stage: 'claims', revision: review.revision });
    assert.equal(blocked.status, 409);
    const blockedBody = (await blocked.json()) as { code: string; error: string; details?: { keys: string[] } };
    assert.equal(blockedBody.code, 'CLAIM_FLAGS_OPEN');
    assert.equal(blockedBody.error, 'Resolve 1 claim flag(s) before signing off.');
    assert.deepEqual(blockedBody.details?.keys, [review.flags[0].key]);

    await ack(base, { key: review.flags[0].key, reason: REASON });
    assert.equal((await sign(base, { stage: 'claims', revision: 'c'.repeat(64) })).status, 409);
    for (const extra of [{ acknowledgements: [] }, { linkChecks: [] }, { flags: [] }, { versionId: 3 }]) {
      assert.equal((await sign(base, { stage: 'claims', revision: review.revision, ...extra })).status, 400);
    }
    const [{ n0 }] = await db.sql<{ n0: number }[]>`select count(*)::int as n0 from studio.approvals`;
    assert.equal(n0, 0);

    const ok = await sign(base, { stage: 'claims', revision: review.revision });
    assert.equal(ok.status, 201);
    const prov = ((await ok.json()) as { provenance: TopicProvenance }).provenance;
    assert.equal(prov.chain.find((n) => n.stage === 'claims')?.state, 'approved');
    const [row] = await db.sql<{ stage: string; artifact_version_id: string | null; details: { acknowledgements: { reason: string }[]; unsourcedStats: unknown[]; citationCount: number } }[]>`
      select stage, artifact_version_id, details from studio.approvals where stage = 'claims'`;
    assert.equal(row.artifact_version_id, null);
    assert.equal(row.details.acknowledgements[0].reason, REASON);
    assert.equal(row.details.unsourcedStats.length, 4);
    assert.equal(row.details.citationCount, 0);
    const signed = await getReview(base);
    assert.equal(signed.signedOff?.current, true);
  });
});

test('sign-off: a run edited after the check is refused at the locked re-read', async () => {
  await withApp(async ({ base, db }) => {
    const review = await getReview(base);
    await ack(base, { key: review.flags[0].key, reason: REASON });
    const fresh = await getReview(base);
    // Simulate an edit landing between the unlocked check and the grant: change the revision-bearing payoff.
    const slow = { ...fakeChecker([]), async check(_w: string, u: string[]) {
      await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,payoffStatement}', '"Changed payoff"') where topic_id = 13`;
      return u.map((url) => ({ url, verdict: 'ok' as const, status: 200, checkedAt: null }));
    } };
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,researchStats,0,citations}',
      ${db.sql.json([{ url: CITED, title: 'T', date: '2026-01-01', dateKind: 'published' }])}) where topic_id = 13`;
    const rev2 = await getReview(base);
    const app = express();
    app.use(correlationMiddleware);
    app.use(express.json());
    const { user } = await createTestUser(db.sql, { role: 'editor' });
    app.use(withPrincipal(principalFor(user)));
    registerProvenanceRoutes(app, { sql: db.sql, checker: slow });
    app.use(apiErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await sign(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { stage: 'claims', revision: rev2.revision });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { code: string }).code, 'APPROVAL_STALE');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    assert.ok(fresh.revision);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 0);
  });
});

test('sign-off: the legacy service principal is refused with APPROVER_REQUIRED', async () => {
  await withApp(async ({ base, db }) => {
    const review = await getReview(base);
    await db.sql`update studio.runs set value = jsonb_set(value, '{claimAcknowledgements}',
      ${db.sql.json({ [review.flags[0].key]: { reason: REASON, quote: 'always', locationLabel: 'x', byUserId: 'u', byLabel: 'U', at: '2026-12-18T00:00:00Z' } })}) where topic_id = 13`;
    const res = await sign(base, { stage: 'claims', revision: (await getReview(base)).revision });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'APPROVER_REQUIRED');
  }, { service: true });
});

// WR-04: refusals that need no I/O come before any outbound link fetch.
const citeStat = (db: { sql: Awaited<ReturnType<typeof createTestDatabase>>['sql'] }) => db.sql`update studio.runs
  set value = jsonb_set(value, '{stage2,researchStats,0,citations}', ${db.sql.json([{ url: CITED, title: 'T', date: '2026-01-01', dateKind: 'published' }])})
  where topic_id = 13`;

test('sign-off: the legacy service principal is refused before any link is fetched (WR-04)', async () => {
  await withApp(async ({ base, db, calls }) => {
    await citeStat(db);
    const res = await sign(base, { stage: 'claims', revision: (await getReview(base)).revision });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'APPROVER_REQUIRED');
    assert.deepEqual(calls, []);
  }, { service: true });
});

test('sign-off: open flags and a stale revision are refused before any link is fetched (WR-04)', async () => {
  await withApp(async ({ base, db, calls }) => {
    await citeStat(db);
    const review = await getReview(base);
    const open = await sign(base, { stage: 'claims', revision: review.revision });
    assert.equal(open.status, 409);
    assert.equal(((await open.json()) as { code: string }).code, 'CLAIM_FLAGS_OPEN');
    await ack(base, { key: review.flags[0].key, reason: REASON });
    const stale = await sign(base, { stage: 'claims', revision: 'c'.repeat(64) });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { code: string }).code, 'APPROVAL_STALE');
    assert.deepEqual(calls, []);
    assert.equal((await sign(base, { stage: 'claims', revision: review.revision })).status, 201);
    assert.deepEqual(calls, [[CITED]]);
  });
});

test('a checker failure never blocks the sign-off', async () => {
  await withApp(async ({ base, db }) => {
    const review = await getReview(base);
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,researchStats,0,citations}',
      ${db.sql.json([{ url: CITED, title: 'T', date: '2026-01-01', dateKind: 'published' }])}) where topic_id = 13`;
    await ack(base, { key: review.flags[0].key, reason: REASON });
    const res = await sign(base, { stage: 'claims', revision: (await getReview(base)).revision });
    assert.equal(res.status, 201);
    const [row] = await db.sql<{ details: { linkChecks: unknown[] } }[]>`select details from studio.approvals where stage = 'claims'`;
    assert.deepEqual(row.details.linkChecks, []);
  }, { checkerThrows: true });
});

test('a storyboard approval leaves claim flags open (Pitfall 3)', async () => {
  await withApp(async ({ base, db }) => {
    await db.sql`update studio.runs set value = jsonb_set(jsonb_set(value, '{stage3,verificationStatus}', '"draft"'), '{stage3,claimFlags}',
      ${db.sql.json([{ key: 'b'.repeat(16), source: 'critic', location: { kind: 'scene', ref: 'scene:1:voiceover' }, quote: 'x', issue: 'y' }])}) where topic_id = 13`;
    const before = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    const res = await sign(base, { stage: 'storyboard', revision: before.chain[0].currentRevision });
    assert.equal(res.status, 201);
    const run = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(run.stage3!.claimFlags?.length, 1);
  });
});

test('POST find-citations: discovers, merges, audits, deduplicates, and short-circuits when already sourced', async () => {
  let finderCalls = 0;
  const fakeFinder: CitationFinderFn = async (input) => {
    finderCalls += 1;
    const byStatIndex = new Map<number, ResearchCitation[]>();
    const sources: { url: string; title: string }[] = [];
    const linkChecks: LinkCheckView[] = [];
    for (const s of input.stats) {
      const url = `https://sources.example.org/stat-${s.index}`;
      const title = `Authoritative Source ${s.index}`;
      byStatIndex.set(s.index, [{ url, title, date: '2026-12-18', dateKind: 'accessed', origin: 'grounding' }]);
      sources.push({ url, title });
      linkChecks.push({ url, verdict: 'ok', status: 200, checkedAt: '2026-12-18T12:00:00.000Z' });
    }
    return {
      provider: 'gemini',
      queriedAt: '2026-12-18T12:00:00.000Z',
      groundingStatus: 'grounded',
      byStatIndex,
      sources,
      linkChecks,
    };
  };

  await withApp(async ({ base, db }) => {
    // Seed topic 13 starts with 4 unsourced stats.
    const res = await fetch(`${base}/api/topics/13/claims/find-citations`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({ mode: 'unsourced' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as FindCitationsResponse;
    assert.equal(finderCalls, 1);
    assert.equal(body.addedCount, 4);
    assert.equal(body.matchedStats, 4);
    assert.equal(body.totalTargetStats, 4);
    assert.equal(body.provider, 'gemini');
    assert.equal(body.groundingStatus, 'grounded');
    assert.equal(body.review.unsourcedCount, 0);
    assert.equal(body.linkChecks.length, 4);

    // Persisted in DB + audited.
    const stored = (await readItem(db.sql, 'run', 13))!.value as ProductionRun;
    assert.equal(stored.stage2!.researchStats[0].citations?.[0].url, 'https://sources.example.org/stat-0');
    assert.equal(stored.stage2!.grounding?.status, 'grounded');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'claims.citations_found'`;
    assert.equal(n, 1);

    // Running again in unsourced mode short-circuits without calling the provider again.
    const again = await fetch(`${base}/api/topics/13/claims/find-citations`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({ mode: 'unsourced' }),
    });
    assert.equal(again.status, 200);
    const againBody = (await again.json()) as FindCitationsResponse;
    assert.equal(againBody.addedCount, 0);
    assert.equal(againBody.totalTargetStats, 0);
    assert.equal(finderCalls, 1);

    // Rejects invalid extra fields.
    const bad = await fetch(`${base}/api/topics/13/claims/find-citations`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({ mode: 'unsourced', extra: true }),
    });
    assert.equal(bad.status, 400);
  }, { finder: fakeFinder });
});

test('POST skip: skips claims with one click even with open flags, marks provenance skipped, and resets on content edit', async () => {
  await withApp(async ({ base, db }) => {
    const before = await getReview(base);
    assert.equal(before.openFlagCount, 1);
    assert.equal(before.unsourcedCount, 4);

    // One-click skip without resolving open flags or adding sources.
    const skipped = await fetch(`${base}/api/topics/13/claims/skip`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({}),
    });
    assert.equal(skipped.status, 201);
    const { provenance } = (await skipped.json()) as { provenance: TopicProvenance };
    const claimsNode = provenance.chain.find((n) => n.stage === 'claims')!;
    assert.equal(claimsNode.state, 'approved');
    assert.equal(claimsNode.skipped, true);

    // GET claims reflects skipped & current sign-off.
    const afterReview = await getReview(base);
    assert.equal(afterReview.signedOff?.current, true);
    assert.equal(afterReview.signedOff?.details.skipped, true);

    // Editing claim-bearing script copy invalidates the skip so editor can review or skip again.
    await db.sql`update studio.runs set value = jsonb_set(value, '{stage2,payoffStatement}', '"Changed payoff after skip"') where topic_id = 13`;
    const afterEdit = (await (await fetch(`${base}/api/topics/13/provenance`)).json()) as TopicProvenance;
    const editedNode = afterEdit.chain.find((n) => n.stage === 'claims')!;
    assert.equal(editedNode.state, 'needs_reapproval');

    // Explicit stale revision is refused with 409 APPROVAL_STALE.
    const stale = await fetch(`${base}/api/topics/13/claims/skip`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({ revision: 'a'.repeat(64) }),
    });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { code: string }).code, 'APPROVAL_STALE');
  });
});

test('POST skip: service principal is refused with APPROVER_REQUIRED', async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/topics/13/claims/skip`, {
      method: 'POST',
      headers: J,
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'APPROVER_REQUIRED');
  }, { service: true });
});
