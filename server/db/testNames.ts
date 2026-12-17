/** Scratch database names the test harness may create or drop. Shared by the pool guard and testDb.ts. */
export const TEST_DB_NAME_RE = /^mustangmation_(test|e2e)_(\d{10})_([a-f0-9]{8})$/;

/** True under `node --test` (and therefore `tsx --test`). */
export function isTestRunner(): boolean {
  return process.env.NODE_TEST_CONTEXT !== undefined || process.execArgv.includes('--test');
}
