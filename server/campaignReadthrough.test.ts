import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localReadthrough } from './campaign/readthrough';
import { narrationFit } from '../src/utils/narrationTimeline';

test('a rehearsal accepts only text, passes cancellation through and does not allow a provider override', async () => {
  const { signal } = new AbortController();
  const speech = Buffer.from('script');
  let calls = 0;
  const read = async (text: string, opts?: { signal?: AbortSignal }) => {
    calls++;
    assert.equal(text, 'Keep every word.');
    assert.equal(opts?.signal, signal);
    return speech;
  };
  for (const body of [{ text: ' ' }, { text: 'a'.repeat(2201) }, { text: 'read', provider: 'gemini' }, { text: 12 }]) {
    await assert.rejects(localReadthrough('one', body, signal, read), { statusCode: 400 });
  }
  await assert.rejects(localReadthrough('one', { text: 'cancelled' }, AbortSignal.abort(), read), {
    name: 'AbortError',
  });
  assert.equal(calls, 0);
  assert.equal(await localReadthrough('one', { text: ' Keep every word.  ' }, signal, read), speech);
  assert.equal(calls, 1);
});

test('one active rehearsal per user and at most three total, with recovery on error', async () => {
  const { signal } = new AbortController();
  const body = { text: 'hello' };
  let done!: (audio: Buffer) => void;
  const first = new Promise<Buffer>((resolve) => {
    done = resolve;
  });
  const read = async () => first;
  const preview = (name: string) => localReadthrough(name, body, signal, read);
  const work = ['a', 'b', 'c'].map(preview);
  try {
    await assert.rejects(preview('a'), { statusCode: 429 });
    await assert.rejects(preview('d'), { statusCode: 429 });
  } finally {
    done(Buffer.from('ok'));
    await Promise.all(work);
  }
  await assert.rejects(
    localReadthrough('a', body, signal, async () => {
      throw new Error('local provider details');
    }),
    { statusCode: 422 },
  );
  assert.equal((await preview('a')).toString(), 'ok');
});

test('the script preview shares the master timing windows and actionable feedback', () => {
  const short = narrationFit(20.1, 69, 'rapid-30s');
  assert.ok('problem' in short && short.problem.includes('Add about 23 words'));
  const fit = narrationFit(27.1, 96, 'rapid-30s');
  assert.ok('durationSec' in fit && fit.durationSec === 27.4);
  const longer = narrationFit(27.1, 96, 'crosspost-65s');
  assert.ok('problem' in longer && longer.problem.includes('Add about'));
  const trim = narrationFit(80, 175, 'crosspost-65s');
  assert.ok('problem' in trim && trim.problem.includes('Cut about'));
});
