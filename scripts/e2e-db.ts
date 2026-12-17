import { createDatabaseNamed, dropTestDatabase, sweepStaleTestDatabases, TEST_DB_NAME_RE } from '../server/db/testDb';

const [command, name] = process.argv.slice(2);
const match = name ? TEST_DB_NAME_RE.exec(name) : null;
if ((command !== 'prepare' && command !== 'drop') || !match || match[1] !== 'e2e') {
  process.stderr.write('usage: e2e-db.ts <prepare|drop> mustangmation_e2e_<epoch>_<hex>\n');
  process.exit(64);
}

try {
  if (command === 'prepare') {
    await sweepStaleTestDatabases('e2e');
    await createDatabaseNamed(name, { migrate: true });
  } else {
    await dropTestDatabase(name);
  }
  process.stdout.write(`${name}\n`);
} catch (err) {
  // Never print connection URLs; the message from pg does not include them.
  process.stderr.write(`e2e-db ${command} failed: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
}
