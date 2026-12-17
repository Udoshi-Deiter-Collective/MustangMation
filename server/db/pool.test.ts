import assert from 'node:assert/strict';
import test from 'node:test';
import postgres from 'postgres';
import { closeSql, getSql, setSqlForTests } from './pool';

async function withUrl(url: string, fn: () => void | Promise<void>): Promise<void> {
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  try {
    await fn();
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    setSqlForTests(null);
    await closeSql();
  }
}

test('getSql refuses a non-test database name under the test runner', async () => {
  await withUrl('postgres://u@localhost:5432/mustangmation', () => {
    assert.throws(() => getSql(), /Refusing to open/);
  });
});

test('getSql opens a pool for a scratch-named database without connecting', async () => {
  await withUrl('postgres://u@localhost:5432/mustangmation_test_1765900000_a1b2c3d4', () => {
    assert.ok(getSql());
  });
});

test('a test override is returned regardless of DATABASE_URL', async () => {
  await withUrl('postgres://u@localhost:5432/mustangmation', async () => {
    const override = postgres('postgres://u@localhost:5432/mustangmation_test_1765900000_a1b2c3d4', { max: 1 });
    try {
      setSqlForTests(override);
      assert.equal(getSql(), override);
    } finally {
      setSqlForTests(null);
      await override.end({ timeout: 1 });
    }
  });
});
