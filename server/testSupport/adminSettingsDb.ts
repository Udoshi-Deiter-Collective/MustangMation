import { setSqlForTests } from '../db/pool';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { initAdminSettings, resetAdminSettingsCacheForTests } from '../adminSettingsStore';

/** Scratch database + initialized admin store, torn down after the test (or suite) context ends. */
export async function useAdminSettingsTestDatabase(
  t: { after(fn: () => Promise<void> | void): void },
): Promise<{ db: TestDatabase }> {
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await initAdminSettings(db.sql, { refreshMs: 0 });
  t.after(async () => {
    resetAdminSettingsCacheForTests();
    setSqlForTests(null);
    await db.drop();
  });
  return { db };
}
