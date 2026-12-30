import { bootstrapStorage } from '../server/db/firstStart';
import { bootstrapFixture } from '../server/testSupport/fixtureStart';
import postgres from 'postgres';
import { hashPassword } from '../server/auth/passwords';
import { createUser } from '../server/auth/users';
import { createDatabaseNamed, databaseUrlFor, dropTestDatabase, sweepStaleTestDatabases, TEST_DB_NAME_RE } from '../server/db/testDb';

const [command, name] = process.argv.slice(2);
const match = name ? TEST_DB_NAME_RE.exec(name) : null;
if ((command !== 'prepare' && command !== 'drop') || !match || match[1] !== 'e2e') {
  process.stderr.write('usage: e2e-db.ts <prepare|drop> mustangmation_e2e_<epoch>_<hex>\n');
  process.exit(64);
}

async function seedAccounts(dbName: string): Promise<void> {
  const guide = process.env.VERIO_CAPTURE_GUIDES === '1';
  const accounts = [
    { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD, displayName: guide ? 'Taylor Bailey' : 'E2E Admin', role: 'admin' as const },
    { email: process.env.E2E_EDITOR_EMAIL, password: process.env.E2E_EDITOR_PASSWORD, displayName: guide ? 'Alex Morgan' : 'E2E Editor', role: 'editor' as const },
  ];
  if (accounts.some((a) => !a.email || !a.password)) {
    process.stderr.write('e2e-db prepare: E2E_ADMIN_EMAIL/PASSWORD and E2E_EDITOR_EMAIL/PASSWORD are required.\n');
    process.exit(64);
  }
  const sql = postgres(databaseUrlFor(dbName), { max: 1, onnotice: () => {} });
  try {
    if (!process.env.E2E_DATA_DIR || process.env.E2E_DATA_DIR !== process.env.DATA_DIR) {
      throw new Error('Specify the isolated E2E_DATA_DIR as DATA_DIR for fixture initialization.');
    }
    const bootstrap = guide ? bootstrapStorage : bootstrapFixture;
    await bootstrap(sql, { dataDir: process.env.E2E_DATA_DIR });
    for (const a of accounts) {
      await createUser(sql, {
        email: a.email as string,
        displayName: a.displayName,
        role: a.role,
        status: 'active',
        passwordHash: await hashPassword(a.password as string),
      });
    }
  } finally {
    await sql.end();
  }
}

try {
  if (command === 'prepare') {
    await sweepStaleTestDatabases('e2e');
    await createDatabaseNamed(name, { migrate: true });
    await seedAccounts(name);
  } else {
    await dropTestDatabase(name);
  }
  process.stdout.write(`${name}\n`);
} catch (err) {
  // Never print connection URLs; the message from pg does not include them.
  process.stderr.write(`e2e-db ${command} failed: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
}
