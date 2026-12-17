import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { assertSchemaCurrent } from '../server/db/migrate';
import { importWorkspaceDocument, prepareWorkspaceDocument } from '../server/db/workspaceImport';
import { isWorkspaceInitialized } from '../server/db/workspaceRepository';
import { readWorkspaceDocument, getDataDir } from '../server/storage';

const MAX_BYTES = 50 * 1024 * 1024;
const USAGE = 'Usage: npm run db:import -- --file <workspace.json> (--check | --replace-all [--yes])';

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

let args: ReturnType<typeof parseArgs>['values'];
try {
  args = parseArgs({
    options: {
      file: { type: 'string' }, check: { type: 'boolean' }, 'replace-all': { type: 'boolean' }, yes: { type: 'boolean' },
    },
    strict: true,
  }).values;
} catch (err) {
  fail(`${(err as Error).message}\n${USAGE}`, 64);
}
const check = args.check === true;
const replaceAll = args['replace-all'] === true;
if (typeof args.file !== 'string' || check === replaceAll) fail(USAGE, 64);

// Operators may restore copies from outside DATA_DIR, but only a plain .json file of sane size.
const filePath = path.resolve(args.file);
try {
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink()) fail('The file must be a regular file (symbolic links are not followed).');
  if (!filePath.endsWith('.json')) fail('The file must have a .json extension.');
  if (st.size > MAX_BYTES) fail('The file is larger than 50 MB.');
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') fail('The file does not exist.');
  throw err;
}

const doc = readWorkspaceDocument(filePath);
if (doc.status !== 'ok') {
  const reason = doc.status === 'missing' ? 'does not exist' : doc.reason;
  if (check) {
    console.log(JSON.stringify({ valid: false, problems: [`The file ${reason}.`] }));
    process.exit(1);
  }
  fail(`The file ${reason}.`);
}
const prepared = prepareWorkspaceDocument(doc.raw);

if (check) {
  console.log(JSON.stringify(prepared.ok
    ? { valid: true, ...prepared.counts }
    : { valid: false, problems: prepared.problems }));
  process.exit(prepared.ok ? 0 : 1);
}

if (!prepared.ok) fail(`The file is not a valid workspace: ${prepared.problems.join('; ')}`);
const url = process.env.DATABASE_URL?.trim();
if (!url) fail('Set DATABASE_URL to the studio database.');

const sql = postgres(url, { max: 2, onnotice: () => {}, connection: { application_name: 'mustangmation-db-import' } });
let exitCode = 0;
try {
  await assertSchemaCurrent(sql);
  if (args.yes !== true && (await isWorkspaceInitialized(sql))) {
    console.error('This replaces ALL workspace data in the database (a pre-import snapshot is written to DATA_DIR/backups first). Re-run with --yes to continue.');
    exitCode = 2;
  } else {
    const result = await importWorkspaceDocument(sql, getDataDir(), doc.raw, { source: 'cli' });
    console.log(JSON.stringify({ imported: result.counts, preImportBackup: result.preImportBackup }));
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Import failed.');
  exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
process.exit(exitCode);
