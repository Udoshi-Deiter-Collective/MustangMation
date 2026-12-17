import 'dotenv/config';
import postgres from 'postgres';
import { getLogger } from '../server/logger';
import { getSchemaStatus, runMigrations } from '../server/db/migrate';

const url = process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('Set DATABASE_MIGRATION_URL (or DATABASE_URL) to run migrations.');
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-migrate' } });
let exitCode = 0;
try {
  if (process.argv.includes('--status')) {
    const status = await getSchemaStatus(sql);
    console.log(JSON.stringify(status));
    exitCode = status.current ? 0 : 2;
  } else {
    const { applied } = await runMigrations(sql);
    getLogger().info({ applied }, 'migrations applied');
  }
} catch (err) {
  getLogger().error({ err: err instanceof Error ? err.message : 'unknown error' }, 'migration failed');
  exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
process.exit(exitCode);
