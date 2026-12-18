import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelJobApi, listJobsApi, submitJobApi } from './jobsApi';
import { makeJob } from './jobFixture';

interface Call { url: string; method: string; headers: Record<string, string> }

function fakeFetch(body: unknown, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
}

test('listJobsApi builds URLs', async () => {
  const calls: Call[] = [];
  const empty = { active: [], recent: [], olderCursor: null };
  await listJobsApi({}, { fetchImpl: fakeFetch(empty, calls) });
  await listJobsApi({ before: 'a b' }, { fetchImpl: fakeFetch(empty, calls) });
  assert.equal(calls[0].url, '/api/jobs');
  assert.equal(calls[1].url, '/api/jobs?before=a+b');
});

test('submitJobApi sends the idempotency key', async () => {
  const calls: Call[] = [];
  const res = await submitJobApi({ kind: 'render', topicId: 13 }, 'key-1', {
    fetchImpl: fakeFetch({ job: makeJob(), deduplicated: null, chained: null }, calls),
  });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['Idempotency-Key'], 'key-1');
  assert.equal(res.job.id, 'job-1');
});

test('cancelJobApi encodes the id; invalid payloads are rejected', async () => {
  const calls: Call[] = [];
  await cancelJobApi('a/b', { fetchImpl: fakeFetch({ job: makeJob(), effect: 'requested' }, calls) });
  assert.equal(calls[0].url, '/api/jobs/a%2Fb/cancel');
  const { state: _state, ...broken } = makeJob();
  await assert.rejects(
    cancelJobApi('x', { fetchImpl: fakeFetch({ job: broken, effect: 'requested' }, []) }),
    /unexpected job response/,
  );
});
